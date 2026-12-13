import { test } from 'node:test';
import { normalizeFilters } from '../src/features/library/preferences.ts';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { URL, fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');

const compiled = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  stdin: {
    contents: `export * from './src/features/library/library-filter';`,
    resolveDir: root, loader: 'ts',
  },
});

const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, mod, mod.exports);
const { filterLibraryGames, needsFullLibraryGames } = mod.exports;

function makeGame(id, overrides = {}) {
  return {
    id,
    title: `Game ${id}`,
    originalTitle: null,
    developer: null,
    releaseDate: null,
    status: 'unplayed',
    rating: null,
    favorite: 0,
    coverPath: null,
    description: null,
    installPath: `C:/games/${id}`,
    exePath: null,
    launchArgs: null,
    workdir: null,
    savePath: null,
    playTimeSeconds: 0,
    lastPlayedAt: null,
    notes: null,
    vndbId: null,
    bangumiId: null,
    twodfanId: null,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function baseFilterInput(overrides = {}) {
  return {
    games: [],
    folderPage: false,
    folderTab: 'society',
    activeFolder: '',
    activeSociety: null,
    activeStatus: null,
    folders: [],
    installation: 'all',
    archived: {},
    search: '',
    searchHits: null,
    tagsByGame: new Map(),
    tagById: new Map(),
    statuses: [],
    favoriteOnly: false,
    developerIdentities: new Set(),
    activeTagIds: [],
    tagMode: 'any',
    ...overrides,
  };
}

test('分页模式下后端搜索返回的新行会直接进入筛选结果，不必等全部页加载完', () => {
  const loadedGame = makeGame(1, { title: '白色相簿' });
  const unloadedMatch = makeGame(650, { title: '女友为了我变成4i', status: 'playing', favorite: 1 });

  const results = filterLibraryGames(baseFilterInput({
    games: [loadedGame],
    search: '女友',
    searchHits: {
      needle: '女友',
      ids: new Set([650]),
      rows: [unloadedMatch],
    },
  }));

  assert.deepEqual(results.map((game) => game.id), [650]);
});

test('searchHits.rows 与已加载行重复时优先保留本地已加载行（含乐观更新）', () => {
  const localOptimistic = makeGame(10, { title: '千恋万花', favorite: 1 });
  const staleRemote = makeGame(10, { title: '千恋万花', favorite: 0 });

  const results = filterLibraryGames(baseFilterInput({
    games: [localOptimistic],
    search: '千恋',
    favoriteOnly: true,
    searchHits: {
      needle: '千恋',
      ids: new Set([10]),
      rows: [staleRemote],
    },
  }));

  assert.deepEqual(results.map((game) => ({ id: game.id, favorite: game.favorite })), [{ id: 10, favorite: 1 }]);
});

test('searchHits.rows 补充进来的游戏仍严格遵守状态、收藏、标签等筛选条件', () => {
  const matchButWrongStatus = makeGame(701, { title: '魔女的夜宴', status: 'unplayed', favorite: 0 });
  const matchAndValid = makeGame(702, { title: '魔女的夜宴FD', status: 'completed', favorite: 1 });

  const results = filterLibraryGames(baseFilterInput({
    games: [],
    search: '魔女',
    statuses: ['completed'],
    favoriteOnly: true,
    searchHits: {
      needle: '魔女',
      ids: new Set([701, 702]),
      rows: [matchButWrongStatus, matchAndValid],
    },
  }));

  assert.deepEqual(results.map((game) => game.id), [702]);
});

test('过期关键词的 searchHits 不会污染当前搜索结果', () => {
  const staleMatch = makeGame(710, { title: '其他游戏' });
  const results = filterLibraryGames(baseFilterInput({
    games: [],
    search: '新关键词',
    searchHits: {
      needle: '旧关键词',
      ids: new Set([710]),
      rows: [staleMatch],
    },
  }));

  assert.deepEqual(results, []);
});

test('needsFullLibraryGames 仅在无筛选的默认库序浏览时返回 false', () => {
  assert.equal(needsFullLibraryGames({
    hasFilters: false,
    folderPage: false,
    selectMode: false,
    pickerOpen: false,
    sortKey: 'title',
    sortDirection: 'asc',
  }), false);

  assert.equal(needsFullLibraryGames({
    hasFilters: false,
    folderPage: false,
    selectMode: false,
    pickerOpen: false,
    sortKey: 'manual',
    sortDirection: 'asc',
  }), false);

  for (const overrides of [
    { hasFilters: true },
    { folderPage: true },
    { selectMode: true },
    { pickerOpen: true },
    { sortKey: 'title', sortDirection: 'desc' },
    { sortKey: 'rating', sortDirection: 'desc' },
    { sortKey: 'lastPlayedAt', sortDirection: 'desc' },
    { sortKey: 'createdAt', sortDirection: 'desc' },
  ]) {
    assert.equal(needsFullLibraryGames({
      hasFilters: false,
      folderPage: false,
      selectMode: false,
      pickerOpen: false,
      sortKey: 'title',
      sortDirection: 'asc',
      ...overrides,
    }), true);
  }
});

test('person filters intersect other filters and include remote pages', () => {
  const input = baseFilterInput({
    games: [makeGame(1), makeGame(2, { status: 'playing' })],
    statuses: ['unplayed'],
    search: 'game',
    searchHits: { needle: 'game', ids: new Set([3]), rows: [makeGame(3)] },
  });
  const ids = personGameIds => filterLibraryGames({ ...input, personGameIds }).map(game => game.id);
  assert.deepEqual(ids(undefined), [1, 3]);
  assert.deepEqual(ids(new Set()), []);
  assert.deepEqual(ids(new Set([2, 3])), [3]);
});

test('person preferences keep role, punctuation and name, and clear invalid keys', () => {
  assert.equal(normalizeFilters({ person: 'cv:A:B' }).person, 'cv:A:B');
  assert.equal(normalizeFilters({ person: 'scenario:甲' }).person, 'scenario:甲');
  assert.equal(normalizeFilters({ person: 'cv:' }).person, undefined);
  assert.equal(normalizeFilters({ person: 'unknown:甲' }).person, undefined);
  assert.equal(normalizeFilters({}).person, undefined);
});
