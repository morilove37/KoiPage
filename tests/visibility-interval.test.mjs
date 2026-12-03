import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startVisibilityInterval } from '../src/lib/visibility-interval.ts';

/** Fake timer surface so the scheduler can be driven without a DOM. */
function harness() {
  const timers = new Map();
  const listeners = new Map();
  let id = 0;
  const host = {
    setInterval(fn, delay) { timers.set(++id, { fn, delay }); return id; },
    clearInterval(key) { timers.delete(key); },
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  return {
    host,
    timers,
    listeners,
    /** Fire every scheduled tick, like an elapsed interval would. */
    fire() { for (const { fn } of [...timers.values()]) fn(); },
    visibility() { listeners.get('visibilitychange')?.(); },
    delay() { return [...timers.values()][0]?.delay; },
  };
}

test('visible window runs once immediately and keeps the timer running', () => {
  const h = harness();
  let calls = 0;
  const stop = startVisibilityInterval(1000, () => { calls++; }, { host: h.host, hidden: () => false });
  assert.equal(calls, 1);
  assert.equal(h.delay(), 1000);
  h.fire();
  assert.equal(calls, 2);
  stop();
  assert.equal(h.timers.size, 0, 'cleanup clears the interval');
  assert.equal(h.listeners.size, 0, 'cleanup removes the visibility listener');
});

test('hidden window schedules nothing and catches up exactly once on return', () => {
  const h = harness();
  let hidden = true;
  let calls = 0;
  const stop = startVisibilityInterval(1500, () => { calls++; }, {
    host: h.host,
    hidden: () => hidden,
    immediate: false,
  });
  assert.equal(calls, 0, 'no tick while hidden');
  assert.equal(h.timers.size, 0, 'no timer scheduled while hidden');

  hidden = false;
  h.visibility();
  assert.equal(calls, 1, 'one catch-up tick on becoming visible');
  assert.equal(h.timers.size, 1);

  hidden = true;
  h.visibility();
  assert.equal(h.timers.size, 0, 'hiding stops the timer');
  stop();
});

test('a tick queued before hiding cannot run the work', () => {
  const h = harness();
  let hidden = false;
  let calls = 0;
  const stop = startVisibilityInterval(1000, () => { calls++; }, {
    host: h.host,
    hidden: () => hidden,
    immediate: false,
  });
  assert.equal(h.timers.size, 1);
  hidden = true;
  h.fire();
  assert.equal(calls, 0);
  stop();
});

test('cleanup during the catch-up tick stops everything afterwards', () => {
  const h = harness();
  let hidden = true;
  let calls = 0;
  const stop = startVisibilityInterval(1000, () => { calls++; stop(); }, {
    host: h.host,
    hidden: () => hidden,
    immediate: false,
  });
  hidden = false;
  h.visibility();
  assert.equal(calls, 1);
  assert.equal(h.timers.size, 0, 'a stop inside the task does not leave a timer behind');
});