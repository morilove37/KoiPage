import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { build } = createRequire(require.resolve('vite/package.json'))('esbuild');
const root = fileURLToPath(new URL('../', import.meta.url));
const result = await build({ absWorkingDir: root, entryPoints: ['src/features/friends/attention.ts'], bundle: true, write: false, platform: 'node', format: 'cjs' });
const mod = { exports: {} };
new Function('module', 'exports', result.outputFiles[0].text)(mod, mod.exports);
const { useFriendsAttention, visibleAttentionTotal, attentionBadgeText, createAttentionPoller } = mod.exports;
const deferred = () => { let resolve, reject; const promise = new Promise((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; };
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test('badge totals only the signed-in account and caps at 99+', () => {
  useFriendsAttention.getState().reset();
  useFriendsAttention.getState().ensureAccount('alice');
  useFriendsAttention.getState().setMailUnread('alice', 2);
  useFriendsAttention.getState().setInteractionUnread('alice', 3);
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), 'alice'), 5);
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), 'bob'), 0);
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), null), 0);
  useFriendsAttention.getState().setInteractionUnread('bob', 50);
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), 'alice'), 5);
  assert.equal(attentionBadgeText(5), '5');
  assert.equal(attentionBadgeText(99), '99');
  assert.equal(attentionBadgeText(100), '99+');
  assert.equal(attentionBadgeText(-3), '0');
  useFriendsAttention.getState().reset();
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), 'alice'), 0);
});

test('polling publishes unread counts and suppresses late or duplicate responses', async () => {
  useFriendsAttention.getState().reset();
  const mail = deferred(), interactions = deferred();
  const poller = createAttentionPoller({ accountId: 'alice', receiveInteractions: true, loadMail: () => mail.promise, loadInteractions: () => interactions.promise });
  assert.equal(useFriendsAttention.getState().accountId, 'alice');
  poller.refresh();
  poller.refresh();
  mail.resolve(4); interactions.resolve(2);
  await tick();
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), 'alice'), 6);
  poller.dispose();
  useFriendsAttention.getState().reset();
});

test('an open mailbox owns the mail count and an in-flight poll cannot overwrite it', async () => {
  useFriendsAttention.getState().reset();
  const mail = deferred();
  const poller = createAttentionPoller({ accountId: 'alice', receiveInteractions: true, loadMail: () => mail.promise, loadInteractions: async () => 0 });
  const first = poller.refreshMail();
  useFriendsAttention.getState().setMailboxActive('alice', true);
  useFriendsAttention.getState().setMailUnread('alice', 0);
  mail.resolve(3);
  await first;
  assert.equal(useFriendsAttention.getState().mailUnread, 0);
  await poller.refreshMail();
  assert.equal(useFriendsAttention.getState().mailUnread, 0);
  poller.dispose();
});

test('disabling interaction reminders hides the count and skips the probe', async () => {
  useFriendsAttention.getState().reset();
  useFriendsAttention.getState().ensureAccount('alice');
  useFriendsAttention.getState().setInteractionUnread('alice', 5);
  let calls = 0;
  const poller = createAttentionPoller({ accountId: 'alice', receiveInteractions: false, loadMail: async () => 1, loadInteractions: async () => { calls += 1; return 5; } });
  await poller.refreshInteractions();
  await poller.refreshMail();
  assert.equal(calls, 0);
  assert.equal(useFriendsAttention.getState().interactionUnread, 0);
  assert.equal(useFriendsAttention.getState().mailUnread, 1);
  poller.dispose();
});

test('expired sessions clear the badge and malformed counts are ignored', async () => {
  useFriendsAttention.getState().reset();
  const poller = createAttentionPoller({ accountId: 'alice', receiveInteractions: true, loadMail: async () => { throw Error('FRIENDS_SESSION expired'); }, loadInteractions: async () => null });
  await poller.refreshMail();
  assert.equal(useFriendsAttention.getState().accountId, null);
  useFriendsAttention.getState().ensureAccount('bob');
  useFriendsAttention.getState().setMailUnread('bob', Number.NaN);
  useFriendsAttention.getState().setInteractionUnread('bob', 3);
  assert.equal(visibleAttentionTotal(useFriendsAttention.getState(), 'bob'), 3);
  poller.dispose();
  useFriendsAttention.getState().reset();
});
