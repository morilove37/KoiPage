import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createPreloadedRead } from '../src/lib/preloaded-read.ts';

test('a page can reuse a preloaded response and join an unfinished preload', async () => {
  let reads = 0;
  const cache = createPreloadedRead(async () => ++reads, 60_000);
  const preload = cache.read();
  assert.equal(cache.read(), preload);
  assert.equal(await preload, 1);
  assert.equal(cache.peek(), 1);
  assert.equal(await cache.read(), 1);
});

test('invalidating an in-flight preload prevents an older response replacing fresh values', async () => {
  let resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  let calls = 0;
  const cache = createPreloadedRead(() => ++calls === 1 ? old : Promise.resolve('new'), 60_000);
  const first = cache.read();
  cache.invalidate();
  assert.equal(await cache.read(), 'new');
  resolveOld('old');
  await first;
  assert.equal(cache.peek(), 'new');
});

test('a failed preload can be retried when the page opens', async () => {
  let calls = 0;
  const cache = createPreloadedRead(async () => {
    if (++calls === 1) throw new Error('read failed');
    return 'available';
  }, 60_000);
  await assert.rejects(cache.read(), /read failed/);
  assert.equal(await cache.read(), 'available');
});
