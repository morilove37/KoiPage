import { create } from 'zustand';

import { gamesList, gamesStats, gamesTagsGet, settingsGet, tagsList } from '@/lib/db';
import * as dbBridge from '@/lib/db';
import type { LibraryMutation } from '@/lib/db';
import { onLibraryDataChanged } from '@/lib/library-signal';
import { invoke } from '@/lib/logging';
import { snapshotValue } from '@/lib/settings-snapshot';
import type { SettingsSnapshot } from '@/lib/settings-snapshot';
import type { Game, GameStats, Tag } from '@/types/game';

import { FOLDERS_KEY, parseFolders } from './folders';
import type { LibraryFolder } from './folders';
import {
  applyMergeTag,
  applyRemoveGame,
  applyRemoveTag,
  applySetGameTags,
  applyUpsertGame,
  applyUpsertTag,
  patchStats,
} from './data-store-reducers';

/**
 * 库大到什么程度才启用分页。
 *
 * 500 部以下的库，`games_list` 一次返回的行在 IPC 上大约几百 KB 到 1 MB，
 * 首屏和筛选切换都还在「点一下就有」的范围里；为了这个规模去引入游标、
 * 追加、失效重载这一整套状态，只会让标签页、首页、AI 搜索三条现有路径
 * 多一份出错的可能，换不来可感知的收益。
 *
 * 超过 500 部之后，行数和 `description` 预览一起把每次刷新推到几 MB，
 * 那时全量拉取才是真正的瓶颈，也才值得切到分页。
 */
export const LIBRARY_PAGING_THRESHOLD = 500;

/** 分页模式下每页行数，与 Rust 侧默认值保持一致。 */
export const LIBRARY_PAGE_SIZE = 200;

/** `games_list_page` 的返回结构（与 Rust 的 `GamePage` 一一对应）。 */
interface GamePage {
  rows: Game[];
  nextCursor: string | null;
  total: number;
}

/**
 * 读一页游戏。
 *
 * 这里没有像 `db.ts` 那样先 `await ready`：分页只会在首屏全量读取成功之后
 * 才被打开，而首屏走的是 `gamesList()`，它已经等过数据库就绪了。所以这条
 * 路径上连接必定是开的，再加一道门只是多一次 promise 链。
 *
 * 放在 store 里而不是 `@/lib/db`，是因为 `db.ts` 不归本轮改造管；接线时把
 * 这段原样搬进 `db.ts` 的 Games 分区、再让本文件从那里导入即可。
 */
function gamesListPage(input: { cursor: string | null; limit?: number; knownTotal?: number | null }): Promise<GamePage> {
  // G3: 有游标时把已知的筛选结果总数回传给 Rust，命中「无筛选翻页」路径后
  // 后端会跳过重复的 `COUNT(*)`，返回的 `total` 仍然是同一个总数。
  // 首屏（cursor 为 null）或总数未知时不带这个参数，保持旧请求形状不变。
  const args: Record<string, unknown> = {
    cursor: input.cursor,
    limit: input.limit ?? LIBRARY_PAGE_SIZE,
    search: null,
    status: null,
    favoriteOnly: null,
  };
  if (typeof input.knownTotal === 'number' && Number.isFinite(input.knownTotal) && input.knownTotal >= 0) {
    args.knownTotal = Math.floor(input.knownTotal);
  }
  return invoke<GamePage>('games_list_page', args);
}

/** 一次刷新或全量补读最多拉取多少页，防止异常游标把读取拖成无限循环。 */
const MAX_PAGES_PER_READ = 200;

/**
 * 按「刷新前已经加载了多少行」重新读满。
 *
 * 刷新会把 `games` 整个换掉，只读第一页就等于把用户翻到的第 5 页丢掉——
 * 明明只是改了部游戏的状态，回来却发现列表缩回 200 行、滚动位置回顶。
 * 所以按目标行数逐页补读，直到够数或没有下一页。
 */
async function readPages(targetRows: number, knownTotal?: number | null): Promise<GamePage> {
  const first = await gamesListPage({ cursor: null, knownTotal });
  const rows = [...first.rows];
  let nextCursor = first.nextCursor;
  let pages = 1;
  while (nextCursor !== null && rows.length < targetRows && pages < MAX_PAGES_PER_READ) {
    // G3: 首屏已经拿到筛选结果总数，后续页直接回传，后端据此跳过 COUNT。
    const page = await gamesListPage({ cursor: nextCursor, knownTotal: first.total });
    // 游标实现出错时可能原地打转；宁可少读也不要死循环。
    if (page.rows.length === 0) {
      nextCursor = page.nextCursor;
      break;
    }
    rows.push(...page.rows);
    nextCursor = page.nextCursor;
    pages += 1;
  }
  return { rows, nextCursor, total: first.total };
}

