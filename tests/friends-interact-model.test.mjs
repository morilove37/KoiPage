import test from "node:test";
import assert from "node:assert/strict";

import {
  PHRASE_CATALOG, phrasesByKind, phrasesByCategory, phraseLabel, SHARE_REPLY_CODES, validPhraseCode,
} from "../src/features/friends/phrases.ts";
import {
  shareBlockReason,
  parseShareable,
  parseInteractionInbox,
  interactionError,
  matchLocalGame,
  isAskForRecommendation,
  effectiveUnread,
  unreadForFriend,
  INTERACT_PAGE_SIZE,
  emptyInteractionState,
  createInteractionController,
  clearInteractionCache,
  getCachedInteractions,
} from "../src/features/friends/interaction-model.ts";
import { normalizePrivacy } from "../src/features/friends/model.ts";

// ---------------------------------------------------------------------------
// 固定短句白名单
// ---------------------------------------------------------------------------

test("短句目录固定为 22 条且不重复，服务端枚举之外的一律无效", () => {
  assert.equal(PHRASE_CATALOG.length, 22);
  assert.equal(new Set(PHRASE_CATALOG.map(item => item.code)).size, 22);
  // 仅 8 条 rec_* 作为推游附言，其余 14 条（ask 9 / reply 4 / ping 1）为纯短句。
  assert.equal(phrasesByKind("phrase").length, 14);
  assert.equal(phrasesByKind("game_share").length, 8);
  assert.deepEqual(phrasesByKind("game_share").map(item => item.code), [
    "rec_must_play", "rec_moe", "rec_folklore", "rec_story", "rec_cry", "rec_music", "rec_casual", "rec_for_you",
  ]);
  assert.equal(phrasesByCategory("ask").length, 9);
  assert.equal(phrasesByCategory("rec").length, 8);
  assert.equal(phrasesByCategory("reply").length, 4);
  assert.equal(phrasesByCategory("ping").length, 1);
  assert.deepEqual([...SHARE_REPLY_CODES], ["reply_thanks", "reply_wishlisted", "reply_played", "reply_next"]);

  // phrase：必须是 phrase 类枚举之一，不能夹带 rec_* 或空值
  for (const item of phrasesByKind("phrase")) assert.equal(validPhraseCode("phrase", item.code), true);
  for (const item of phrasesByKind("game_share")) assert.equal(validPhraseCode("phrase", item.code), false);
  assert.equal(validPhraseCode("phrase", null), false);
  assert.equal(validPhraseCode("phrase", undefined), false);
  // game_share：附言可省略，或必须是 rec_* 之一
  for (const item of phrasesByKind("game_share")) assert.equal(validPhraseCode("game_share", item.code), true);
  assert.equal(validPhraseCode("game_share", null), true);
  assert.equal(validPhraseCode("game_share", undefined), true);
  for (const item of phrasesByKind("phrase")) assert.equal(validPhraseCode("game_share", item.code), false);
  // 未知 kind / 自由文本 / 大小写变体 / 尾随空格全部拒绝
  for (const kind of ["", "PHRASE", "text", null, undefined, "free_text"]) {
    assert.equal(validPhraseCode(kind, "ask_moe"), false, `应拒绝 kind=${String(kind)}`);
  }
  for (const bogus of ["", "hi", "ask_moe ", "ASK_MOE", "askMoe", "reply_anything", "rec_play", 42, {}]) {
    assert.equal(validPhraseCode("phrase", bogus), false, `应拒绝 ${String(bogus)}`);
    assert.equal(validPhraseCode("game_share", bogus), false, `应拒绝 ${String(bogus)}`);
  }
});

