import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * Wave1 G1: incremental library cache.
 *
 * The pure reducers are tested directly, then the real `db.ts` + real
 * `data-store.ts` are bundled together (Tauri bridge stubbed) to prove that a
 * single-row write patches the cache in place without re-reading
 * games/tags/links/stats, while batch-like writes still trigger a full refresh
 * and every other signal subscriber keeps receiving the broadcast.
 */

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');

const compiled = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  stdin: {
    contents: `
      export * as reducers from './src/features/library/data-store-reducers';
      export * as store from './src/features/library/data-store';
      export * as db from './src/lib/db';
      export { notifyLibraryDataChanged, onLibraryDataChanged } from './src/lib/library-signal';
    `,
    resolveDir: root, loader: 'ts',
  },
  plugins: [
    {
      name: 'stub-tauri-core',
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/api\/core$/ }, () => ({ path: 'core', namespace: 'stub-core' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub-core' }, () => ({
          contents: `
            export const invoke = (...args) => globalThis.__tauriInvoke(...args);
            export class Channel { constructor() {} }
          `,
          loader: 'js',
        }));
      },
    },
    {
      name: 'stub-tauri-sql',
      setup(builder) {
        builder.onResolve({ filter: /^@tauri-apps\/plugin-sql$/ }, () => ({ path: 'sql', namespace: 'stub-sql' }));
        builder.onLoad({ filter: /.*/, namespace: 'stub-sql' }, () => ({
          contents: `export default class Database {
              static load() { return Promise.resolve(new Database()); }
              constructor() {}
            }`,
          loader: 'js',
        }));
      },
    },
  ],
});
const mod = { exports: {} };
new Function('require', 'module', 'exports', compiled.outputFiles[0].text)(require, mod, mod.exports);
const { reducers, store, db, notifyLibraryDataChanged, onLibraryDataChanged } = mod.exports;

const GAME_STATUSES = ['unplayed', 'wishlist', 'playing', 'completed', 'on_hold', 'dropped'];
const game = (id, overrides = {}) => ({
  id, title: `游戏 ${id}`, originalTitle: null, developer: null, releaseDate: null,
  status: 'unplayed', rating: null, favorite: 0, coverPath: null, description: null,
  installPath: `D:/games/${id}`, exePath: null, launchArgs: null, workdir: null, savePath: null,
  playTimeSeconds: 0, lastPlayedAt: null, notes: null, vndbId: null, bangumiId: null,
  twodfanId: null, sortOrder: 0, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});