/**
 * Shared cache for the rows every library-flavoured page renders.
 *
 * 首页、游戏库 and 游戏文件夹 all show the same `games_list` / `tags_list` /
 * `games_tags_get` / `games_stats` rows, and `App.tsx` keys `<main>` by
 * pathname, so each navigation mounted a brand-new page component with its own
 * `useState` — which meant a full reload and a blank screen on every single
 * visit. This store owns that data instead:
 *
 * - `refreshLibraryData()` is the only entry point. Concurrent callers share
 *   one in-flight request, so a navigation during a refresh joins it instead
 *   of queueing another.
 * - The rows already on screen are kept until the new ones arrive. `loading`
 *   is only true when there is nothing cached to show, so the shimmer and the
 *   "载入中…" labels stay for a genuine first load and never flash on the way
 *   back from another page.
 * - `revision` bumps after every successful refresh, for views built from the
 *   same rows (游玩记录 / 统计) that need to re-run their own effects.
 */
interface LibraryDataState {
  games: Game[];
  tags: Tag[];
  links: Array<[number, number]>;
  stats: GameStats | null;
  folders: LibraryFolder[];
  /** True once the game rows were read at least once. */
  loaded: boolean;
  /** True once the folder definitions were read (or seeded) at least once. */
  foldersLoaded: boolean;
  /** A load with nothing to show yet — the only state that blanks a page. */
  loading: boolean;
  /** A background refresh while cached rows stay on screen. */
  refreshing: boolean;
  revision: number;
  /** Set only when a load failed and there was no cached data to fall back on. */
  error: string | null;
  /**
   * 是否已切到游标分页。
   *
   * 一旦库超过 `LIBRARY_PAGING_THRESHOLD`，`games` 里只保留已经翻到的页，
   * 后面的行按需追加。切换是单向的：这个标记只由「这次读到了多少行」决定，
   * 用户删库删到 500 以下时会随下一次全量刷新自然回到 `false`。
   */
  paging: boolean;
  /** 下一页的游标；`null` 表示已经到底（或没在分页模式）。 */
  nextCursor: string | null;
  /** 正在追加下一页——用来禁用「加载更多」按钮，避免重复请求。 */
  loadingMore: boolean;
  /** 正在补齐剩余全部页（搜索、筛选、全选或需要全库数据的页面触发）。 */
  loadingAll: boolean;
  /** 分页模式下整个筛选结果的行数，用于「已加载 x / y」。 */
  pagedTotal: number | null;
  /**
   * Wave1 G1 — fine-grained cache updates. Each returns `true` when the change
   * was applied locally; `false` means the cache cannot represent it safely
   * (not loaded yet, unknown row in paging mode, …) and the caller should fall
   * back to `refreshLibraryData()`. They never issue IPC themselves except
   * `refreshCachedStats`.
   */
  upsertCachedGame: (game: Game) => boolean;
  removeCachedGame: (id: number) => boolean;
  setCachedGameTags: (gameId: number, tagIds: readonly number[]) => boolean;
  upsertCachedTag: (tag: Tag) => boolean;
  removeCachedTag: (id: number) => boolean;
  mergeCachedTag: (removedId: number, targetId: number) => boolean;
  patchCachedStats: (partial: Partial<GameStats>) => boolean;
  refreshCachedStats: () => Promise<boolean>;
}

