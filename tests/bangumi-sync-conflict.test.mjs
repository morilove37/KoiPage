import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

// format.ts imports the app-wide date helper through the Vite `@/` alias and an
// extensionless sibling; teach Node's ESM resolver those two specifiers so the
// real production formatting code runs headless.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.endsWith('/format.ts')) {
      if (specifier === '@/lib/date-format') {
        return { url: pathToFileURL(fileURLToPath(new URL('../src/lib/date-format.ts', import.meta.url))).href, shortCircuit: true };
      }
      if (specifier === './model') return nextResolve('./model.ts', context);
    }
    return nextResolve(specifier, context);
  },
});

const {
  conflictFieldDiffs, conflictFieldLabel, conflictFieldText, conflictKey, parseSyncTime, prunePendingResolutions, resolveAllConflicts,
} = await import('../src/features/bangumi-sync/model.ts');
const { SYNC_POLL_INTERVAL_MS, shouldPollSync, startSyncPolling } = await import('../src/features/bangumi-sync/runtime.ts');
const { formatDateTime } = await import('../src/lib/date-format.ts');
const { formatSyncTime } = await import('../src/features/bangumi-sync/format.ts');

const flush = () => new Promise(resolve => setImmediate(resolve));
const value = (collectionType, rate, comment) => ({ collectionType, rate, comment });
const translate = (key, params) => params ? `${key}|${JSON.stringify(params)}` : key;

test('conflict rows compare status, rate and comment independently of backend tokens', () => {
  const conflict = {
    local: value(2, 8, '本地短评'),
    remote: value(3, 8, ''),
    base: null,
    fields: ['status', 'remote_changed'],
    reason: 'changed',
  };
  const rows = conflictFieldDiffs(conflict);
  assert.deepEqual(rows.map(row => row.field), ['status', 'rate', 'comment'], 'sentinel tokens never become rows of their own');
  assert.deepEqual(rows[0], { field: 'status', local: 2, remote: 3, differs: true, flagged: true });
  assert.deepEqual(rows[1], { field: 'rate', local: 8, remote: 8, differs: false, flagged: false });
  assert.deepEqual(rows[2], { field: 'comment', local: '本地短评', remote: '', differs: true, flagged: false });

  // A field can be listed by the backend yet agree by value, and vice versa: highlighting follows the actual values.
  const flaggedButEqual = conflictFieldDiffs({ local: value(null, 0, ''), remote: value(null, 0, ''), fields: ['collection'], reason: '' });
  assert.deepEqual(flaggedButEqual.map(row => [row.field, row.differs, row.flagged]), [['status', false, false], ['rate', false, false], ['comment', false, false]]);
  const listed = conflictFieldDiffs({ local: value(1, 0, ''), remote: value(1, 0, ''), fields: ['status'], reason: '' });
  assert.deepEqual(listed[0], { field: 'status', local: 1, remote: 1, differs: false, flagged: true });
  assert.equal(listed.some(row => row.differs), false);
});

test('conflict fields render human-readable labels and values without altering raw data', () => {
  assert.equal(conflictFieldLabel('status', translate), 'bangumiSync.conflict.field.status');
  assert.equal(conflictFieldLabel('rate', translate), 'bangumiSync.conflict.field.rate');
  assert.equal(conflictFieldLabel('comment', translate), 'bangumiSync.conflict.field.comment');
  assert.equal(conflictFieldLabel('collection', translate), 'bangumiSync.conflict.field.collection');
  assert.equal(conflictFieldLabel('remote_changed', translate), 'bangumiSync.conflict.field.remoteChanged');
  assert.equal(conflictFieldLabel('something_new', translate), 'something_new');

  assert.equal(conflictFieldText('status', null, translate), 'bangumiSync.status.uncollected');
  for (let status = 1; status <= 5; status++) assert.equal(conflictFieldText('status', status, translate), `bangumiSync.status.${['wishlist', 'completed', 'playing', 'onHold', 'dropped'][status - 1]}`);
  assert.equal(conflictFieldText('status', 9, translate), 'bangumiSync.status.unknown|{"value":"9"}');
  assert.equal(conflictFieldText('rate', 0, translate), 'bangumiSync.value.unrated');
  assert.equal(conflictFieldText('rate', 7, translate), '7');
  assert.equal(conflictFieldText('comment', '', translate), 'bangumiSync.value.emptyComment');
  assert.equal(conflictFieldText('comment', null, translate), 'bangumiSync.value.emptyComment');
  assert.equal(conflictFieldText('comment', '  保留空白  ', translate), '  保留空白  ');
});

test('pending markers belong to one exact conflict snapshot and are pruned when it changes or disappears', () => {
  const conflict = { local: value(2, 8, 'a'), remote: value(3, 8, 'a'), base: value(2, 8, 'a'), fields: ['status'], reason: '' };
  const key = conflictKey(conflict);
  assert.equal(conflictKey(JSON.parse(JSON.stringify(conflict))), key, 'structurally equal snapshots share one identity');
  assert.notEqual(conflictKey({ ...conflict, remote: value(4, 8, 'a') }), key);
  assert.notEqual(conflictKey({ ...conflict, local: value(2, 8, 'b') }), key);
  assert.notEqual(conflictKey({ ...conflict, base: null }), key);
  assert.notEqual(conflictKey({ ...conflict, fields: ['rate'] }), key);

  const items = [
    { gameId: 1, conflict },
    { gameId: 2, conflict: { ...conflict, remote: value(4, 8, 'a') } },
    { gameId: 3, conflict: null },
  ];
  const pending = { 1: { choice: 'local', key }, 2: { choice: 'remote', key }, 3: { choice: 'local', key: conflictKey(conflict) } };
  const pruned = prunePendingResolutions(pending, items);
  assert.deepEqual(pruned, { 1: { choice: 'local', key } });
  const untouched = { 1: { choice: 'local', key } };
  items[0].conflict = JSON.parse(JSON.stringify(conflict));
  assert.equal(prunePendingResolutions(untouched, items), untouched, 'no-op pruning returns the same reference');
  assert.deepEqual(prunePendingResolutions(untouched, [{ gameId: 1, conflict: null }]), {});
  assert.deepEqual(prunePendingResolutions({}, items), {});
});

