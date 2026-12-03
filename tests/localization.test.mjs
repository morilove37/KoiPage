import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import React from 'react';

const require = createRequire(new URL('../package.json', import.meta.url));
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
const compiled = await build({
  absWorkingDir: fileURLToPath(new URL('../', import.meta.url)),
  bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  entryPoints: ['src/lib/localization.ts'],
  plugins: [{
    name: 'offline-localization-fixtures',
    setup(builder) {
      builder.onResolve({ filter: /^@\/lib\/db$/ }, () => ({ path: 'settings', namespace: 'fixtures' }));
      builder.onResolve({ filter: /^\.\/(?:vndb-)?tag-translations\.json$/ }, ({ path }) => ({ path, namespace: 'fixtures' }));
      builder.onLoad({ filter: /.*/, namespace: 'fixtures' }, ({ path }) => ({
        contents: path === 'settings'
          ? 'export const { settingsGet, settingsSet } = fixtures;'
          : `export default fixtures.readDictionary(${JSON.stringify(path)});`,
      }));
    },
  }],
});

const evaluate = new Function('require', 'module', 'exports', 'fixtures', compiled.outputFiles[0].text);
function createLocalization({ settingsGet = async () => '1', dictionaryError } = {}) {
  const dictionaryReads = [];
  const module = { exports: {} };
  const fixtures = {
    settingsGet,
    settingsSet: async () => {},
    readDictionary(path) {
      dictionaryReads.push(path);
      if (dictionaryError) throw dictionaryError;
      return path === './tag-translations.json'
        ? { "traveler's journal": '旅行手记' }
        : { "traveler's journal": '旅行日志', 'island-life': '海岛生活' };
    },
  };
  evaluate(require, module, module.exports, fixtures);
  return { ...module.exports, dictionaryReads };
}

// Drive the real hook through React's dispatcher, including the subscriptions
// installed by Zustand. Commit effects only after a render has succeeded.
function mount(useLocalizedTags, needsDictionary) {
  const slots = [];
  let cursor = 0;
  let pending = [];
  let result;
  let dirty = false;
  let updates = 0;
  const dispatcher = {
    useCallback(callback, deps) {
      const index = cursor++;
      if (slots[index]?.deps.every((value, i) => Object.is(value, deps[i]))) return slots[index].callback;
      slots[index] = { callback, deps };
      return callback;
    },
    useEffect(effect, deps) {
      const index = cursor++;
      if (slots[index]?.deps.every((value, i) => Object.is(value, deps[i]))) return;
      slots[index] = { deps };
      pending.push(effect);
    },
    useSyncExternalStore(subscribe, snapshot) {
      const index = cursor++;
      const value = snapshot();
      slots[index]?.unsubscribe();
      const unsubscribe = subscribe(() => {
        if (!Object.is(snapshot(), value)) {
          dirty = true;
          updates++;
        }
      });
      slots[index] = { unsubscribe };
      return value;
    },
    useDebugValue() {},
  };
  function render() {
    cursor = 0;
    dirty = false;
    pending = [];
    const dispatcherRef = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher;
    const previous = dispatcherRef.current;
    dispatcherRef.current = dispatcher;
    try {
      result = useLocalizedTags(needsDictionary);
    } finally {
      dispatcherRef.current = previous;
    }
    for (const effect of pending) effect();
  }
  render();
  return {
    get result() { return result; },
    get updates() { return updates; },
    setNeedsDictionary(value) { needsDictionary = value; render(); },
    flush() { if (dirty) render(); },
  };
}

const settle = () => new Promise(setImmediate);

test('preference reads and a mounted consumer without tags leave the offline dictionaries unloaded', async () => {
  const localization = createLocalization();
  const consumer = mount(localization.useLocalizedTags, false);
  await localization.loadLocalizationPreference();
  consumer.flush();
  await settle();

  assert.equal(consumer.result.enabled, true);
  assert.equal(consumer.result.t('island-life'), 'island-life');
  assert.deepEqual(localization.dictionaryReads, []);

  consumer.setNeedsDictionary(true);
  await settle();
  consumer.flush();
  assert.equal(consumer.result.t('island-life'), '海岛生活');
});

test('eligible consumers share one load and update names memoized with the translation callback', async () => {
  const localization = createLocalization({ settingsGet: async () => null });
  const first = mount(localization.useLocalizedTags, true);
  await localization.loadLocalizationPreference();
  first.flush();
  await settle();
  assert.deepEqual(localization.dictionaryReads, []);

  await localization.setLocalizationEnabled(true);
  first.flush();
  const second = mount(localization.useLocalizedTags, true);
  const fallback = first.result.t;
  assert.equal(fallback('island-life'), 'island-life');

  await settle();
  first.flush();
  second.flush();
  assert.equal(second.updates, 1, 'concurrent consumers publish the dictionary once');
  assert.notEqual(first.result.t, fallback);
  assert.equal(first.result.t('  ＴＲＡＶＥＬＥＲ’Ｓ　ＪＯＵＲＮＡＬ  '), '旅行手记');
  assert.equal(second.result.t('ISLAND—LIFE'), '海岛生活');
  assert.equal(second.result.t(' Unknown '), ' Unknown ');
  assert.equal(second.result.t('constructor'), 'constructor');

  await localization.setLocalizationEnabled(false);
  first.flush();
  assert.equal(first.result.t('island-life'), 'island-life');
  await localization.setLocalizationEnabled(true);
  first.flush();
  await settle();
  assert.equal(first.result.t('island-life'), '海岛生活');
  assert.deepEqual(localization.dictionaryReads.toSorted(), ['./tag-translations.json', './vndb-tag-translations.json']);
});

test('a saved disable survives both a stale settings read and a pending dictionary load', async () => {
  const preference = Promise.withResolvers();
  const localization = createLocalization({ settingsGet: () => preference.promise });
  const consumer = mount(localization.useLocalizedTags, true);
  const initialRead = localization.loadLocalizationPreference();
  await localization.setLocalizationEnabled(true);
  consumer.flush();
  await localization.setLocalizationEnabled(false);
  preference.resolve('1');
  await initialRead;
  await settle();
  consumer.flush();

  assert.equal(consumer.result.enabled, false);
  assert.equal(consumer.result.t('island-life'), 'island-life');
});

test('an unavailable dictionary leaves the enabled preference and original names usable', async context => {
  context.mock.method(console, 'warn', () => {});
  const localization = createLocalization({ dictionaryError: new Error('offline chunk unavailable') });
  const consumer = mount(localization.useLocalizedTags, true);
  await localization.loadLocalizationPreference();
  consumer.flush();
  await settle();
  consumer.flush();

  assert.equal(consumer.result.enabled, true);
  assert.equal(consumer.result.t('island-life'), 'island-life');
});