export const useLibraryDataStore = create<LibraryDataState>(() => ({
  games: [],
  tags: [],
  links: [],
  stats: null,
  folders: [],
  loaded: false,
  foldersLoaded: false,
  // Mirrors the old `useState(true)`: the first render must not briefly show
  // the "游戏库还是空的" empty state before the mount effect runs.
  loading: true,
  refreshing: false,
  revision: 0,
  error: null,
  paging: false,
  nextCursor: null,
  loadingMore: false,
  loadingAll: false,
  pagedTotal: null,
  upsertCachedGame: game => applyToCache(state => applyUpsertGame(state, game)),
  removeCachedGame: id => applyToCache(state => applyRemoveGame(state, id)),
  setCachedGameTags: (gameId, tagIds) => applyToCache(state => applySetGameTags(state, gameId, tagIds)),
  upsertCachedTag: tag => applyToCache(state => applyUpsertTag(state, tag)),
  removeCachedTag: id => applyToCache(state => applyRemoveTag(state, id)),
  mergeCachedTag: (removedId, targetId) => applyToCache(state => applyMergeTag(state, removedId, targetId)),
  patchCachedStats: partial => applyToCache(state => {
    const stats = patchStats(state.stats, partial);
    return stats === state.stats ? null : { ...state, stats };
  }),
  refreshCachedStats: async () => {
    const stats = await gamesStats();
    const current = useLibraryDataStore.getState();
    if (!current.loaded) return false;
    useLibraryDataStore.setState({ stats, revision: current.revision + 1 });
    return true;
  },
}));

let fetchInFlight: Promise<void> | null = null;
/**
 * Bumped by every write. A read snapshots it when it starts and compares it
 * when it finishes: a write that landed mid-read may not be reflected in the
 * rows it fetched, so the store reads once more instead of publishing stale
 * data (and then waits for the next navigation to notice).
 */
let writeSequence = 0;
/**
 * Number of change signals this module itself produced (through the mutation
 * handler registered with `db.ts`) that must not trigger a full re-read. Other
 * subscribers still receive every signal; only our own listener skips it.
 */
let selfSignals = 0;

/**
 * Commit one incremental change to the cache. Returns `false` when the reducer
 * declined (nothing is committed then). `writeSequence` is bumped so a refresh
 * that started before this write is discarded and re-read instead of
 * overwriting the newer rows with stale ones.
 */
function applyToCache(update: (state: LibraryDataState) => LibraryDataState | null): boolean {
  const current = useLibraryDataStore.getState();
  const next = update(current);
  if (!next) return false;
  writeSequence += 1;
  if (next !== current) {
    useLibraryDataStore.setState({ ...next, revision: current.revision + 1 });
  }
  return true;
}

/**
 * Apply the mutation descriptors emitted by `db.ts` after a single-row write.
 * Returning `false` lets `db.ts` broadcast as before so the listener below
 * performs a full refresh.
 */
function applyLibraryMutations(mutations: readonly LibraryMutation[]): boolean {
  const store = useLibraryDataStore.getState();
  if (!store.loaded) return false;
  for (const mutation of mutations) {
    const current = useLibraryDataStore.getState();
    let applied: boolean;
    switch (mutation.type) {
      case 'game-upsert': applied = current.upsertCachedGame(mutation.game); break;
      case 'game-remove': applied = current.removeCachedGame(mutation.id); break;
      case 'game-tags': applied = current.setCachedGameTags(mutation.gameId, mutation.tagIds); break;
      case 'tag-upsert': applied = current.upsertCachedTag(mutation.tag); break;
      case 'tag-remove': applied = current.removeCachedTag(mutation.id); break;
      case 'tag-merge': applied = current.mergeCachedTag(mutation.removedId, mutation.targetId); break;
      default: applied = false;
    }
    if (!applied) return false;
  }
  selfSignals += 1;
  return true;
}

if (typeof dbBridge.registerLibraryMutationHandler === 'function') {
  dbBridge.registerLibraryMutationHandler(applyLibraryMutations);
}

/**
 * Writes anywhere in the app (标签页, 详情页, 元数据, AI 助手) announce
 * themselves through `library-signal`, so the cached rows here never outlive an
 * edit made elsewhere. The refresh keeps whatever is on screen until the new
 * rows arrive, exactly like a manual refresh.
 */
onLibraryDataChanged(() => {
  if (selfSignals > 0) {
    // Our own incremental write: the cache is already up to date.
    selfSignals -= 1;
    return;
  }
  writeSequence += 1;
  void refreshLibraryData();
});

/** Read the game rows once; later calls resolve immediately. */
export function ensureLibraryData(): Promise<void> {
  if (useLibraryDataStore.getState().loaded) return Promise.resolve();
  return refreshLibraryData();
}