test("phraseLabel 只按白名单映射字典键，未知 code 返回空串绝不回显原文", () => {
  const seen = [];
  const t = key => {
    seen.push(key);
    return `T:${key}`;
  };
  assert.equal(phraseLabel("ask_moe", t), "T:friends.phrases.askMoe");
  assert.equal(phraseLabel("rec_must_play", t), "T:friends.phrases.recMustPlay");
  assert.equal(phraseLabel("ping_what_playing", t), "T:friends.phrases.pingWhatPlaying");
  assert.equal(seen.length, 3);
  for (const bogus of ["not_a_code", "<script>alert(1)</script>", "", null, undefined, "ask_moe "]) {
    assert.equal(phraseLabel(bogus, t), "");
  }
  assert.equal(seen.length, 3, "未知 code 不应查询字典");
});

// ---------------------------------------------------------------------------
// 方案 B：可分享判定
// ---------------------------------------------------------------------------

test("合法 vndbId 或 bangumiId 才可分享；仅 twodfanId / 空 ID / 非法 ID 均拒绝", () => {
  assert.equal(shareBlockReason({ vndbId: "v18000" }), null);
  assert.equal(shareBlockReason({ vndbId: null, bangumiId: "123456" }), null);
  assert.equal(shareBlockReason({ vndbId: "v18000", bangumiId: "123456" }), null);
  assert.equal(shareBlockReason({ vndbId: null, bangumiId: null, twodfanId: "12345" }), "custom_game");
  assert.equal(shareBlockReason({ vndbId: null, bangumiId: null }), "custom_game");
  assert.equal(shareBlockReason({}), "custom_game");
  for (const bad of ["not-an-id", "v", "v-1", "18000", "V18000", " v18000", "v18000 ", "v1234567890123"]) {
    assert.equal(shareBlockReason({ vndbId: bad, bangumiId: null }), "custom_game", `vndbId=${bad}`);
  }
  for (const bad of ["abc", "", " 123", "-1", "12.5", "1234567890123"]) {
    assert.equal(shareBlockReason({ vndbId: null, bangumiId: bad }), "custom_game", `bangumiId=${bad}`);
  }
});

test("设置了自定义封面（customPath 非空）整部禁止分享，即便有合法 vndbId；优先级高于其它原因", () => {
  assert.equal(shareBlockReason({ vndbId: "v18000", customCoverPath: "E:/covers/custom.png" }), "custom_cover");
  assert.equal(shareBlockReason({ vndbId: null, bangumiId: "123456", customCoverPath: "C:/x.jpg" }), "custom_cover");
  // 空白 customPath 视为未设置
  assert.equal(shareBlockReason({ vndbId: "v18000", customCoverPath: "   " }), null);
  assert.equal(shareBlockReason({ vndbId: "v18000", customCoverPath: null }), null);
  assert.equal(shareBlockReason({ vndbId: "v18000", customCoverPath: undefined }), null);
  // 自定义封面优先于自定义游戏/已隐藏
  assert.equal(shareBlockReason({ vndbId: null, customCoverPath: "x.png" }), "custom_cover");
  assert.equal(shareBlockReason({ vndbId: "v18000", customCoverPath: "x.png", hidden: true }), "custom_cover");
});

test("已隐藏作品在模型层被标记为 hidden，顺序为 自定义封面 > 自定义游戏 > 已隐藏", () => {
  assert.equal(shareBlockReason({ vndbId: "v18000", hidden: true }), "hidden");
  assert.equal(shareBlockReason({ vndbId: null, hidden: true }), "custom_game");
});

const shareableRow = (patch = {}) => ({
  id: 7,
  title: "千恋＊万花",
  originalTitle: "千恋＊万花",
  developer: "Yuzusoft",
  status: "playing",
  rating: 9,
  vndbId: "v18000",
  bangumiId: null,
  coverPath: "covers/7.jpg",
  shareable: true,
  blockReason: null,
  ...patch,
});

