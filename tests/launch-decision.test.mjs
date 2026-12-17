import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideLaunchRoute, magpieNeedsRestart, resolveLaunchTarget } from '../src/features/launch/launch-decision.ts';
import { presetDisplayName, removePresetAt, samePresetSet } from '../src/features/launch/preset-draft.ts';
import { normalizeLaunchProfile, withLaunchSwitch, sameLaunchProfile } from '../src/features/launch/profile-model.ts';

const effective = (overrides = {}) => ({ locale: true, magpie: false, luna: false, profile: { scalingMode: '' }, ...overrides });
const ok = { errors: 0 };

test('a configured game with a clean preflight launches directly', () => {
  assert.deepEqual(decideLaunchRoute({ effective: effective(), preflight: ok, magpieRunning: false }), { kind: 'direct' });
});

test('locale emulation off keeps the launch dialog', () => {
  assert.deepEqual(decideLaunchRoute({ effective: effective({ locale: false }), preflight: ok, magpieRunning: false }), { kind: 'dialog', reason: 'locale-off' });
});

test('a running Magpie that must restart keeps the launch dialog even before the preflight', () => {
  const state = effective({ magpie: true, profile: { scalingMode: '2x' } });
  assert.equal(magpieNeedsRestart(state, true), true);
  assert.deepEqual(decideLaunchRoute({ effective: state, preflight: ok, magpieRunning: true }), { kind: 'dialog', reason: 'magpie-restart' });
  // Not running → no restart needed; running but no per-game scaling mode → no restart either.
  assert.equal(magpieNeedsRestart(state, false), false);
  assert.equal(magpieNeedsRestart(effective({ magpie: true, profile: { scalingMode: '   ' } }), true), false);
  assert.equal(magpieNeedsRestart(effective({ magpie: false, profile: { scalingMode: '2x' } }), true), false);
  assert.deepEqual(decideLaunchRoute({ effective: state, preflight: ok, magpieRunning: false }), { kind: 'direct' });
});

test('preflight errors or an unreadable preflight never direct-launch', () => {
  assert.deepEqual(decideLaunchRoute({ effective: effective(), preflight: { errors: 2 }, magpieRunning: false }), { kind: 'dialog', reason: 'preflight-errors' });
  assert.deepEqual(decideLaunchRoute({ effective: effective(), preflight: null, magpieRunning: false }), { kind: 'dialog', reason: 'preflight-unavailable' });
});

test('the active preset replaces the launch target only when it has an executable', () => {
  const game = { exePath: 'C:\\game\\a.exe', launchArgs: '--own', workdir: 'C:\\game' };
  const preset = (name, exePath, launchArgs = '', workdir = '') => ({ name, exePath, launchArgs, workdir });
  // No active preset → the game's own fields.
  assert.deepEqual(resolveLaunchTarget(game, { active: null, presets: [preset('p', 'C:\\p\\b.exe')] }), { presetIndex: null, presetName: null, exePath: game.exePath, launchArgs: game.launchArgs, workdir: game.workdir });
  // Active preset with empty exe → falls back to the game's own fields.
  assert.deepEqual(resolveLaunchTarget(game, { active: 0, presets: [preset('p', '')] }), { presetIndex: null, presetName: null, exePath: game.exePath, launchArgs: game.launchArgs, workdir: game.workdir });
  // Out-of-range active index → own fields.
  assert.equal(resolveLaunchTarget(game, { active: 3, presets: [] }).exePath, game.exePath);
  // Active preset wins; empty args/workdir mean "none", not the game's values.
  assert.deepEqual(resolveLaunchTarget(game, { active: 1, presets: [preset('p', 'C:\\p\\b.exe'), preset('patched', 'C:\\p\\patched.exe')] }), { presetIndex: 1, presetName: 'patched', exePath: 'C:\\p\\patched.exe', launchArgs: null, workdir: null });
  // Non-empty args/workdir come from the preset.
  assert.deepEqual(resolveLaunchTarget(game, { active: 0, presets: [preset('windowed', 'C:\\p\\b.exe', '-w', 'C:\\p')] }), { presetIndex: 0, presetName: 'windowed', exePath: 'C:\\p\\b.exe', launchArgs: '-w', workdir: 'C:\\p' });
});

test('dirty detection compares the preset draft with the saved baseline', () => {
  const a = { active: 0, presets: [{ name: 'A', exePath: 'C:\\a.exe', launchArgs: '', workdir: '' }] };
  const same = { active: 0, presets: [{ name: 'A', exePath: 'C:\\a.exe', launchArgs: '', workdir: '' }] };
  const renamed = { active: 0, presets: [{ name: 'B', exePath: 'C:\\a.exe', launchArgs: '', workdir: '' }] };
  const switched = { active: null, presets: a.presets };
  const added = { active: 0, presets: [...a.presets, { name: 'C', exePath: '', launchArgs: '', workdir: '' }] };
  assert.equal(samePresetSet(a, same), true);
  assert.equal(samePresetSet(a, renamed), false);
  assert.equal(samePresetSet(a, switched), false);
  assert.equal(samePresetSet(a, added), false);
});

test('removing a preset keeps the active selection pointing at the same row', () => {
  const presets = ['a', 'b', 'c'].map(name => ({ name, exePath: '', launchArgs: '', workdir: '' }));
  assert.deepEqual(removePresetAt({ active: 2, presets }, 0), { active: 1, presets: presets.slice(1) });
  assert.deepEqual(removePresetAt({ active: 1, presets }, 1), { active: null, presets: [presets[0], presets[2]] });
  assert.deepEqual(removePresetAt({ active: 0, presets }, 2), { active: 0, presets: presets.slice(0, 2) });
  assert.deepEqual(removePresetAt({ active: null, presets }, 1), { active: null, presets: [presets[0], presets[2]] });
});

test('preset labels fall back to the positional default through the passed translator', () => {
  const t = (key, params) => `${key}:${params.count}`;
  assert.equal(presetDisplayName({ name: '  ', exePath: '', launchArgs: '', workdir: '' }, 2, t), 'launchPreset.profile:3');
  assert.equal(presetDisplayName({ name: '  Windowed ', exePath: '', launchArgs: '', workdir: '' }, 0, t), 'Windowed');
});

test('flipping a switch in the launch dialog writes an explicit on/off and marks the draft dirty', () => {
  const base = normalizeLaunchProfile(null);
  const next = withLaunchSwitch(base, 'locale', false);
  assert.equal(next.locale, 'off');
  assert.equal(next.magpie, 'inherit');
  assert.equal(withLaunchSwitch(base, 'magpie', true).magpie, 'on');
  assert.equal(sameLaunchProfile(base, next), false);
  assert.equal(sameLaunchProfile(base, { ...base }), true);
  assert.equal(sameLaunchProfile(base, { ...base, scalingMode: '2x' }), false);
});
