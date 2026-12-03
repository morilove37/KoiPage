import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/**
 * The tag search rules are plain functions, but they live in a `.ts` module the
 * page imports through the `@/` alias, so they are bundled exactly the way
 * `multi-select.test.mjs` bundles a component.
 */
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../package.json', import.meta.url));
const viteRequire = createRequire(require.resolve('vite/package.json'));
const { build } = viteRequire('esbuild');

const compiled = await build({
  absWorkingDir: root, bundle: true, write: false, platform: 'node', format: 'cjs',
  packages: 'external',
  stdin: {
    contents: "export * from './src/features/tags/tag-search';",
    resolveDir: root, loader: 'ts',
  },
});
const module = { exports: {} };
new Function('module', 'exports', 'require', compiled.outputFiles[0].text)(module, module.exports, require);
const {
  TAG_SEARCH_MODES,
  normalizeTagQuery,
  tagQueryKeywords,
  tagMatchesKeywords,
  filterTagsByQuery,
  tagSearchSummary,
  TAG_SEARCH_MODE_KEY,
  normalizeTagSearchMode,
  readTagSearchMode,
  writeTagSearchMode,
} = module.exports;

// Stored names versus displayed ones: translation only changes the label.
const TRANSLATIONS = { '純愛': '纯爱', '漢化': '汉化', 'NTR': 'NTR', '抜きゲー': '拔作' };
const label = (name) => TRANSLATIONS[name] ?? name;
const tags = [
  { id: 1, name: '純愛' },
  { id: 2, name: 'NTR' },
  { id: 3, name: '漢化' },
  { id: 4, name: '抜きゲー' },
  { id: 5, name: 'ADV' },
];
// Default mode, i.e. the one the page uses until the toggle is flipped.
const ids = (query, source = tags, mode = 'all') =>
  filterTagsByQuery(source, query, label, mode).map((tag) => tag.id);

test('queries are compared width-, case- and whitespace-insensitively', () => {
  // NFKC folds full-width letters, not traditional characters: 純愛 stays 純愛.
  assert.equal(normalizeTagQuery('  ＮＴＲ\u3000  純愛 '), 'ntr 純愛');
  assert.equal(normalizeTagQuery(''), '');
  assert.deepEqual(tagQueryKeywords('   '), []);
  assert.deepEqual(tagQueryKeywords(' 纯爱   ADV '), ['纯爱', 'adv']);
});

test('a blank query keeps every tag in its original order', () => {
  assert.deepEqual(ids(''), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids('   '), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids('', tags, 'any'), [1, 2, 3, 4, 5], 'an empty keyword list always matches');
});

test('either the displayed or the stored name can match', () => {
  // 纯爱 exists only as the translated label; 純愛 only as the stored name.
  assert.deepEqual(ids('纯爱'), [1]);
  assert.deepEqual(ids('純愛'), [1]);
  assert.deepEqual(ids('汉'), [3]);
  assert.deepEqual(ids('漢'), [3]);
});

test('matching is partial, order-preserving and case-insensitive', () => {
  assert.deepEqual(ids('ntr'), [2]);
  assert.deepEqual(ids('AD'), [5], 'a stored name prefix matches too');
  assert.deepEqual(ids('不存在'), []);
});

test('several keywords must all match by default', () => {
  // The box narrows the list: 「文字冒险 恋爱」 keeps only tags satisfying both.
  assert.deepEqual(ids('纯爱 純愛'), [1], 'the same tag satisfies both spellings');
  assert.deepEqual(ids('纯爱 ntr'), [], 'keywords hitting different tags do not combine');
  assert.deepEqual(ids('汉化 adv'), []);
  assert.equal(tagMatchesKeywords('纯爱', '純愛', ['纯爱', 'ntr']), false);
  assert.equal(tagMatchesKeywords('纯爱', '純愛', ['纯爱', '純愛']), true);
});

test('the union mode widens instead of narrowing', () => {
  assert.deepEqual(ids('纯爱 ntr', tags, 'any'), [1, 2], 'keywords may hit different tags');
  assert.deepEqual(ids('汉化 adv', tags, 'any'), [3, 5]);
  assert.deepEqual(ids('汉化 adv 不存在', tags, 'any'), [3, 5], 'a keyword without hits keeps the rest');
  assert.equal(tagMatchesKeywords('纯爱', '純愛', ['纯爱', 'ntr'], 'any'), true);
});

test('keywords are normalized like the tags are', () => {
  assert.deepEqual(ids('　ＮＴＲ　'), [2]);
  assert.deepEqual(ids('汉化   ＡＤＶ'), [], 'a full-width space separates keywords too');
  assert.deepEqual(ids('汉化   ＡＤＶ', tags, 'any'), [3, 5]);
});

test('the mode only knows two values and otherwise means "all"', () => {
  assert.deepEqual([...TAG_SEARCH_MODES], ['any', 'all']);
  assert.equal(normalizeTagSearchMode('any'), 'any');
  assert.equal(normalizeTagSearchMode('all'), 'all');
  assert.equal(normalizeTagSearchMode('ANY'), 'all', 'unknown values fall back to the default');
  assert.equal(normalizeTagSearchMode(' any'), 'all', 'untrimmed values are not accepted');
  assert.equal(normalizeTagSearchMode(undefined), 'all');
  assert.equal(normalizeTagSearchMode(42), 'all');
});

test('the mode survives a reload but never throws without storage', () => {
  assert.equal(TAG_SEARCH_MODE_KEY, 'galgame.tags.search.mode.v1');
  // No localStorage in Node: both directions have to fall back quietly.
  assert.equal(readTagSearchMode(), 'all');
  assert.doesNotThrow(() => writeTagSearchMode('any'));

  const store = new Map();
  const previous = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)); },
  };
  try {
    assert.equal(readTagSearchMode(), 'all', 'an empty store means the default');
    writeTagSearchMode('any');
    assert.equal(readTagSearchMode(), 'any');
    assert.equal(store.get(TAG_SEARCH_MODE_KEY), 'any');
    writeTagSearchMode('nonsense');
    assert.equal(readTagSearchMode(), 'all', 'a corrupt value normalizes instead of throwing');
    store.set(TAG_SEARCH_MODE_KEY, 'any');
    globalThis.localStorage = {
      getItem: () => { throw new Error('access denied'); },
      setItem: () => { throw new Error('access denied'); },
    };
    assert.equal(readTagSearchMode(), 'all');
    assert.doesNotThrow(() => writeTagSearchMode('any'));
  } finally {
    if (previous === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previous;
  }
});

test('the header counts the total and the matches', () => {
  assert.equal(tagSearchSummary(5, 5, ''), '共 5 个标签');
  assert.equal(tagSearchSummary(5, 2, 'a'), '共 5 个标签 · 匹配 2 个');
  assert.equal(tagSearchSummary(5, 0, '文字冒险 恋爱'), '共 5 个标签 · 匹配 0 个');
  assert.equal(tagSearchSummary(0, 0, ''), '共 0 个标签');
});

test('filtering never hands back the source array itself', () => {
  const source = [{ id: 1, name: 'A' }];
  assert.notEqual(filterTagsByQuery(source, '', label), source);
});