/**
 * Re-read the game rows.
 *
 * Never rejects: a failure is recorded in `error` for the page to render while
 * the cached rows stay on screen, and the next navigation retries.
 *
 * 库大到 `LIBRARY_PAGING_THRESHOLD` 以上时只读需要的那几页：一次刷新从「几千行 +
 * 每行 300 字简介」变成「200 行起」，IPC 负载和 React 的首次 diff 都跟着降下来。
 * 翻页由 `loadMoreLibraryGames()` 追加；刷新时按刷新前的行数补读，翻到第几页
 * 就还读几页，不会把用户翻过的页丢回第一页。
 */
export function refreshLibraryData(): Promise<void> {
  // A caller arriving during a read joins it; if a write landed meanwhile the
  // finishing read re-runs itself, so joining is still correct.
  if (fetchInFlight) return fetchInFlight;
  // 翻页在途时先等它落地再刷新。两件事同时进行时，翻页那一页会带着旧
  // `writeSequence` 回来被丢弃，而刷新只读第一页——用户已经翻到第 5 页的
  // 列表会当场缩回 200 行。等它落地再刷新，刷新就能按「已加载几页」重新读满。
  if (moreInFlight) return moreInFlight.then(() => refreshLibraryData());
  if (loadAllInFlight) return loadAllInFlight.then(() => refreshLibraryData());
  const startedAt = writeSequence;
  const state = useLibraryDataStore.getState();
  const blank = !state.loaded;
  useLibraryDataStore.setState(blank
    ? { loading: true, refreshing: false, error: null }
    : { refreshing: true, error: null });

  /**
   * 分页与否由**库的真实行数**决定，而不是「手上已经有多少行」。
   *
   * 用「手上行数」推断会漏掉首屏：那时手上是 0 行，只能全量读，读完 600 行
   * 之后 `nextCursor` 是 null，`paging` 又被记成 false——下一次任意刷新（刷新
   * 按钮、批量改状态、启动游戏回来）才发现「啊，600 行」，于是切到分页分支，
   * 把 600 行整体换成第一页 200 行。用户看到列表突然缩水、滚动位置跳回顶部。
   *
   * `games_stats` 的 `total` 是同一张表的 `COUNT(*)`，一次聚合查询就能在**决定
   * 读多少行之前**知道库有多大，于是首屏就能直接按正确的规模读，不需要「先错
   * 一次再纠正」。代价是刷新多一次本地 SQLite 聚合查询（微秒级）。
   */
  const read = (async () => {
    // Start stats, tags and tag-links concurrently; kick off games read as soon
    // as stats resolves without waiting for tags/links.
    const tagsPromise = tagsList();
    const linksPromise = gamesTagsGet();
    const stats = await gamesStats();
    const paged = state.paging || shouldStartPaging(stats.total);
    const targetRows = state.games.length > 0 && !state.paging
      ? Math.max(state.games.length, stats.total)
      : state.games.length;
    const pagePromise = paged
      ? readPages(targetRows, stats.total)
      : gamesList().then((games): GamePage => ({ rows: games, nextCursor: null, total: games.length }));
    const [page, tags, links] = await Promise.all([pagePromise, tagsPromise, linksPromise]);
    return { games: page.rows, tags, links, stats, nextCursor: page.nextCursor, total: page.total };
  })();

  fetchInFlight = read
    .then(result => {
      if (writeSequence !== startedAt) return;
      useLibraryDataStore.setState(current => ({
        games: result.games,
        tags: result.tags,
        links: result.links,
        stats: result.stats,
        loaded: true,
        error: null,
        revision: current.revision + 1,
        // 只有真的还有下一页时才算「分页模式」；一页装得下就是完整数据。
        paging: result.nextCursor !== null,
        nextCursor: result.nextCursor,
        pagedTotal: result.nextCursor === null ? null : result.total,
        loadingMore: false,
        loadingAll: false,
      }));
    })
    .catch(cause => {
      useLibraryDataStore.setState({ error: cause instanceof Error ? cause.message : String(cause) });
    })
    .finally(() => {
      fetchInFlight = null;
      useLibraryDataStore.setState({ loading: false, refreshing: false });
      if (writeSequence !== startedAt) void refreshLibraryData();
    });
  return fetchInFlight;
}

/**
 * 是否该切到分页：库的规模已经超过一次全量读取的舒适区。
 *
 * 抽成纯函数是为了能单测——阈值本身没有逻辑，但「已经加载了多少行」这个
 * 判断散在刷新和追加两处，容易一边改一边忘。
 */
