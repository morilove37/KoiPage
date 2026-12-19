import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import ts from 'typescript';
import * as decision from '../src/features/launch/launch-decision.ts';
import { createGameProcessController } from '../src/features/launch/process-state.ts';

const game = { id: 1, exePath: 'game.exe' };
const presets = { active: null, presets: [] };

// Run the actual hook and dialog handlers with controlled IPC timing and no desktop runtime.
function fixture(file, overrides = {}) {
  const slots = [], messages = [];
  let index = 0;
  const api = {
    ...decision,
    useState(initial) {
      const i = index++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef: value => ({ current: value }),
    useEffect(fn) { if (!slots[index++]) { slots[index - 1] = true; fn(); } },
    useCallback: fn => fn,
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
    useTranslate: () => key => key,
    useToast: () => text => messages.push(text),
    useGameProcess: () => ({ status: 'idle' }),
    formatPlayTime: () => '',
    errorMessage: error => error.message,
    useAppStore: { getState: () => ({ launching: {}, gameProcesses: {} }) },
    useInstallationStore: { getState: () => ({ archived: {} }) },
    loadInstallationState: async () => {},
    emptyPresetSet: () => presets,
    launchPresetsGet: async () => presets,
    launchProfileGet: async () => ({ locale: false, magpie: false, profile: { scalingMode: '' } }),
    launchPreflight: async () => ({ errors: 0 }),
    gameProcesses: createGameProcessController({
      readRunning: async () => false, onChange() {},
      launch: async () => assert.fail('unexpected launch'),
    }),
    ...overrides,
  };
  const source = readFileSync(new URL('../src/features/launch/' + file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName: file, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } });
  const mod = {};
  new Function('exports', 'require', outputText)(mod, () => api);
  return { messages, render() {
    index = 0;
    if (mod.useGameLauncher) return mod.useGameLauncher();
    const session = mod.default({ open: true, game });
    const dialog = session.type(session.props);
    return {
      play: dialog.props.footer.props.children.at(-1).props,
      report: dialog.props.children.props.children.find(child => child?.props?.onReport).props.onReport,
    };
  } };
}

test('direct launch starts immediately even with locale emulation off when preflight is clean', async () => {
  const launched = [];
  const { render, messages } = fixture('useGameLauncher.ts', {
    gameProcesses: createGameProcessController({
      readRunning: async () => false,
      onChange() {},
      launch: async id => {
        launched.push(id);
        return { pid: 1234, sessionId: 56 };
      },
    }),
  });
  await render().launch(game);
  assert.deepEqual(launched, [1]);
  assert.equal(render().dialogGame, null);
  assert.deepEqual(messages, ['useGameLauncher.launched']);
});

test('independent launches keep both dialogs and ignore repeated close events', async () => {
  const { render } = fixture('useGameLauncher.ts', {
    launchPreflight: async () => ({ errors: 1 }),
  });
  const launcher = render();
  await Promise.all([launcher.launch(game), launcher.launch({ ...game, id: 2 })]);
  const first = render();
  assert.equal(first.dialogGame.id, 1);
  first.closeDialog();
  first.closeDialog();
  assert.equal(render().dialogGame.id, 2);
  render().closeDialog();
  assert.equal(render().dialogGame, null);
});

test('preset read error survives even without a default path', async () => {
  const { render, messages } = fixture('useGameLauncher.ts', {
    launchPresetsGet: async () => { throw new Error('preset read failed'); },
  });
  await render().launch({ ...game, exePath: null });
  assert.deepEqual(messages, ['preset read failed']);
});

test('dialog requires both a loaded profile and a successful preflight', async () => {
  const { render } = fixture('LaunchDialog.tsx');
  assert.equal(render().play.disabled, true);
  render().report({ errors: 0 });
  assert.equal(render().play.disabled, true);
  await flush();
  assert.equal(render().play.disabled, false);
  render().report(null);
  assert.equal(render().play.disabled, true);
  render().report({ errors: 1 });
  assert.equal(render().play.disabled, true);
});

test('a failed preset read keeps the dialog blocked even after preflight succeeds', async () => {
  const { render } = fixture('LaunchDialog.tsx', {
    launchPresetsGet: async () => { throw new Error('unavailable'); },
  });
  render().report({ errors: 0 });
  await flush();
  assert.equal(render().play.disabled, true);
});

