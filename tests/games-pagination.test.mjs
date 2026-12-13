import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * 分页这一层的测试只覆盖「前端怎么管理游标」，不覆盖 SQL 排序。
 *
 * 游标的编解码和行值比较都在 Rust 侧（`commands/games.rs` 的
 * `encode_cursor` / `decode_cursor` 与 `mod tests`），那边能直接跑真实
 * SQLite，比在 JS 里模拟一遍更有意义。这里要钉住的是另一类问题：阈值判断、
 * 去重合并、追加请求的去重与游标推进——这些错了会让库页少行、重行，
 * 或者反复请求同一页。
 */

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');

const compiled = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  stdin: {
    contents: `
      export * from './src/features/library/data-store';
      export { notifyLibraryDataChanged } from './src/lib/library-signal';
    `,
    resolveDir: root, loader: 'ts',
  },
  plugins: [
    {
      name: 'stub-db',
      setup(builder) {
        builder.onResolve({ filter: /^@\/lib\/db$/ }, () => ({ path: 'stub-db', namespace: 'stub' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents: `
            export const gamesList = (...args) => globalThis.__db.gamesList(...args);
            export const tagsList = (...args) => globalThis.__db.tagsList(...args);
            export const gamesTagsGet = (...args) => globalThis.__db.gamesTagsGet(...args);
            export const gamesStats = (...args) => globalThis.__db.gamesStats(...args);
            export const settingsGet = (...args) => globalThis.__db.settingsGet(...args);
          `,
          loader: 'js',
        }));
      },
    },
    {
      // `invoke` 是唯一一条会走到分页命令的路径，换成可观测的假桥。
      name: 'stub-logging',
      setup(builder) {
        builder.onResolve({ filter: /^@\/lib\/logging$/ }, () => ({ path: 'stub-logging', namespace: 'stub-logging' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub-logging' }, () => ({
          contents: `
            export const invoke = (...args) => globalThis.__invoke(...args);
            export const recordLog = () => {};
            export const flushLogs = async () => {};
          `,
          loader: 'js',
        }));
      },
    },
  ],
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, mod, mod.exports);
const {
  loadAllLibraryGames, loadMoreLibraryGames, mergeGamePage, refreshLibraryData, shouldStartPaging,
  useLibraryDataStore, LIBRARY_PAGE_SIZE, LIBRARY_PAGING_THRESHOLD,
  notifyLibraryDataChanged,
} = mod.exports;

const game = id => ({ id, title: `游戏 ${id}`, status: 'completed' });

function resetState(patch = {}) {
  useLibraryDataStore.setState({
    games: [], tags: [], links: [], stats: null, folders: [], loaded: true,
    foldersLoaded: true, loading: false, refreshing: false, revision: 0, error: null,
    paging: false, nextCursor: null, loadingMore: false, loadingAll: false, pagedTotal: null,
    ...patch,
  });
}

/** 一个记录调用的假 IPC 桥：返回预设的页，并允许挂起以便观察在途状态。 */
function stubInvoke(pages) {
  const calls = [];
  const queue = [...pages];
  globalThis.__invoke = async (command, args) => {
    calls.push({ command, args });
    const next = queue.shift();
    if (!next) throw new Error('测试没有为这一页准备返回值');
    return next;
  };
  return calls;
}

/**
 * 刷新会先问 `games_stats` 要总行数，再决定读 200 行还是全量。
 * 所以这里的 `total` 必须显式给——它是判断要不要进分页的唯一依据。
 */
const noDb = (total = 0) => {
  globalThis.__db = {
    gamesList: async () => [],
    tagsList: async () => [],
    gamesTagsGet: async () => [],
    gamesStats: async () => ({ total, favorite: 0, playTimeSeconds: 0, byStatus: {} }),
    settingsGet: async () => null,
  };
};

test('分页阈值：低于 500 部继续全量，达到才切换', () => {
  assert.equal(shouldStartPaging(0), false);
  assert.equal(shouldStartPaging(LIBRARY_PAGING_THRESHOLD - 1), false);
  assert.equal(shouldStartPaging(LIBRARY_PAGING_THRESHOLD), true, '刚好 500 部就切，阈值是闭区间');
  assert.equal(shouldStartPaging(5000), true);
});