test("parseShareable：保留不可分享条目及原因，本地再做一次 ID 兜底", () => {
  const ok = parseShareable([shareableRow()]);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].id, 7);
  assert.equal(ok[0].shareable, true);
  assert.equal(ok[0].blockReason, null);

  const list = parseShareable([
    shareableRow({ id: 1, blockReason: "custom_cover", shareable: false }),
    shareableRow({ id: 2, vndbId: null, bangumiId: null, shareable: true }),
    shareableRow({ id: 3, blockReason: "hidden", shareable: false }),
    shareableRow({ id: 4, vndbId: null, bangumiId: "123456" }),
    shareableRow({ id: 5, shareable: false }),
    { id: "x", title: "坏数据" },
    null,
  ]);
  assert.deepEqual(list.map(row => [row.id, row.shareable, row.blockReason]), [
    [1, false, "custom_cover"],
    [2, false, "custom_game"],
    [3, false, "hidden"],
    [4, true, null],
    [5, false, null],
  ]);
  // 服务端宣称可分享、但 ID 实际非法的，本地仍判定不可分享
  const forged = parseShareable([shareableRow({ vndbId: "javascript:alert(1)", shareable: true })]);
  assert.equal(forged[0].shareable, false);
  assert.equal(forged[0].blockReason, "custom_game");
  // 非数组直接报错，避免把损坏响应当成「没有可分享游戏」
  for (const bad of [null, undefined, {}, "x", 1]) assert.throws(() => parseShareable(bad));
});

// ---------------------------------------------------------------------------
// 收件箱解析
// ---------------------------------------------------------------------------

const account = (patch = {}) => ({ id: "22222222-2222-4222-8222-222222222222", username: "alice", nickname: "爱丽丝", avatar: 0, friendCode: "ABCD", titles: [], ...patch });
const sharedGame = (patch = {}) => ({ key: "vndb:v18000", title: "千恋＊万花", originalTitle: "千恋＊万花", developer: "Yuzusoft", status: "playing", rating: 9, vndbId: "v18000", bangumiId: null, coverUrl: "https://example.test/c.jpg", ...patch });
const rawItem = (patch = {}) => ({
  id: "11111111-1111-4111-8111-111111111111",
  direction: "received",
  sender: account(),
  recipient: account({ id: "33333333-3333-4333-8333-333333333333", username: "me" }),
  kind: "phrase",
  phraseCode: "ask_moe",
  game: null,
  createdAt: "2026-12-16T10:00:00.000Z",
  readAt: null,
  ...patch,
});
const rawInbox = (patch = {}) => ({
  items: [rawItem()],
  unread: 1,
  total: 1,
  hasMore: false,
  unreadByFriend: { "22222222-2222-4222-8222-222222222222": 1 },
  ...patch,
});

test("收件箱解析：固定短句、推游卡片、方向与未读计数", () => {
  const inbox = parseInteractionInbox(rawInbox({
    items: [
      rawItem({ id: "a" }),
      rawItem({ id: "b", kind: "game_share", phraseCode: "rec_must_play", game: sharedGame() }),
      rawItem({ id: "c", kind: "game_share", phraseCode: null, game: sharedGame() }),
      rawItem({ id: "d", direction: "sent", phraseCode: "reply_thanks", readAt: "2026-12-16T10:01:00.000Z" }),
    ],
    unread: 2,
    total: 40,
    hasMore: true,
  }));
  assert.equal(inbox.items.length, 4);
  assert.equal(inbox.unread, 2);
  assert.equal(inbox.total, 40);
  assert.equal(inbox.hasMore, true);
  assert.deepEqual(inbox.unreadByFriend, { "22222222-2222-4222-8222-222222222222": 1 });
  assert.equal(inbox.items[0].phraseCode, "ask_moe");
  assert.equal(inbox.items[0].game, null);
  assert.equal(inbox.items[1].kind, "game_share");
  assert.equal(inbox.items[1].game.title, "千恋＊万花");
  assert.equal(inbox.items[2].phraseCode, null);
  assert.equal(inbox.items[3].direction, "sent");
  assert.equal(inbox.items[3].readAt, "2026-12-16T10:01:00.000Z");
  assert.equal(inbox.items[0].sender.username, "alice");
});