const tag = (id, name, color = null) => ({ id, name, color });
const statsOf = games => {
  const byStatus = new Map();
  let favorite = 0;
  let playTimeSeconds = 0;
  for (const g of games) {
    favorite += g.favorite === 1 ? 1 : 0;
    playTimeSeconds += g.playTimeSeconds;
    byStatus.set(g.status, (byStatus.get(g.status) ?? 0) + 1);
  }
  return {
    total: games.length, favorite, playTimeSeconds,
    byStatus: [...byStatus.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  };
};
const cacheState = (games, tags = [], links = [], extra = {}) => ({
  games, tags, links, stats: statsOf(games), loaded: true, paging: false, nextCursor: null, pagedTotal: null, ...extra,
});

// ---------------------------------------------------------------------------
// Pure reducers
// ---------------------------------------------------------------------------

test('applyUpsertGame patches an existing row, re-sorts on order change and adjusts stats', () => {
  const state = cacheState([game(1, { title: 'B' }), game(2, { title: 'A' }), game(3, { title: 'C', sortOrder: 1 })]);
  const next = reducers.applyUpsertGame(state, game(1, { title: 'A0', status: 'completed', favorite: 1, playTimeSeconds: 120 }));
  // manual-sort game 3 first, then 'A' < 'A0' < 'B'
  assert.deepEqual(next.games.map(g => g.id), [3, 2, 1]);
  assert.equal(next.games[2].status, 'completed');
  assert.deepEqual(next.stats, {
    total: 3, favorite: 1, playTimeSeconds: 120,
    byStatus: [['completed', 1], ['unplayed', 2]],
  });
  // untouched slices stay shared
  assert.equal(next.links, state.links);
  assert.equal(next.tags, state.tags);
  // original state not mutated
  assert.equal(state.games.find(g => g.id === 1).status, 'unplayed');
});

test('applyUpsertGame inserts new rows into a complete cache only', () => {
  const state = cacheState([game(1, { title: 'A' })]);
  const next = reducers.applyUpsertGame(state, game(2, { title: 'Z', status: 'playing' }));
  assert.deepEqual(next.games.map(g => g.id), [1, 2]);
  assert.deepEqual(next.stats, { total: 2, favorite: 0, playTimeSeconds: 0, byStatus: [['playing', 1], ['unplayed', 1]] });
  const paging = { ...state, paging: true, nextCursor: 'c', pagedTotal: 900 };
  assert.equal(reducers.applyUpsertGame(paging, game(2, { title: 'Z' })), null);
  // existing rows are still patched while paging, even if their order key changed
  const patched = reducers.applyUpsertGame(paging, game(1, { title: 'A', sortOrder: 5, favorite: 1 }));
  assert.equal(patched.games.length, 1);
  assert.equal(patched.games[0].favorite, 1);
  assert.equal(patched.pagedTotal, 900);
  assert.equal(reducers.applyUpsertGame({ ...state, loaded: false }, game(1)), null);
});

test('applyRemoveGame drops row, links and stats; unknown ids in paging mode fall back', () => {
  const state = cacheState(
    [game(1, { status: 'completed', favorite: 1, playTimeSeconds: 30 }), game(2)],
    [tag(5, '纯爱')], [[1, 5], [2, 5]], { paging: true, nextCursor: 'c', pagedTotal: 700 },
  );
  const next = reducers.applyRemoveGame(state, 1);
  assert.deepEqual(next.games.map(g => g.id), [2]);
  assert.deepEqual(next.links, [[2, 5]]);
  assert.equal(next.pagedTotal, 699);
  assert.deepEqual(next.stats, { total: 1, favorite: 0, playTimeSeconds: 0, byStatus: [['unplayed', 1]] });
  assert.equal(reducers.applyRemoveGame(state, 99), null);
});

test('applySetGameTags replaces only that game links, deduplicated and sorted', () => {
  const state = cacheState([game(1), game(2)], [tag(5, 'a')], [[1, 9], [2, 5]]);
  const next = reducers.applySetGameTags(state, 1, [7, 3, 7]);
  assert.deepEqual(next.links, [[1, 3], [1, 7], [2, 5]]);
  const cleared = reducers.applySetGameTags(next, 1, []);
  assert.deepEqual(cleared.links, [[2, 5]]);
  assert.equal(reducers.applySetGameTags(state, 404, [1]), null);
});

test('applyUpsertTag / applyRemoveTag keep tags sorted and drop orphan links', () => {
  const state = cacheState([game(1)], [tag(2, 'beta'), tag(1, 'Alpha')], [[1, 2], [1, 1]]);
  const added = reducers.applyUpsertTag(state, tag(3, 'alpha'));
  assert.deepEqual(added.tags.map(t => t.id), [1, 3, 2]);
  const renamed = reducers.applyUpsertTag(added, tag(2, 'Zebra', '#fff'));
  assert.deepEqual(renamed.tags.map(t => t.id), [1, 3, 2]);
  assert.equal(renamed.tags[2].color, '#fff');
  const removed = reducers.applyRemoveTag(renamed, 2);
  assert.deepEqual(removed.tags.map(t => t.id), [1, 3]);
  assert.deepEqual(removed.links, [[1, 1]]);
  assert.equal(reducers.applyRemoveTag(renamed, 404), null);
});

test('applyMergeTag migrates links, collapses duplicates and removes the source tag', () => {
  const state = cacheState(
    [game(1), game(2), game(3)],
    [tag(1, '纯爱'), tag(2, '甜作'), tag(3, '其他')],
    [[1, 1], [1, 2], [2, 1], [2, 3], [3, 2]],
  );
  const next = reducers.applyMergeTag(state, 2, 1);
  assert.deepEqual(next.tags.map(t => t.id), [1, 3]);
  // game 1 had both tags → collapses to one; game 2 keeps its other tag 3;
  // game 3's removed-tag link moves to the target.
  assert.deepEqual(next.links, [[1, 1], [2, 1], [2, 3], [3, 1]]);
  // self merge is a no-op; unknown ids fall back
  assert.equal(reducers.applyMergeTag(state, 1, 1), state);
  assert.equal(reducers.applyMergeTag(state, 2, 404), null);
  assert.equal(reducers.applyMergeTag(state, 404, 1), null);
});

test('patchStats merges a partial summary', () => {
  const stats = { total: 3, favorite: 1, playTimeSeconds: 30, byStatus: [['completed', 1]] };
  assert.deepEqual(reducers.patchStats(stats, { total: 4 }), { ...stats, total: 4 });
  assert.deepEqual(reducers.patchStats(stats, { byStatus: [['dropped', 2]] }).byStatus, [['dropped', 2]]);
  assert.equal(reducers.patchStats(null, { total: 1 }), null);
});

// ---------------------------------------------------------------------------
// db.ts <-> data-store wiring
// ---------------------------------------------------------------------------

/** In-memory fake backend. Counts every read so incremental writes are provable. */
function stubBackend(initialGames) {
  let games = initialGames.map(g => ({ ...g }));
  let tags = [tag(1, '纯爱'), tag(2, '甜作')];
  let links = [[1, 1], [1, 2], [2, 2]];
  const calls = { gamesList: 0, tagsList: 0, gamesTagsGet: 0, gamesStats: 0, page: 0, writes: [] };
  let nextId = Math.max(0, ...games.map(g => g.id)) + 1;
  globalThis.__tauriInvoke = async (command, args = {}) => {
    switch (command) {
      case 'games_list': calls.gamesList += 1; return games.map(g => ({ ...g }));
      case 'tags_list': calls.tagsList += 1; return tags.map(t => ({ ...t }));
      case 'games_tags_get': calls.gamesTagsGet += 1; return links.map(pair => [...pair]);
      case 'games_stats': calls.gamesStats += 1; return statsOf(games);
      case 'game_update': {
        calls.writes.push(command);
        const index = games.findIndex(g => g.id === args.id);
        const patch = args.patch;
        const updated = { ...games[index] };
        for (const key of ['title', 'status', 'favorite', 'playTimeSeconds', 'rating', 'notes']) {
          if (patch[key] !== undefined) updated[key] = patch[key];
        }
        games[index] = updated;
        return { ...updated };
      }
      case 'game_create': {
        calls.writes.push(command);
        const input = args.input;
        const created = game(nextId++, { title: input.title, installPath: input.installPath, ...input });
        games.push(created);
        for (const tagId of input.tags ?? []) links.push([created.id, tagId]);
        return { ...created };
      }
      case 'game_delete': {
        calls.writes.push(command);
        games = games.filter(g => g.id !== args.id);
        links = links.filter(([g]) => g !== args.id);
        return null;
      }
      case 'tag_create': {
        calls.writes.push(command);
        const created = tag(nextId++, args.name, args.color);
        tags.push(created);
        return { ...created };
      }
      case 'tag_update': {
        calls.writes.push(command);
        const index = tags.findIndex(t => t.id === args.id);
        tags[index] = { ...tags[index], name: args.name ?? tags[index].name, color: args.color };
        return { ...tags[index] };
      }
      case 'tag_delete': {
        calls.writes.push(command);
        tags = tags.filter(t => t.id !== args.id);
        links = links.filter(([, t]) => t !== args.id);
        return null;
      }
      case 'game_set_tags': {
        calls.writes.push(command);
        links = links.filter(([g]) => g !== args.gameId);
        const accepted = [...new Set(args.tagIds)].filter(id => tags.some(t => t.id === id)).sort((a, b) => a - b);
        for (const tagId of accepted) links.push([args.gameId, tagId]);
        return accepted;
      }
      case 'games_list_page': {
        calls.page += 1;
        const offset = args.cursor ? Number(args.cursor) : 0;
        const size = args.limit ?? 200;
        const rows = games.slice(offset, offset + size).map(g => ({ ...g }));
        const next = offset + size < games.length ? String(offset + size) : null;
        return { rows, nextCursor: next, total: games.length };
      }
      default:
        return null;
    }
  };
  return { calls, getGames: () => games, getTags: () => tags, getLinks: () => links };
}

const flush = async () => { for (let i = 0; i < 6; i += 1) await new Promise(setImmediate); };
const resetStore = () => store.useLibraryDataStore.setState({
  games: [], tags: [], links: [], stats: null, folders: [], loaded: false, foldersLoaded: false,
  loading: true, refreshing: false, revision: 0, error: null, paging: false, nextCursor: null,
  loadingMore: false, loadingAll: false, pagedTotal: null,
});
const snapshot = () => {
  const s = store.useLibraryDataStore.getState();
  return { games: s.games, tags: s.tags, links: s.links, stats: s.stats, revision: s.revision };
};

test('rapid favorite changes stay in order and update stats without a second stats read', async () => {
  resetStore();
  const row = game(1);
  const backend = stubBackend([row]);
  await store.refreshLibraryData();
  const reads = backend.calls.gamesStats;
  const first = store.toggleLibraryFavorite(row);
  assert.equal(snapshot().stats.favorite, 1);
  await Promise.all([first, store.toggleLibraryFavorite(row)]);
  assert.equal(snapshot().stats.favorite, 0);
  assert.equal(backend.getGames()[0].favorite, 0);
  assert.equal(backend.calls.gamesStats, reads);
});

test('failed favorite write preserves newer status and never restores a deleted row', async () => {
  resetStore();
  const row = game(1);
  stubBackend([row]);
  await store.refreshLibraryData();
  const invoke = globalThis.__tauriInvoke;
  try {
    globalThis.__tauriInvoke = async () => { throw new Error('write failed'); };
    const first = store.toggleLibraryFavorite(row);
    store.upsertCachedGame({ ...row, favorite: 1, status: 'playing' });
    await assert.rejects(first, /write failed/);
    assert.equal(snapshot().games[0].status, 'playing');
    assert.equal(snapshot().stats.favorite, 0);
    const second = store.toggleLibraryFavorite(row);
    store.useLibraryDataStore.getState().removeCachedGame(1);
    await assert.rejects(second, /write failed/);
    assert.equal(snapshot().games.length, 0);
  } finally {
    globalThis.__tauriInvoke = invoke;
  }
});

test('single-row writes patch the cache in place without re-reading the library', async () => {
  resetStore();
  const backend = stubBackend([game(1, { title: 'A' }), game(2, { title: 'B', status: 'playing' }), game(3, { title: 'C' })]);
  await store.refreshLibraryData();
  assert.deepEqual(snapshot().stats, statsOf(backend.getGames()));
  const readsBefore = { ...backend.calls };
  let otherSignals = 0;
  const unsubscribe = onLibraryDataChanged(() => { otherSignals += 1; });

  // gameUpdate: status + favourite + play time
  const updated = await db.gameUpdate(1, { status: 'completed', favorite: 1, playTimeSeconds: 240 });
  assert.equal(updated.status, 'completed');
  assert.equal(snapshot().games.find(g => g.id === 1).status, 'completed');
  assert.deepEqual(snapshot().stats, {
    total: 3, favorite: 1, playTimeSeconds: 240,
    byStatus: [['completed', 1], ['playing', 1], ['unplayed', 1]],
  });
  assert.equal(otherSignals, 1, 'other subscribers still receive the broadcast');
  assert.equal(backend.calls.gamesList, readsBefore.gamesList);
  assert.equal(backend.calls.gamesStats, readsBefore.gamesStats);
  assert.equal(backend.calls.tagsList, readsBefore.tagsList);
  assert.equal(backend.calls.gamesTagsGet, readsBefore.gamesTagsGet);
  assert.equal(snapshot().games.find(g => g.id === 1).playTimeSeconds, 240);

  // tagCreate / tagUpdate / tagDelete
  const created = await db.tagCreate('剧情');
  assert.equal(snapshot().tags.length, 3);
  assert.ok(snapshot().tags.some(t => t.id === created.id && t.name === '剧情'));
  const renamed = await db.tagUpdate(1, '纯爱向', '#ff0000');
  assert.deepEqual(snapshot().tags.find(t => t.id === 1), renamed);
  await db.tagDelete(2);
  assert.deepEqual(snapshot().tags.map(t => t.id).sort((a, b) => a - b), [1, created.id]);
  assert.ok(snapshot().links.every(([, tagId]) => tagId !== 2));

  // gameSetTags: accepted ids from the backend replace the game links
  const accepted = await db.gameSetTags(2, [created.id]);
  assert.deepEqual(accepted, [created.id]);
  assert.deepEqual(snapshot().links.filter(([g]) => g === 2), [[2, created.id]]);

  // gameCreate without tags
  const fresh = await db.gameCreate({ title: '新作', installPath: 'D:/games/new' });
  assert.ok(snapshot().games.some(g => g.id === fresh.id && g.title === '新作'));
  assert.equal(snapshot().stats.total, 4);

  // gameDelete
  await db.gameDelete(3);
  assert.ok(!snapshot().games.some(g => g.id === 3));
  assert.equal(snapshot().stats.total, 3);

  assert.equal(backend.calls.gamesList, readsBefore.gamesList);
  assert.equal(backend.calls.gamesStats, readsBefore.gamesStats);
  assert.equal(backend.calls.tagsList, readsBefore.tagsList);
  assert.equal(backend.calls.gamesTagsGet, readsBefore.gamesTagsGet);
  assert.equal(otherSignals, 7, 'every write broadcast once');
  unsubscribe();
});

test('refreshCachedStats reads only games_stats; patchCachedStats is local', async () => {
  resetStore();
  const backend = stubBackend([game(1)]);
  await store.refreshLibraryData();
  const before = { ...backend.calls };
  backend.getGames()[0].playTimeSeconds = 999;
  assert.equal(await store.useLibraryDataStore.getState().refreshCachedStats(), true);
  assert.equal(snapshot().stats.playTimeSeconds, 999);
  assert.equal(backend.calls.gamesStats, before.gamesStats + 1);
  assert.equal(backend.calls.gamesList, before.gamesList);
  assert.equal(store.useLibraryDataStore.getState().patchCachedStats({ favorite: 1 }), true);
  assert.equal(snapshot().stats.favorite, 1);
  assert.equal(snapshot().stats.total, 1, 'untouched fields stay');
  assert.equal(backend.calls.gamesStats, before.gamesStats + 1);
});

test('writes the cache cannot place locally fall back to a full refresh', async () => {
  resetStore();
  const backend = stubBackend([game(1, { title: 'A' })]);
  await store.refreshLibraryData();
  const before = backend.calls.gamesList;

  // tagged create creates links/tags: full refresh
  await db.gameCreate({ title: '带标签', installPath: 'D:/games/t', tags: [1] });
  await flush();
  assert.equal(backend.calls.gamesList, before + 1);
  assert.ok(snapshot().games.some(g => g.title === '带标签'));

  // tag edits through gameUpdate change links: full refresh
  const readsAfterCreate = backend.calls.gamesList;
  await db.gameUpdate(1, { title: 'A2', tagNames: ['新标签'] });
  await flush();
  assert.equal(backend.calls.gamesList, readsAfterCreate + 1);
  assert.equal(snapshot().games.find(g => g.id === 1).title, 'A2');

  // a title without tag edits is applied locally
  const readsNow = backend.calls.gamesList;
  await db.gameUpdate(1, { title: 'A3', tags: undefined });
  await flush();
  assert.equal(backend.calls.gamesList, readsNow);
  assert.equal(snapshot().games.find(g => g.id === 1).title, 'A3');
});

test('paging mode: loaded rows update in place, unknown new rows refresh', async () => {
  resetStore();
  const many = Array.from({ length: 5 }, (_, i) => game(i + 1, { title: `G${i + 1}` }));
  const backend = stubBackend(many);
  store.useLibraryDataStore.setState({
    paging: true, nextCursor: '2', pagedTotal: 5, loaded: true, loading: false,
    games: many.slice(0, 2), tags: backend.getTags(), links: backend.getLinks(), stats: statsOf(many),
  });
  const before = { ...backend.calls };
  const updated = await db.gameUpdate(1, { status: 'completed', favorite: 1 });
  assert.equal(updated.status, 'completed');
  assert.equal(backend.calls.gamesList, before.gamesList);
  assert.equal(snapshot().games[0].status, 'completed');
  assert.equal(snapshot().stats.byStatus.find(([k]) => k === 'completed')[1], 1);
  assert.equal(store.useLibraryDataStore.getState().pagedTotal, 5);
  assert.equal(store.useLibraryDataStore.getState().nextCursor, '2');

  // creating a row while pages are unloaded: cannot know its page → full refresh
  const pagesBefore = backend.calls.page;
  await db.gameCreate({ title: '新加入', installPath: 'D:/games/x' });
  await flush();
  assert.ok(backend.calls.page > pagesBefore, 'paging refresh re-reads through games_list_page');
  assert.ok(snapshot().games.some(g => g.title === '新加入'));
});

test('mergeCachedTag is exposed on the store and keeps links consistent', async () => {
  resetStore();
  const backend = stubBackend([game(1), game(2)]);
  await store.refreshLibraryData();
  const ok = store.useLibraryDataStore.getState().mergeCachedTag(2, 1);
  assert.equal(ok, true);
  const s = snapshot();
  assert.deepEqual(s.tags.map(t => t.id), [1]);
  assert.deepEqual(s.links, [[1, 1], [2, 1]]);
  assert.equal(store.useLibraryDataStore.getState().mergeCachedTag(404, 1), false);
});

test('a manual notification after an incremental write still refreshes', async () => {
  resetStore();
  const backend = stubBackend([game(1)]);
  await store.refreshLibraryData();
  await db.gameUpdate(1, { status: 'completed' });
  const reads = backend.calls.gamesList;
  notifyLibraryDataChanged();
  await flush();
  assert.equal(backend.calls.gamesList, reads + 1);
});