test('合并时按 id 去重，重复行以先出现的那份为准', () => {
  const current = [game(1), game(2)];
  const merged = mergeGamePage(current, [{ ...game(2), title: '旧标题' }, game(3)]);
  assert.deepEqual(merged.map(item => item.id), [1, 2, 3]);
  assert.equal(merged[1].title, '游戏 2', '已有行不被后一页覆盖');
});

test('合并返回新数组，不就地修改传入的当前页', () => {
  const current = [game(1)];
  const merged = mergeGamePage(current, [game(2)]);
  assert.notEqual(merged, current);
  assert.equal(current.length, 1, 'zustand 的不可变约定要求旧数组保持不变');
});

test('没在分页模式时 loadMore 什么都不做', async () => {
  noDb();
  const calls = stubInvoke([]);
  resetState({ paging: false, nextCursor: 'x' });
  await loadMoreLibraryGames();
  assert.equal(calls.length, 0, '全量模式下没有下一页可翻');
});

test('分页模式但游标已空时 loadMore 什么都不做', async () => {
  noDb();
  const calls = stubInvoke([]);
  resetState({ paging: true, nextCursor: null, games: [game(1)] });
  await loadMoreLibraryGames();
  assert.equal(calls.length, 0, '到底了就不该再发请求');
});

test('loadMore 把游标、条数和筛选参数原样交给 games_list_page', async () => {
  noDb();
  const calls = stubInvoke([{ rows: [game(2)], nextCursor: 'next', total: 3 }]);
  resetState({ paging: true, nextCursor: 'cursor-1', games: [game(1)] });
  await loadMoreLibraryGames();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'games_list_page');
  assert.deepEqual(calls[0].args, {
    cursor: 'cursor-1', limit: LIBRARY_PAGE_SIZE, search: null, status: null, favoriteOnly: null,
  });
});

test('loadMore 追加行并推进游标', async () => {
  noDb();
  stubInvoke([{ rows: [game(2), game(3)], nextCursor: 'cursor-2', total: 3 }]);
  resetState({ paging: true, nextCursor: 'cursor-1', games: [game(1)] });
  await loadMoreLibraryGames();
  const state = useLibraryDataStore.getState();
  assert.deepEqual(state.games.map(item => item.id), [1, 2, 3]);
  assert.equal(state.nextCursor, 'cursor-2');
  assert.equal(state.pagedTotal, 3);
  assert.equal(state.paging, true);
  assert.equal(state.loadingMore, false, '收尾必须把 loading 标记放掉');
});

test('最后一页把 nextCursor 清空并退出分页模式', async () => {
  noDb();
  stubInvoke([{ rows: [game(2)], nextCursor: null, total: 2 }]);
  resetState({ paging: true, nextCursor: 'cursor-1', games: [game(1)] });
  await loadMoreLibraryGames();
  const state = useLibraryDataStore.getState();
  assert.equal(state.nextCursor, null);
  assert.equal(state.paging, false);
  assert.equal(state.pagedTotal, null, '到底之后总数就没意义了');
});

test('并发调用 loadMore 共用同一次请求', async () => {
  noDb();
  let resolvePage;
  const calls = [];
  globalThis.__invoke = async (command, args) => {
    calls.push({ command, args });
    return new Promise(resolve => { resolvePage = resolve; });
  };
  resetState({ paging: true, nextCursor: 'cursor-1', games: [game(1)] });
  const first = loadMoreLibraryGames();
  const second = loadMoreLibraryGames();
  assert.equal(useLibraryDataStore.getState().loadingMore, true);
  resolvePage({ rows: [game(2)], nextCursor: null, total: 2 });
  await Promise.all([first, second]);
  assert.equal(calls.length, 1, '同一次滚动只该打一次 IPC');
});

test('loadMore 失败时保留已有行并记录错误', async () => {
  noDb();
  globalThis.__invoke = async () => { throw new Error('数据库已锁定'); };
  resetState({ paging: true, nextCursor: 'cursor-1', games: [game(1)] });
  await loadMoreLibraryGames();
  const state = useLibraryDataStore.getState();
  assert.deepEqual(state.games.map(item => item.id), [1], '翻页失败不能把已经看到的行抹掉');
  assert.equal(state.error, '数据库已锁定');
  assert.equal(state.loadingMore, false);
  assert.equal(state.nextCursor, 'cursor-1', '游标不动，下次还能重试同一页');
});

