import assert from 'node:assert/strict';
import { test } from 'node:test';

import { runStartup, warmPages } from '../src/lib/startup.ts';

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
