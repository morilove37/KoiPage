import assert from "node:assert/strict";
import { test } from "node:test";
import { canRetryLocalDecode, nextTrackIndex, playbackTime } from "../src/features/media/model.ts";
import { playAreaActionLabel, playAreaMode } from "../src/features/media/player-state.ts";

test("only local codec failures request a compatible copy", () => {
  assert.equal(canRetryLocalDecode(3), true);
  assert.equal(canRetryLocalDecode(4), true);
  assert.equal(canRetryLocalDecode(1), false);
  assert.equal(canRetryLocalDecode(2), false);
  assert.equal(canRetryLocalDecode(undefined), false);
});

test("an album advances in order and wraps only with looping enabled", () => {
  assert.equal(nextTrackIndex(0, 3, 1, false), 1);
  assert.equal(nextTrackIndex(2, 3, 1, false), null);
  assert.equal(nextTrackIndex(2, 3, 1, true), 0);
  assert.equal(nextTrackIndex(0, 3, -1, true), 2);
  assert.equal(nextTrackIndex(0, 0, 1, true), null);
});

test("player times use elapsed minutes or hours and handle unavailable durations", () => {
  assert.equal(playbackTime(8.91), "0:08");
  assert.equal(playbackTime(3725), "1:02:05");
  assert.equal(playbackTime(NaN), "0:00");
  assert.equal(playbackTime(Infinity), "0:00");
});

const facts = (over) => ({
  loading: false,
  failed: false,
  kind: "pv",
  pvTotal: 0,
  pvPlayable: 0,
  ostTotal: 0,
  ostPlayable: 0,
  ...over,
});

test("a read in flight or failed never claims the game is empty", () => {
  assert.equal(playAreaMode(facts({ loading: true })), "loading");
  assert.equal(playAreaMode(facts({ loading: true, failed: true, pvTotal: 2, pvPlayable: 2 })), "loading");
  assert.equal(playAreaMode(facts({ failed: true })), "error");
  assert.equal(playAreaMode(facts({ failed: true, pvTotal: 1, pvPlayable: 1 })), "error");
});

test("the play area separates nothing to play from something to play", () => {
  assert.equal(playAreaMode(facts({})), "empty");
  assert.equal(playAreaMode(facts({ pvTotal: 2 })), "external");
  assert.equal(playAreaMode(facts({ pvTotal: 2, pvPlayable: 1 })), "local");
  assert.equal(playAreaMode(facts({ kind: "ost", ostTotal: 5 })), "external");
  assert.equal(playAreaMode(facts({ kind: "ost", ostTotal: 5, ostPlayable: 5 })), "local");
});

test("each kind only counts its own media", () => {
  // A PV does not make the soundtrack tab playable, and vice versa.
  assert.equal(playAreaMode(facts({ pvTotal: 1, pvPlayable: 1 })), "local");
  assert.equal(playAreaMode(facts({ kind: "ost", pvTotal: 1, pvPlayable: 1 })), "empty");
  assert.equal(playAreaMode(facts({ kind: "pv", ostTotal: 1, ostPlayable: 1 })), "empty");
});

test("the primary action follows the state instead of disabling a button", () => {
  const idle = { soundtrackActive: false, playing: false };
  const playing = { soundtrackActive: true, playing: true };
  const paused = { soundtrackActive: true, playing: false };
  assert.equal(playAreaActionLabel("loading", "pv", idle), null);
  assert.equal(playAreaActionLabel("error", "pv", idle), null);
  assert.equal(playAreaActionLabel("empty", "pv", idle), null);
  assert.equal(playAreaActionLabel("local", "pv", idle), "播放 PV");
  assert.equal(playAreaActionLabel("external", "pv", idle), "打开 PV 链接 ↗");
  assert.equal(playAreaActionLabel("local", "ost", idle), "播放原声带");
  assert.equal(playAreaActionLabel("local", "ost", paused), "继续播放");
  assert.equal(playAreaActionLabel("local", "ost", playing), "暂停");
  // A soundtrack with no local file has nothing to toggle in-app.
  assert.equal(playAreaActionLabel("external", "ost", idle), null);
  // …unless this game's queue is already loaded and running: then the honest
  // action is pause/resume, whatever the listing now says.
  assert.equal(playAreaActionLabel("external", "ost", paused), "继续播放");
  assert.equal(playAreaActionLabel("external", "ost", playing), "暂停");
});