export function shouldStartPaging(loadedCount: number): boolean {
  return loadedCount >= LIBRARY_PAGING_THRESHOLD;
}

/**
 * 把一页新行拼到已有行后面。
 *
 * 去重按 `id`：翻页期间如果有写入改了某行的排序键（比如把它从「无手动排序」
 * 挪进手动排序区），它可能在前一页和新一页各出现一次。重复的 `id` 会让
 * React 报重复 key，也会让统计数字对不上，所以以先出现的那份为准。
 */
export function mergeGamePage(current: readonly Game[], incoming: readonly Game[]): Game[] {
  const seen = new Set(current.map(game => game.id));
  const merged = current.slice();
  for (const game of incoming) {
    if (seen.has(game.id)) continue;
    seen.add(game.id);
    merged.push(game);
  }
  return merged;
}

let moreInFlight: Promise<void> | null = null;
let loadAllInFlight: Promise<void> | null = null;

/**
 * 追加下一页。
 *
 * 只在分页模式下有效；调用方（库页底部的「加载更多」或滚动到底）可以重复
 * 调用——在途请求会被复用，避免同一次滚动触发好几页。
 */
export function loadMoreLibraryGames(): Promise<void> {
  if (moreInFlight) return moreInFlight;
  if (loadAllInFlight) return loadAllInFlight;
  const state = useLibraryDataStore.getState();
  // 用 `=== null` 而不是 `!state.nextCursor`：空串不是「到底了」，它是游标
  // 编码出的一个合法字符串边界值，用真值判断会把它误当成最后一页。
  if (!state.paging || state.nextCursor === null) return Promise.resolve();
  const startedAt = writeSequence;
  const cursor = state.nextCursor;
  useLibraryDataStore.setState({ loadingMore: true });
  // G3: 翻页时回传已知总数（上一页的 total，没有则回退到统计总数），
  // 后端在无筛选游标页上跳过重复的 COUNT。
  moreInFlight = gamesListPage({ cursor, knownTotal: state.pagedTotal ?? state.stats?.total ?? null })
    .then(page => {
      if (writeSequence !== startedAt) return;
      useLibraryDataStore.setState(current => ({
        games: mergeGamePage(current.games, page.rows),
        nextCursor: page.nextCursor,
        paging: page.nextCursor !== null,
        pagedTotal: page.nextCursor === null ? null : page.total,
        revision: current.revision + 1,
      }));
    })
    .catch(cause => {
      useLibraryDataStore.setState({ error: cause instanceof Error ? cause.message : String(cause) });
    })
    .finally(() => {
      moreInFlight = null;
      useLibraryDataStore.setState({ loadingMore: false });
    });
  return moreInFlight;
}

/**
 * 补齐分页模式下尚未读取的剩余全部页。
 *
 * 搜索、筛选、非默认排序、全选、文件夹与首页统计都需要完整库行；
 * 复用同一个在途 Promise，避免多处同时触发重复游标读取。
 */
export function loadAllLibraryGames(): Promise<void> {
  if (loadAllInFlight) return loadAllInFlight;
  if (fetchInFlight) {
    return fetchInFlight.then(() => (useLibraryDataStore.getState().error ? undefined : loadAllLibraryGames()));
  }
  if (moreInFlight) {
    return moreInFlight.then(() => (useLibraryDataStore.getState().error ? undefined : loadAllLibraryGames()));
  }
  const state = useLibraryDataStore.getState();
  if (!state.paging || state.nextCursor === null) return Promise.resolve();
  const startedAt = writeSequence;
  let cursor: string | null = state.nextCursor;
  let total = state.pagedTotal ?? state.games.length;
  const accumulated: Game[] = [];
  let pages = 0;
  useLibraryDataStore.setState({ loadingMore: true, loadingAll: true, error: null });
  loadAllInFlight = (async () => {
    // G3: 第一页只在 `pagedTotal` 已知时回传（`games.length` 只是已加载行数，
    // 不等于筛选总数，不能当作 knownTotal）；拿到首页 total 之后逐页回传。
    let knownTotal: number | null = typeof state.pagedTotal === 'number' ? state.pagedTotal : null;
    while (cursor !== null && pages < MAX_PAGES_PER_READ) {
      const page = await gamesListPage({ cursor, knownTotal });
      if (writeSequence !== startedAt) return;
      total = page.total;
      knownTotal = page.total;
      if (page.rows.length === 0) {
        cursor = page.nextCursor;
        break;
      }
      accumulated.push(...page.rows);
      cursor = page.nextCursor;
      pages += 1;
    }
    if (writeSequence !== startedAt) return;
    useLibraryDataStore.setState(current => ({
      games: mergeGamePage(current.games, accumulated),
      nextCursor: cursor,
      paging: cursor !== null,
      pagedTotal: cursor === null ? null : total,
      revision: current.revision + 1,
    }));
  })()
    .catch(cause => {
      if (writeSequence !== startedAt) return;
      const message = cause instanceof Error ? cause.message : String(cause);
      if (accumulated.length > 0) {
        useLibraryDataStore.setState(current => ({
          games: mergeGamePage(current.games, accumulated),
          nextCursor: cursor,
          paging: cursor !== null,
          pagedTotal: cursor === null ? null : total,
          revision: current.revision + 1,
          error: message,
        }));
      } else {
        useLibraryDataStore.setState({ error: message });
      }
    })
    .finally(() => {
      loadAllInFlight = null;
      useLibraryDataStore.setState({ loadingMore: false, loadingAll: false });
    });
  return loadAllInFlight;
}

