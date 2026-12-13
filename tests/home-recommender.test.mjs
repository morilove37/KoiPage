import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const viteRequire = createRequire(require.resolve('vite/package.json'));
const { build } = viteRequire('esbuild');

const compiled = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
  packages: 'external',
  stdin: {
    contents: "export * from './src/features/home/recommender';",
    resolveDir: root,
    loader: 'ts',
  },
});

const loaded = { exports: {} };
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(loaded, loaded.exports, require);
const {
  RECOMMEND_SCOPES,
  filterRecommendPool,
  pickRandomCandidate,
  recommendGames,
} = loaded.exports;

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
    installPath: `C:/Games/g${id}`,
    exePath: `C:/Games/g${id}/game.exe`,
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

test('RECOMMEND_SCOPES exposes five expected filters', () => {
  assert.deepEqual(
    RECOMMEND_SCOPES.map((s) => s.id),
    ['default', 'unplayed', 'wishlist', 'on_hold', 'all'],
  );
});

test('default pool prioritizes unplayed/wishlist/on_hold/queued and excludes completed/dropped', () => {
  const games = [
    makeGame(1, { status: 'completed' }),
    makeGame(2, { status: 'dropped' }),
    makeGame(3, { status: 'unplayed' }),
    makeGame(4, { status: 'wishlist' }),
    makeGame(5, { status: 'playing' }), // only queued -> included
  ];
  const pool = filterRecommendPool(games, 'default', new Set([5]));
  assert.deepEqual(pool.map((g) => g.id), [3, 4, 5]);
});

test('queued games and matching taste tags/developers rank at the top with reasons', () => {
  const games = [
    makeGame(1, { status: 'completed', favorite: 1, rating: 9.2, developer: 'Yuzusoft' }),
    makeGame(2, { status: 'unplayed', developer: 'OtherSoft' }),
    makeGame(3, { status: 'wishlist', developer: 'Yuzusoft' }),
    makeGame(4, { status: 'unplayed', developer: 'ThirdSoft', rating: 8.5 }),
  ];
  const tags = [
    { id: 10, name: 'PureLove', color: null },
    { id: 11, name: 'School', color: null },
  ];
  const links = [
    [1, 10],
    [3, 10],
    [4, 11],
  ];
  const recs = recommendGames({
    games,
    tags,
    links,
    queuedIds: new Set([3]),
    scope: 'default',
    limit: 3,
    translateTag: (name) => (name === 'PureLove' ? '纯爱' : name),
    random: () => 0,
  });

  assert.equal(recs.length, 3);
  assert.equal(recs[0].game.id, 3);
  assert.ok(recs[0].reasons.includes('在你的待玩队列中'));
  assert.ok(recs[0].reasons.some((r) => r.includes('Yuzusoft')));
});

test('excludeIds rotates out previously shown items when enough candidates remain', () => {
  const games = [
    makeGame(1, { status: 'unplayed' }),
    makeGame(2, { status: 'unplayed' }),
    makeGame(3, { status: 'unplayed' }),
    makeGame(4, { status: 'unplayed' }),
  ];
  const recs = recommendGames({
    games,
    tags: [],
    links: [],
    queuedIds: new Set(),
    excludeIds: new Set([1, 2]),
    limit: 2,
    random: () => 0,
  });
  assert.deepEqual(recs.map((r) => r.game.id), [4, 3]);
});

test('empty library and empty scoped pool degrade safely', () => {
  assert.deepEqual(
    recommendGames({
      games: [],
      tags: [],
      links: [],
      queuedIds: new Set(),
    }),
    [],
  );
  assert.equal(pickRandomCandidate([], 'default', new Set()), null);

  const onlyCompleted = [makeGame(1, { status: 'completed' })];
  const picked = pickRandomCandidate(onlyCompleted, 'wishlist', new Set(), () => 0.5);
  assert.equal(picked?.id, 1);
});