test("收件箱解析严格拒绝伪造/脏数据，不把不可信内容渲染出来", () => {
  const badItems = [
    rawItem({ phraseCode: "not_in_catalog" }),
    rawItem({ phraseCode: "rec_moe" }), // phrase 类型夹带推游附言
    rawItem({ phraseCode: null }),
    rawItem({ kind: "game_share", phraseCode: "ask_moe", game: sharedGame() }), // 推游附言夹带求推荐
    rawItem({ kind: "game_share", phraseCode: null, game: null }), // 推游缺少作品
    rawItem({ kind: "text", phraseCode: "ask_moe" }),
    rawItem({ direction: "draft" }),
    rawItem({ sender: null }),
    rawItem({ sender: { id: "", username: "x" } }),
    rawItem({ createdAt: "not-a-date" }),
    rawItem({ readAt: "not-a-date" }),
    rawItem({ id: "" }),
  ];
  for (const item of badItems) {
    assert.throws(() => parseInteractionInbox(rawInbox({ items: [item] })), `应拒绝 ${JSON.stringify(item).slice(0, 80)}`);
  }
  for (const bad of [null, undefined, "x", 42, []]) {
    assert.throws(() => parseInteractionInbox(bad));
  }
  for (const bad of [{ unread: -1 }, { unread: 1.5 }, { total: "3" }, { hasMore: "false" }, { items: "x" }]) {
    assert.throws(() => parseInteractionInbox(rawInbox(bad)));
  }
});

test("interactionError：旧版服务端缺 RPC 给出可读提示，其余错误原样返回", () => {
  const legacy = "FRIENDS_UNAVAILABLE: RPC koipage_friend_interact does not exist (404)";
  assert.match(interactionError(legacy).message, /尚不支持互推与短句互动/);
  assert.match(interactionError("FRIENDS_UNAVAILABLE: 当前服务版本未开放此接口 (404)").message, /尚不支持互推与短句互动/);
  assert.match(interactionError(new Error("FRIENDS_UNAVAILABLE: interact not found")).message, /尚不支持/);
  // 普通不可用/已翻译的消息不误伤
  assert.equal(interactionError("FRIENDS_UNAVAILABLE: 好友服务暂不可用").message, "FRIENDS_UNAVAILABLE: 好友服务暂不可用");
  assert.equal(interactionError("FRIENDS_SESSION: 请先登录").message, "FRIENDS_SESSION: 请先登录");
  assert.equal(interactionError("FRIENDS_INTERACT_RATE_LIMITED").message, "FRIENDS_INTERACT_RATE_LIMITED");
  assert.equal(interactionError(new Error("boom")).message, "boom");
  assert.equal(interactionError("plain").message, "plain");
});

// ---------------------------------------------------------------------------
// 本地库匹配、未读与静默
// ---------------------------------------------------------------------------

test("本地库匹配按 vndbId 优先、bangumiId 次之，不按标题猜测", () => {
  const games = [
    { id: 1, title: "A", vndbId: "v18000", bangumiId: null },
    { id: 2, title: "B", vndbId: null, bangumiId: "123456" },
    { id: 3, title: "千恋＊万花", vndbId: null, bangumiId: null },
  ];
  assert.equal(matchLocalGame({ vndbId: "v18000", bangumiId: null }, games)?.id, 1);
  assert.equal(matchLocalGame({ vndbId: null, bangumiId: "123456" }, games)?.id, 2);
  assert.equal(matchLocalGame({ vndbId: "v99999", bangumiId: "123456" }, games)?.id, 2);
  assert.equal(matchLocalGame({ vndbId: null, bangumiId: null }, games), null);
  assert.equal(matchLocalGame({ vndbId: "V18000", bangumiId: null }, games), null, "非法/大小写不符的 ID 不参与匹配");
  assert.equal(matchLocalGame({ vndbId: "v18000", bangumiId: null }, []), null);
});

