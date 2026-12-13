import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';

import { runStartup, warmPages } from '../src/lib/startup.ts';
import {
  computePageTurnGeometry,
  computeTheaterFrame,
  THEATER_TIMING,
} from '../src/lib/page-turn-geometry.ts';

function parseTimeMs(token) {
  if (!token) return 0;
  if (token.endsWith('ms')) return Number.parseFloat(token);
  if (token.endsWith('s')) return Number.parseFloat(token) * 1000;
  return Number.NaN;
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

test('startup waits for initial data and the first rendered page before revealing', async () => {
  const data = deferred();
  const page = deferred();
  const mounted = deferred();
  const calls = [];
  const startup = runStartup({
    prepare: () => data.promise,
    mount: () => { calls.push('mount'); mounted.resolve(); return page.promise; },
    reveal: () => calls.push('reveal'),
    maximumMs: 2000,
  });
  assert.deepEqual(calls, []);
  data.resolve();
  await mounted.promise;
  assert.deepEqual(calls, ['mount']);
  page.resolve();
  await startup;
  assert.deepEqual(calls, ['mount', 'reveal']);
});

test('a ready home does not cut the brand animation short', async () => {
  const opening = deferred();
  const firstPage = deferred();
  const calls = [];
  const startup = runStartup({
    prepare: async () => {},
    mount: async () => { calls.push('mount'); firstPage.resolve(); },
    reveal: () => calls.push('reveal'),
    opening: opening.promise,
    maximumMs: 2000,
  });
  await firstPage.promise;
  await new Promise(setImmediate);
  assert.deepEqual(calls, ['mount']);
  opening.resolve();
  await startup;
  assert.deepEqual(calls, ['mount', 'reveal']);
});

test('a stalled database or page cannot keep the splash on screen', async () => {
  const stalled = deferred();
  const calls = [];
  await runStartup({
    prepare: () => stalled.promise,
    mount: () => { calls.push('mount'); return stalled.promise; },
    reveal: () => calls.push('reveal'),
    maximumMs: 15,
  });
  assert.deepEqual(calls, ['mount', 'reveal']);
});

test('background pages take turns and a failed preload leaves later pages available', async () => {
  const calls = [];
  await warmPages([
    async () => { calls.push('library'); throw new Error('unavailable chunk'); },
    async () => { calls.push('settings'); },
  ], async () => { calls.push('idle'); });
  assert.deepEqual(calls, ['idle', 'library', 'idle', 'settings']);
});

test('startup stylesheet ships all referenced keyframes, uses only finite animations, and stays within timing budget', async () => {
  const from = fileURLToPath(new URL('../public/startup.css', import.meta.url));
  const css = await readFile(from, 'utf8');
  const root = postcss.parse(css, { from });

  const frames = new Set();
  root.walkAtRules('keyframes', rule => frames.add(rule.params));

  const missingFrames = new Set();
  const infiniteAnimations = [];
  const forbiddenAll = [];
  let hasReducedMotion = false;
  let maxBeatMs = 0;

  root.walkAtRules('media', rule => {
    if (/prefers-reduced-motion:\s*reduce/.test(rule.params)) {
      hasReducedMotion = true;
    }
  });

  root.walkDecls('--beat', decl => {
    const ms = parseTimeMs(decl.value.trim());
    if (Number.isFinite(ms)) maxBeatMs = Math.max(maxBeatMs, ms);
  });

  let maxCompletionMs = 0;
  root.walkDecls(decl => {
    if (decl.prop === 'transition' && /\ball\b/.test(decl.value)) {
      forbiddenAll.push(`${decl.parent?.selector ?? 'rule'}: transition: ${decl.value}`);
    }
    if (decl.prop === 'will-change' && /\ball\b/.test(decl.value)) {
      forbiddenAll.push(`${decl.parent?.selector ?? 'rule'}: will-change: ${decl.value}`);
    }
    if (decl.prop === 'animation-iteration-count' && /\binfinite\b/.test(decl.value)) {
      infiniteAnimations.push(`${decl.parent?.selector ?? 'rule'}: ${decl.value}`);
    }
    if (decl.prop === 'animation') {
      const value = decl.value.trim();
      if (value === 'none') return;
      if (/\binfinite\b/.test(value)) {
        infiniteAnimations.push(`${decl.parent?.selector ?? 'rule'}: ${value}`);
      }
      const tokens = value.split(/\s+/);
      const name = tokens[0];
      if (!frames.has(name)) missingFrames.add(name);

      const times = [];
      for (const token of tokens) {
        if (/^\d+(?:\.\d+)?m?s$/.test(token)) {
          times.push(parseTimeMs(token));
        } else if (/^var\(--beat\)$/.test(token)) {
          times.push(maxBeatMs);
        }
      }
      const durationMs = times[0] ?? 0;
      const delayMs = times[1] ?? 0;
      maxCompletionMs = Math.max(maxCompletionMs, durationMs + delayMs);
    }
  });

  assert.equal(hasReducedMotion, true, 'public/startup.css must define @media (prefers-reduced-motion: reduce)');
  assert.deepEqual([...missingFrames], []);
  assert.deepEqual(infiniteAnimations, []);
  assert.deepEqual(forbiddenAll, []);
  assert.ok(maxCompletionMs > 0 && maxCompletionMs <= 2000, `expected max animation completion <= 2000ms, got ${maxCompletionMs}ms`);
});

test('index.html preserves startup splash container, canvas theater, and brand emblem', async () => {
  const htmlPath = fileURLToPath(new URL('../index.html', import.meta.url));
  const html = await readFile(htmlPath, 'utf8');
  assert.match(html, /id="startup-splash"/);
  assert.match(html, /id="startup-canvas"/);
  assert.match(html, /class="startup-announcement"[^>]*role="status"/);
  assert.match(html, /href="\/startup\.css"/);
  assert.match(html, /src="\/brand\/koipage-192\.png"/);

  const cssPath = fileURLToPath(new URL('../public/startup.css', import.meta.url));
  const css = await readFile(cssPath, 'utf8');
  assert.match(css, /#startup-splash\[data-theater-ready\][^}]*background:\s*transparent/);
});

test('page-turn geometry computes valid unturned front and reflected back polygons', () => {
  const start = computePageTurnGeometry(1280, 820, 0);
  assert.equal(start.active, false);
  assert.equal(start.frontPoly.length, 4);
  assert.equal(start.backPoly.length, 0);

  const mid = computePageTurnGeometry(1280, 820, 0.5);
  assert.equal(mid.active, true);
  assert.ok(mid.frontPoly.length >= 3);
  assert.ok(mid.backPoly.length >= 3);
  for (const pt of mid.backPoly) {
    const signed = pt.x * mid.nx + pt.y * mid.ny - mid.d;
    assert.ok(signed <= 1e-4, `reflected vertex must lie on front half-plane, got ${signed}`);
  }

  const end = computePageTurnGeometry(1280, 820, 1);
  assert.equal(end.active, false);
  assert.equal(end.frontPoly.length, 0);
  assert.equal(end.backPoly.length, 0);
});

test('theater timeline gates Act 3 on appReady and supports rapid skip turn', () => {
  const waitingState = {
    startTimeMs: 0,
    appReady: false,
    appReadyAtMs: null,
    skipRequested: false,
    skipRequestedAtMs: null,
    act3StartMs: null,
    act3DurationMs: THEATER_TIMING.ACT3_DURATION_MS,
  };
  const heldFrame = computeTheaterFrame(waitingState, 2600);
  assert.equal(heldFrame.act1Progress, 1);
  assert.equal(heldFrame.act3Progress, 0);
  assert.equal(heldFrame.done, false);

  const readyState = { ...waitingState, appReady: true, appReadyAtMs: 300 };
  const midAct3 = computeTheaterFrame(readyState, THEATER_TIMING.ACT3_EARLIEST_START_MS + 370);
  assert.ok(midAct3.act3Progress > 0.45 && midAct3.act3Progress < 0.55);
  assert.equal(midAct3.done, false);

  const finishedFrame = computeTheaterFrame(
    readyState,
    THEATER_TIMING.ACT3_EARLIEST_START_MS + THEATER_TIMING.ACT3_DURATION_MS + 10,
  );
  assert.equal(finishedFrame.done, true);

  const skippedState = {
    ...readyState,
    skipRequested: true,
    skipRequestedAtMs: 420,
  };
  const skipDone = computeTheaterFrame(
    skippedState,
    420 + THEATER_TIMING.SKIP_TURN_DURATION_MS + 5,
  );
  assert.equal(skipDone.act1Progress, 1);
  assert.equal(skipDone.done, true);
});