test('库里超过阈值后，刷新改走分页首屏', async () => {
  // 分页开关现在看的是 `games_stats.total`，不是「手上已经有多少行」——
  // 后者在首屏永远是 0，只能先全量读一遍才知道库有多大。
  noDb(900);
  const calls = stubInvoke([{ rows: [game(1), game(2)], nextCursor: 'cursor-2', total: 900 }]);
  resetState();
  await refreshLibraryData();
  assert.equal(calls[0].command, 'games_list_page');
  assert.equal(calls[0].args.cursor, null, '首屏不带游标');
  const state = useLibraryDataStore.getState();
  assert.deepEqual(state.games.map(item => item.id), [1, 2]);
  assert.equal(state.paging, true);
  assert.equal(state.nextCursor, 'cursor-2');
  assert.equal(state.pagedTotal, 900);
});

test('刷新会补读到刷新前的行数，不会把翻过的页丢回第一页', async () => {
  noDb(900);
  const calls = stubInvoke([
    { rows: [game(1), game(2)], nextCursor: 'cursor-2', total: 900 },
    { rows: [game(3), game(4)], nextCursor: null, total: 900 },
  ]);
  resetState({ paging: true, games: [game(1), game(2), game(3), game(4)], nextCursor: 'cursor-2' });
  await refreshLibraryData();
  assert.equal(calls.length, 2, '已经读到第 4 行，就要读满 4 行');
  assert.equal(calls[1].args.cursor, 'cursor-2');
  assert.deepEqual(useLibraryDataStore.getState().games.map(item => item.id), [1, 2, 3, 4]);
});

test('一页装得下的库不会进入分页模式', async () => {
  noDb(1);
  stubInvoke([{ rows: [game(1)], nextCursor: null, total: 1 }]);
  resetState({ games: Array.from({ length: LIBRARY_PAGING_THRESHOLD }, (_, index) => game(index + 1)) });
  await refreshLibraryData();
  const state = useLibraryDataStore.getState();
  assert.equal(state.paging, false, '没有下一页就不是分页模式');
  assert.equal(state.nextCursor, null);
  assert.equal(state.pagedTotal, null);
});

test('loadAllLibraryGames 补齐全部剩余页并去重退出分页', async () => {
  noDb();
  const calls = stubInvoke([
    { rows: [game(2), game(3)], nextCursor: 'cursor-2', total: 5 },
    { rows: [game(3), game(4), game(5)], nextCursor: null, total: 5 },
  ]);
  resetState({ paging: true, nextCursor: 'cursor-1', pagedTotal: 5, games: [game(1), game(2)] });
  await loadAllLibraryGames();
  assert.equal(calls.length, 2);
  assert.equal(calls[0].args.cursor, 'cursor-1');
  assert.equal(calls[1].args.cursor, 'cursor-2');
  const state = useLibraryDataStore.getState();
  assert.deepEqual(state.games.map(item => item.id), [1, 2, 3, 4, 5]);
  assert.equal(state.paging, false);
  assert.equal(state.nextCursor, null);
  assert.equal(state.pagedTotal, null);
  assert.equal(state.loadingAll, false);
  assert.equal(state.loadingMore, false);
});

test('非分页模式或游标已空时 loadAllLibraryGames 不发请求', async () => {
  noDb();
  const calls = stubInvoke([]);
  resetState({ paging: false, nextCursor: 'cursor-1', games: [game(1)] });
  await loadAllLibraryGames();
  resetState({ paging: true, nextCursor: null, games: [game(1)] });
  await loadAllLibraryGames();
  assert.equal(calls.length, 0);
});

