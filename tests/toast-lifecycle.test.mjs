import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TOAST_DURATION_MS, ERROR_TOAST_DURATION_MS, TOAST_LEAVE_DURATION_MS,
  createToastScheduler, normalizeToastTone, resolveToastDuration,
} from '../src/components/ui/toast-lifecycle.ts';

function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    now: () => now,
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: id => { timers.delete(id); },
    advance(ms) {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, t]) => t.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].fn();
      }
      now = target;
    },
  };
}

test('options defaults: info/success 3.6s, error 6s, explicit duration wins only when valid', () => {
  assert.equal(resolveToastDuration(), DEFAULT_TOAST_DURATION_MS);
  assert.equal(resolveToastDuration({ tone: 'info' }), 3600);
  assert.equal(resolveToastDuration({ tone: 'success' }), 3600);
  assert.equal(resolveToastDuration({ tone: 'error' }), ERROR_TOAST_DURATION_MS);
  assert.equal(resolveToastDuration({ durationMs: 1234 }), 1234);
  assert.equal(resolveToastDuration({ durationMs: 500, tone: 'error' }), 500);
  for (const bad of [0, -5, NaN, Infinity, 'abc']) assert.equal(resolveToastDuration({ durationMs: bad }), 3600);
  assert.equal(resolveToastDuration({ tone: 'error', durationMs: -1 }), 6000);
  assert.equal(normalizeToastTone('success'), 'success');
  assert.equal(normalizeToastTone('error'), 'error');
  assert.equal(normalizeToastTone('weird'), 'info');
  assert.equal(normalizeToastTone(undefined), 'info');
});

test('scheduler expires each toast independently and honours explicit durations', () => {
  const clock = fakeClock();
  const expired = [];
  const scheduler = createToastScheduler({ timers: clock, now: clock.now, onExpire: id => expired.push(id) });
  scheduler.schedule(1, 3600);
  scheduler.schedule(2, 6000);
  clock.advance(3599);
  assert.deepEqual(expired, []);
  clock.advance(1);
  assert.deepEqual(expired, [1]);
  assert.equal(scheduler.hasTimer(1), false);
  assert.equal(scheduler.hasTimer(2), true);
  clock.advance(2400);
  assert.deepEqual(expired, [1, 2]);
  assert.equal(clock.timers.size, 0);
});

test('hover/focus pause banks the remaining time and resume continues from there', () => {
  const clock = fakeClock();
  const expired = [];
  const scheduler = createToastScheduler({ timers: clock, now: clock.now, onExpire: id => expired.push(id) });
  scheduler.schedule(7, 1000);
  clock.advance(400);
  scheduler.pause(7);
  assert.equal(scheduler.isPaused(7), true);
  assert.equal(clock.timers.size, 0, 'no live timer while paused');
  clock.advance(5000);
  assert.deepEqual(expired, [], 'paused toast must not expire');
  assert.equal(scheduler.remaining(7), 600);
  // Repeated pause (e.g. pointer enter + focus) is idempotent.
  scheduler.pause(7);
  assert.equal(scheduler.remaining(7), 600);
  scheduler.resume(7);
  scheduler.resume(7);
  assert.equal(scheduler.isPaused(7), false);
  clock.advance(599);
  assert.deepEqual(expired, []);
  clock.advance(1);
  assert.deepEqual(expired, [7]);
  assert.equal(TOAST_LEAVE_DURATION_MS, 220);
});

test('manual clear/dismiss cancels the timer and is safe for unknown or repeated ids', () => {
  const clock = fakeClock();
  const expired = [];
  const scheduler = createToastScheduler({ timers: clock, now: clock.now, onExpire: id => expired.push(id) });
  scheduler.schedule(3, 500);
  scheduler.clear(3);
  scheduler.clear(3);
  scheduler.clear(999);
  assert.equal(clock.timers.size, 0);
  assert.equal(scheduler.hasTimer(3), false);
  scheduler.pause(999);
  scheduler.resume(999);
  assert.equal(scheduler.remaining(999), null);
  clock.advance(10000);
  assert.deepEqual(expired, [], 'manually dismissed toast never auto-expires');
  scheduler.schedule(4, 100);
  scheduler.clearAll();
  clock.advance(1000);
  assert.deepEqual(expired, []);
  assert.equal(clock.timers.size, 0);
});

test('pausing then resuming a banked timer stretched by clock drift still expires once', () => {
  const clock = fakeClock();
  const expired = [];
  const scheduler = createToastScheduler({ timers: clock, now: clock.now, onExpire: id => expired.push(id) });
  scheduler.schedule(5, 300);
  clock.advance(250);
  scheduler.pause(5);
  assert.equal(scheduler.remaining(5), 50);
  scheduler.resume(5);
  clock.advance(49);
  assert.deepEqual(expired, []);
  clock.advance(1);
  assert.deepEqual(expired, [5]);
  clock.advance(1000);
  assert.deepEqual(expired, [5], 'expires exactly once');
});