test("求推荐短句识别仅限收到的 ask_* 短句", () => {
  assert.equal(isAskForRecommendation({ direction: "received", kind: "phrase", phraseCode: "ask_moe" }), true);
  assert.equal(isAskForRecommendation({ direction: "sent", kind: "phrase", phraseCode: "ask_moe" }), false);
  assert.equal(isAskForRecommendation({ direction: "received", kind: "phrase", phraseCode: "ping_what_playing" }), false);
  assert.equal(isAskForRecommendation({ direction: "received", kind: "game_share", phraseCode: "rec_moe" }), false);
  assert.equal(isAskForRecommendation({ direction: "received", kind: "phrase", phraseCode: null }), false);
});

test("静默模式：receiveInteractions=false 时仍可读取历史，但未读角标归零", () => {
  const inbox = { unread: 5, unreadByFriend: { "f-1": 3, "f-2": 2 } };
  assert.equal(effectiveUnread(inbox, true), 5);
  assert.equal(effectiveUnread(inbox, undefined), 5, "缺省视为开启");
  assert.equal(effectiveUnread(inbox, false), 0);
  assert.equal(effectiveUnread(null, true), 0);
  assert.equal(effectiveUnread({ unread: -1 }, true), 0);
  assert.equal(unreadForFriend(inbox, "f-1", true), 3);
  assert.equal(unreadForFriend(inbox, "f-3", true), 0);
  assert.equal(unreadForFriend(inbox, "f-1", false), 0);
  assert.equal(unreadForFriend(null, "f-1", true), 0);
  assert.equal(unreadForFriend(inbox, null, true), 0);
  assert.equal(INTERACT_PAGE_SIZE, 30);
});

test("隐私开关 receiveInteractions 默认开启，仅显式 false 时关闭", () => {
  assert.equal(normalizePrivacy({}).receiveInteractions, true);
  assert.equal(normalizePrivacy(undefined).receiveInteractions, true);
  assert.equal(normalizePrivacy({ receiveInteractions: false }).receiveInteractions, false);
  assert.equal(normalizePrivacy({ receiveInteractions: true }).receiveInteractions, true);
  assert.equal(normalizePrivacy({ receiveInteractions: "no" }).receiveInteractions, true);
});

// ---------------------------------------------------------------------------
// 收件箱控制器：单飞、乱序丢弃、失败保留旧列表、会话过期清缓存
// ---------------------------------------------------------------------------

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const inboxOf = (items, patch = {}) => ({ items, unread: items.length, unreadByFriend: {}, total: items.length, hasMore: false, ...patch });

test("控制器单飞：请求在飞时重复刷新直接忽略，不会把已读回执覆盖回未读", async () => {
  clearInteractionCache();
  const calls = [];
  const first = deferred();
  const states = [];
  const controller = createInteractionController({
    accountId: "acc-1",
    load: input => { calls.push(input.action); return calls.length === 1 ? first.promise : Promise.resolve(inboxOf([], { unread: 0 })); },
    onChange: state => states.push(state),
  });
  const pending = controller.refresh();
  assert.equal(await controller.refresh(), false, "第二次刷新被忽略");
  assert.equal(await controller.read("x"), false, "在飞时已读同样忽略");
  assert.deepEqual(calls, ["list"]);
  assert.equal(states.at(-1).loading, true);
  first.resolve(inboxOf([{ id: "m1" }], { unread: 1 }));
  assert.equal(await pending, true);
  assert.equal(states.at(-1).loading, false);
  assert.equal(states.at(-1).inbox.items[0].id, "m1");
  // 请求完成后可以正常再发
  assert.equal(await controller.read("m1"), true);
  assert.deepEqual(calls, ["list", "read"]);
  controller.destroy();
  clearInteractionCache();
});