test('并发 loadAllLibraryGames 与 loadMoreLibraryGames 复用同一次全量补读', async () => {
  noDb();
  let resolveFirst;
  const calls = [];
  globalThis.__invoke = async (command, args) => {
    calls.push({ command, args });
    if (calls.length === 1) {
      return new Promise(resolve => { resolveFirst = resolve; });
    }
    return { rows: [game(3)], nextCursor: null, total: 3 };
  };
  resetState({ paging: true, nextCursor: 'cursor-1', pagedTotal: 3, games: [game(1)] });
  const firstAll = loadAllLibraryGames();
  const secondAll = loadAllLibraryGames();
  const moreDuringAll = loadMoreLibraryGames();
  assert.equal(useLibraryDataStore.getState().loadingAll, true);
  assert.equal(useLibraryDataStore.getState().loadingMore, true);
  resolveFirst({ rows: [game(2)], nextCursor: 'cursor-2', total: 3 });
  await Promise.all([firstAll, secondAll, moreDuringAll]);
  assert.equal(calls.length, 2);
  assert.deepEqual(useLibraryDataStore.getState().games.map(item => item.id), [1, 2, 3]);
  assert.equal(useLibraryDataStore.getState().loadingAll, false);
  assert.equal(useLibraryDataStore.getState().loadingMore, false);
});

test('loadAllLibraryGames 中途失败时保留已拉到的页并推进游标以便重试', async () => {
  noDb();
  let attempt = 0;
  globalThis.__invoke = async (_command, args) => {
    attempt += 1;
    if (attempt === 1) return { rows: [game(2)], nextCursor: 'cursor-2', total: 3 };
    if (attempt === 2) throw new Error('磁盘繁忙');
    assert.equal(args.cursor, 'cursor-2');
    return { rows: [game(3)], nextCursor: null, total: 3 };
  };
  resetState({ paging: true, nextCursor: 'cursor-1', pagedTotal: 3, games: [game(1)] });
  await loadAllLibraryGames();
  const failedState = useLibraryDataStore.getState();
  assert.deepEqual(failedState.games.map(item => item.id), [1, 2]);
  assert.equal(failedState.nextCursor, 'cursor-2');
  assert.equal(failedState.paging, true);
  assert.equal(failedState.error, '磁盘繁忙');
  assert.equal(failedState.loadingAll, false);
  assert.equal(failedState.loadingMore, false);

  await loadAllLibraryGames();
  const retriedState = useLibraryDataStore.getState();
  assert.deepEqual(retriedState.games.map(item => item.id), [1, 2, 3]);
  assert.equal(retriedState.nextCursor, null);
  assert.equal(retriedState.paging, false);
  assert.equal(retriedState.error, null);
});

test('loadAllLibraryGames 期间发生写入时丢弃旧页并由刷新重载', async () => {
  noDb(900);
  let resolvePage;
  const calls = [];
  globalThis.__invoke = async (command, args) => {
    calls.push({ command, args });
    if (calls.length === 1) {
      return new Promise(resolve => { resolvePage = resolve; });
    }
    return { rows: [game(10), game(11)], nextCursor: 'fresh-cursor', total: 900 };
  };
  resetState({ paging: true, nextCursor: 'cursor-1', pagedTotal: 900, games: [game(1)] });
  const draining = loadAllLibraryGames();
  notifyLibraryDataChanged();
  resolvePage({ rows: [game(2)], nextCursor: null, total: 900 });
  await draining;
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  const state = useLibraryDataStore.getState();
  assert.deepEqual(state.games.map(item => item.id), [10, 11]);
  assert.equal(state.nextCursor, 'fresh-cursor');
});

test('已全量展开的大库新增游戏后刷新仍保持全量不截断回分页', async () => {
  noDb(600);
  const calls = stubInvoke([
    { rows: [game(1), game(2)], nextCursor: 'cursor-2', total: 600 },
    { rows: [game(3), game(4), game(5)], nextCursor: null, total: 600 },
  ]);
  // 之前已加载全部 4 部（paging: false），现在总数为 600 且分两页返回
  resetState({ paging: false, nextCursor: null, games: [game(1), game(2), game(3), game(4)] });
  await refreshLibraryData();
  assert.equal(calls.length, 2);
  const state = useLibraryDataStore.getState();
  assert.deepEqual(state.games.map(item => item.id), [1, 2, 3, 4, 5]);
  assert.equal(state.paging, false);
  assert.equal(state.nextCursor, null);
});
