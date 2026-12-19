import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  MOTION_PAUSED_ATTR,
  installGlassMotionPause,
  setAmbientMotionPaused,
  shouldPauseAmbientMotion,
} from '../src/lib/glass-appearance.ts';

const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
const tailwind = readFileSync(new URL('../tailwind.config.js', import.meta.url), 'utf8');

function fakeEnv(initial) {
  const listeners = new Map();
  const attrs = new Map();
  const document = {
    hidden: initial.hidden,
    documentElement: {
      setAttribute: (name, value) => attrs.set(name, value),
      removeAttribute: (name) => attrs.delete(name),
    },
    addEventListener: (name, fn) => {
      (listeners.get(`doc:${name}`) ?? listeners.set(`doc:${name}`, []).get(`doc:${name}`)).push(fn);
    },
    removeEventListener: (name) => listeners.delete(`doc:${name}`),
  };
  const window = {
    addEventListener: (name, fn) => {
      (listeners.get(`win:${name}`) ?? listeners.set(`win:${name}`, []).get(`win:${name}`)).push(fn);
    },
    removeEventListener: (name) => listeners.delete(`win:${name}`),
  };
  const fire = (channel, name) => {
    for (const fn of listeners.get(`${channel}:${name}`) ?? []) fn();
  };
  return { document, window, attrs, listeners, fire };
}

test('ambient motion pauses only when the tab is hidden or the window is blurred', () => {
  assert.equal(shouldPauseAmbientMotion(true, true), true);
  assert.equal(shouldPauseAmbientMotion(false, false), true);
  assert.equal(shouldPauseAmbientMotion(false, true), false);
});

test('visibility and focus listeners toggle data-motion-paused on the root and clean up', () => {
  const env = fakeEnv({ hidden: false });
  let focused = true;
  const dispose = installGlassMotionPause({ ...env, hasFocus: () => focused });
  assert.equal(env.attrs.has(MOTION_PAUSED_ATTR), false);

  focused = false;
  env.fire('win', 'blur');
  assert.equal(env.attrs.get(MOTION_PAUSED_ATTR), 'true');

  focused = true;
  env.fire('win', 'focus');
  assert.equal(env.attrs.has(MOTION_PAUSED_ATTR), false);

  env.document.hidden = true;
  env.fire('doc', 'visibilitychange');
  assert.equal(env.attrs.get(MOTION_PAUSED_ATTR), 'true');

  env.document.hidden = false;
  focused = false;
  env.fire('doc', 'visibilitychange');
  assert.equal(env.attrs.get(MOTION_PAUSED_ATTR), 'true', 'still blurred after returning to the tab');

  env.fire('win', 'pagehide');
  assert.equal(env.attrs.get(MOTION_PAUSED_ATTR), 'true');

  dispose();
  assert.equal(env.attrs.has(MOTION_PAUSED_ATTR), false, 'cleanup resumes motion');
  assert.equal(env.listeners.size, 0, 'all listeners removed');
});

test('setAmbientMotionPaused is a no-op without a root', () => {
  assert.doesNotThrow(() => setAmbientMotionPaused(true, undefined));
  const attrs = new Map();
  const root = { setAttribute: (k, v) => attrs.set(k, v), removeAttribute: (k) => attrs.delete(k) };
  setAmbientMotionPaused(true, root);
  assert.equal(attrs.get(MOTION_PAUSED_ATTR), 'true');
  setAmbientMotionPaused(false, root);
  assert.equal(attrs.has(MOTION_PAUSED_ATTR), false);
});

test('F3: glass blobs no longer use large blur filters and hue drift is gone', () => {
  const blobs = css.slice(css.indexOf('.lg-blobs'), css.indexOf('/* ── 恋页背景'));
  assert.ok(blobs.length > 0);
  const blobBlock = blobs.slice(0, blobs.indexOf('.glass'));
  const blobBlockNoComments = blobBlock.replace(/\/\*[\s\S]*?\*\//g, '');
  assert.equal(/filter:\s*blur\s*\(/.test(blobBlockNoComments), false);
  assert.match(blobBlock, /transparent 8\d%/);
  assert.equal(/shadowBlur\s*=/.test(css), false);
  assert.equal(/hue-drift/.test(css) && /animate-hue-drift/.test(css), false);
  assert.equal(/hue-drift/.test(tailwind), false);
  assert.match(css, /html\[data-motion-paused="true"\][\s\S]*animation-play-state:\s*paused/);
});

test('F3: dense cards use the glass tile token instead of per-card backdrop blur', () => {
  assert.match(css, /--glass-tile-bg:/);
  assert.match(css, /\.glass-tile\s*\{[^}]*backdrop-filter:\s*none/);
  const cardRule = css.match(/:is\(\.glass,\s*\.glass\.dark\)\s*\.bg-card\s*\{[^}]*\}/);
  assert.ok(cardRule, 'whole-card glass override exists');
  assert.match(cardRule[0], /backdrop-filter:\s*none/, 'generic .bg-card must not blur in glass mode');
  assert.match(cardRule[0], /--glass-tile-bg/);
  assert.match(tailwind, /tile:\s*"hsl\(var\(--glass-tile-bg\)\)"/);
});

test('F3: tailwind backdrop blur tokens agree with the glass appearance defaults', async () => {
  const { DEFAULT_GLASS_APPEARANCE } = await import('../src/lib/glass-appearance.ts');
  assert.match(tailwind, new RegExp(`glass:\\s*"${DEFAULT_GLASS_APPEARANCE.blur}px"`));
  assert.match(tailwind, /"glass-strong":\s*"28px"/);
  assert.match(css, /--glass-blur-strong:\s*calc\(var\(--glass-blur\) \+ 6px\)/);
});

test('A4: portal menus/comboboxes use the strong glass popover style', () => {
  assert.match(css, /\.lg-popover\s*\{[^}]*--glass-strong/);
  assert.match(css, /\.lg-popover\s*\{[^}]*backdrop-filter:\s*blur\(var\(--glass-blur-strong\)\)/);
  assert.match(css, /html:not\(\.glass\)\s+\.lg-popover\s*\{[^}]*backdrop-filter:\s*none/);
  assert.equal((css.match(/\n\s*\.lg-popover\s*\{/g) || []).length, 1, 'single .lg-popover block');
  const header = readFileSync(new URL('../src/features/library/LibraryHeader.tsx', import.meta.url), 'utf8');
  assert.match(header, /createPortal\(/);
  assert.equal(/<details/.test(header), false);
  const suggestions = readFileSync(new URL('../src/features/search/SearchSuggestions.tsx', import.meta.url), 'utf8');
  assert.match(suggestions, /createPortal\(/);
  assert.match(suggestions, /onDismiss/);
  assert.equal(/className="absolute left-0 right-0 top-full/.test(suggestions), false);
});