/**
 * Seed the folder definitions from the startup settings dump.
 *
 * `main.tsx` already reads every setting once; taking the folder key from that
 * same snapshot means 游戏文件夹 can paint its folder list on the first frame
 * instead of waiting for its own `settings_get`.
 */
export function seedLibraryFolders(snapshot: SettingsSnapshot): void {
  const raw = snapshotValue(snapshot, FOLDERS_KEY);
  if (raw === undefined) return;
  useLibraryDataStore.setState({ folders: parseFolders(raw ?? null), foldersLoaded: true });
}

/** Read the folder definitions from the settings table. */
export function readLibraryFolders(): Promise<LibraryFolder[]> {
  return settingsGet(FOLDERS_KEY).then(raw => parseFolders(raw));
}

/** Publish folder definitions after they were read or saved. */
export function applyLibraryFolders(next: LibraryFolder[]): void {
  useLibraryDataStore.setState({ folders: next, foldersLoaded: true });
}

/** Optimistic game updates (favourite toggles, status changes) land here. */
export function setLibraryGames(value: Game[] | ((current: Game[]) => Game[])): void {
  useLibraryDataStore.setState(state => ({
    games: typeof value === 'function' ? value(state.games) : value,
  }));
}

/** 原地增量写入或更新单条游戏记录，并同步维护统计计数（含 favorite / status）。 */
export function upsertCachedGame(game: Game): void {
  useLibraryDataStore.setState(state => applyUpsertGame(state, game) ?? state);
}

// Serialize repeated clicks for one game while allowing other games to update independently.
const favoriteWrites = new Map<number, Promise<void>>();

export async function toggleLibraryFavorite(game: Game): Promise<void> {
  const previous = favoriteWrites.get(game.id);
  const save = async () => {
    const current = useLibraryDataStore.getState().games.find(row => row.id === game.id);
    const before = (current ?? game).favorite;
    const favorite = before === 1 ? 0 : 1;
    if (current) useLibraryDataStore.getState().upsertCachedGame({ ...current, favorite });
    try {
      // gameUpdate publishes the saved row and updates stats through the cache reducer.
      await dbBridge.gameUpdate(game.id, { favorite });
    } catch (cause) {
      const state = useLibraryDataStore.getState();
      const latest = state.games.find(row => row.id === game.id);
      if (current && latest?.favorite === favorite) state.upsertCachedGame({ ...latest, favorite: before });
      throw cause;
    }
  };
  const write = previous ? previous.then(save, save) : save();
  favoriteWrites.set(game.id, write);
  try {
    await write;
  } finally {
    if (favoriteWrites.get(game.id) === write) favoriteWrites.delete(game.id);
  }
}

export function setLibraryStats(value: GameStats | ((current: GameStats | null) => GameStats)): void {
  useLibraryDataStore.setState(state => ({
    stats: typeof value === 'function' ? value(state.stats) : value,
  }));
}

export function removeCachedTags(ids: ReadonlySet<number>): void {
  if (!ids.size) return;
  useLibraryDataStore.setState(state => ({
    tags: state.tags.filter(tag => !ids.has(tag.id)),
    links: state.links.filter(([, tagId]) => !ids.has(tagId)),
  }));
}