test('batch resolution saves every conflict independently and keeps going after a failure', async () => {
  const calls = [];
  const boom = new Error('该作品当前没有待处理冲突');
  const result = await resolveAllConflicts([11, 12, 13], 'remote', async (gameId, choice) => {
    calls.push([gameId, choice]);
    if (gameId === 12) throw boom;
  });
  assert.deepEqual(calls, [[11, 'remote'], [12, 'remote'], [13, 'remote']], 'requests run one after another so the backend gate is never contended');
  assert.deepEqual(result, { resolved: [11, 13], failed: [{ gameId: 12, error: boom }] });

  let invoked = 0;
  const empty = await resolveAllConflicts([], 'local', async () => { invoked++; });
  assert.deepEqual(empty, { resolved: [], failed: [] });
  assert.equal(invoked, 0);
});

test('formatSyncTime delegates to formatDateTime and tolerates absent or malformed timestamps', () => {
  const iso = '2026-12-16T11:20:00Z';
  const expected = formatDateTime(new Date(iso), { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  assert.equal(formatSyncTime(iso), expected);
  assert.equal(formatSyncTime('2026-12-16T11:20:00+08:00'), formatDateTime(new Date('2026-12-16T11:20:00+08:00'), { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }));
  for (const bad of [null, undefined, '', 'not-a-date']) {
    assert.equal(formatSyncTime(bad), null);
    assert.equal(parseSyncTime(bad), null);
  }
  assert.ok(parseSyncTime(iso) instanceof Date);
});

test('background polling is enabled only for a connected account with auto sync on', () => {
  assert.equal(shouldPollSync({ connected: true, enabled: true }), true);
  for (const status of [null, undefined, {}, { connected: true }, { enabled: true }, { connected: true, enabled: false }, { connected: false, enabled: true }, { connected: null, enabled: true }]) {
    assert.equal(shouldPollSync(status), false);
  }
});

function fakeHost() {
  const timers = new Map();
  const listeners = new Map();
  let nextId = 0;
  return {
    timers, listeners,
    host: {
      setInterval(fn, delay) { timers.set(++nextId, { fn, delay }); return nextId; },
      clearInterval(key) { timers.delete(key); },
      addEventListener(name, fn) { listeners.set(name, fn); },
      removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
    },
  };
}

test('an inactive poller owns no timer or listener and setActive starts and stops it dynamically', async () => {
  const { timers, listeners, host } = fakeHost();
  let calls = 0;
  const poller = startSyncPolling(async () => { calls++; }, host);
  assert.equal(poller.isActive(), false);
  assert.equal(timers.size, 0, 'disconnected or auto-sync-off poller schedules nothing');
  assert.equal(listeners.size, 0, 'an inactive poller does not listen for visibility changes');
  assert.equal(calls, 0);
  await flush();

  poller.setActive(true);
  assert.equal(poller.isActive(), true);
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].delay, SYNC_POLL_INTERVAL_MS);
  assert.ok(listeners.has('visibilitychange'));
  await flush();
  assert.equal(calls, 1, 'becoming active catches up once immediately');

  poller.setActive(true);
  assert.equal(timers.size, 1, 'repeated activation is idempotent');
  const firstTick = [...timers.values()][0].fn;
  [...timers.values()][0].fn();
  await flush();
  assert.equal(calls, 2, 'the 10-second tick runs the sync');

  poller.setActive(false);
  assert.equal(poller.isActive(), false);
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
  firstTick();
  await flush();
  assert.equal(calls, 2, 'a stale tick captured before deactivation does not run the sync');

  poller.setActive(true);
  assert.equal(timers.size, 1);
  assert.equal(listeners.size, 1);
  await flush();
  assert.equal(calls, 3, 'reactivation resumes polling with a fresh immediate tick');
  poller();
});

test('polling pauses while the window is hidden and catches up once it becomes visible', async () => {
  const { timers, listeners, host } = fakeHost();
  let hidden = true;
  let calls = 0;
  const poller = startSyncPolling(async () => { calls++; }, host, { hidden: () => hidden });
  assert.equal(timers.size, 0);
  poller.setActive(true);
  await flush();
  assert.equal(poller.isActive(), true);
  assert.equal(timers.size, 0, 'hidden window schedules no timer');
  assert.equal(calls, 0, 'hidden window does not catch up in the background');
  assert.ok(listeners.has('visibilitychange'));

  hidden = false;
  listeners.get('visibilitychange')();
  await flush();
  assert.equal(calls, 1);
  assert.equal(timers.size, 1);

  hidden = true;
  listeners.get('visibilitychange')();
  assert.equal(timers.size, 0, 'hiding clears the timer');
  await flush();
  assert.equal(calls, 1, 'hiding does not trigger work');

  hidden = false;
  listeners.get('visibilitychange')();
  await flush();
  assert.equal(calls, 2, 'showing again catches up exactly once');
  assert.equal(timers.size, 1);

  poller.setActive(false);
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0, 'deactivation also releases the visibility listener');

  poller();
  poller();
  poller.setActive(true);
  assert.equal(poller.isActive(), false, 'a disposed poller stays dead');
  assert.equal(timers.size, 0);
  assert.equal(listeners.size, 0);
});