test("控制器：读取失败保留旧列表并提示错误，不误判为空态；后续成功清除错误", async () => {
  clearInteractionCache();
  let behavior = "ok";
  const states = [];
  const controller = createInteractionController({
    accountId: "acc-2",
    load: async () => {
      if (behavior === "fail") throw new Error("network down");
      if (behavior === "empty") return inboxOf([], { unread: 0 });
      return inboxOf([{ id: "keep" }], { unread: 2 });
    },
    onChange: state => states.push(state),
  });
  await controller.refresh();
  behavior = "fail";
  assert.equal(await controller.refresh(), false);
  const failed = states.at(-1);
  assert.equal(failed.loading, false);
  assert.equal(failed.error, "network down");
  assert.equal(failed.inbox.items[0].id, "keep", "旧列表保留");
  assert.equal(failed.inbox.unread, 2);
  assert.equal(getCachedInteractions("acc-2").inbox.items[0].id, "keep");
  behavior = "ok";
  await controller.refresh();
  assert.equal(states.at(-1).error, "");
  assert.equal(states.at(-1).inbox.items[0].id, "keep");
  controller.destroy();
  clearInteractionCache();
});

test("控制器：会话过期清空该账号缓存并回到空态，不影响其它账号", async () => {
  clearInteractionCache();
  const states = [];
  const controller = createInteractionController({
    accountId: "acc-3",
    load: async () => { throw new Error("FRIENDS_SESSION: 请先登录"); },
    onChange: state => states.push(state),
  });
  assert.deepEqual(getCachedInteractions("acc-3"), emptyInteractionState());
  await controller.refresh();
  const last = states.at(-1);
  assert.equal(last.inbox, null);
  assert.equal(last.error, "");
  assert.deepEqual(getCachedInteractions("acc-3"), emptyInteractionState());
  controller.destroy();
  clearInteractionCache();
});

test("控制器：切换筛选先清空旧筛选结果，晚到的旧响应被丢弃", async () => {
  clearInteractionCache();
  const pending = [];
  const states = [];
  const controller = createInteractionController({
    accountId: "acc-4",
    load: input => {
      const d = deferred();
      pending.push({ input, d });
      return d.promise;
    },
    onChange: state => states.push(state),
  });
  const p1 = controller.refresh();
  pending[0].d.resolve(inboxOf([{ id: "all-1" }], { unread: 3 }));
  await p1;
  assert.equal(states.at(-1).inbox.items[0].id, "all-1");

  const p2 = controller.navigate(0, "unread");
  assert.equal(states.at(-1).inbox, null, "切换筛选后不展示旧筛选的数据");
  assert.equal(states.at(-1).filter, "unread");
  assert.equal(pending[1].input.filter, "unread");
  pending[1].d.resolve(inboxOf([{ id: "unread-1" }], { unread: 1 }));
  await p2;
  assert.equal(states.at(-1).inbox.items[0].id, "unread-1");
  assert.equal(states.at(-1).offset, 0);
  controller.destroy();
  clearInteractionCache();
});

test("控制器：页码越界（删到空页）时回退到最后一页", async () => {
  clearInteractionCache();
  const requests = [];
  const states = [];
  const controller = createInteractionController({
    accountId: "acc-5",
    load: async input => {
      requests.push(input.offset);
      if (input.offset > 0) return inboxOf([], { unread: 0, total: 31 });
      return inboxOf([{ id: "p1" }], { unread: 0, total: 31, hasMore: true });
    },
    onChange: state => states.push(state),
  });
  await controller.navigate(60, "all");
  assert.deepEqual(requests, [60, 30], "空页回退到 floor((total-1)/30)*30");
  assert.equal(states.at(-1).offset, 30);
  assert.equal(states.at(-1).loading, false);
  controller.destroy();
  clearInteractionCache();
});
