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
  // The label is always an i18n key resolved by the caller's translator: the
  // helper keeps no built-in language table, so switching the UI language
  // switches these labels too. A translator that echoes the key exposes the
  // exact keys the panel asks the dictionary for.
  const asked = [];
  const t = (key) => {
    asked.push(key);
    return `<${key}>`;
  };
  assert.equal(playAreaActionLabel("loading", "pv", idle, t), null);
  assert.equal(playAreaActionLabel("error", "pv", idle, t), null);
  assert.equal(playAreaActionLabel("empty", "pv", idle, t), null);
  assert.equal(playAreaActionLabel("local", "pv", idle, t), "<gameMedia.playPv>");
  assert.equal(playAreaActionLabel("external", "pv", idle, t), "<gameMedia.openPvLink>");
  assert.equal(playAreaActionLabel("local", "ost", idle, t), "<gameMedia.playSoundtrack>");
  assert.equal(playAreaActionLabel("local", "ost", paused, t), "<gameMedia.resumePlayback>");
  assert.equal(playAreaActionLabel("local", "ost", playing, t), "<player.pause>");
  // A soundtrack with no local file has nothing to toggle in-app.
  assert.equal(playAreaActionLabel("external", "ost", idle, t), null);
  // …unless this game's queue is already loaded and running: then the honest
  // action is pause/resume, whatever the listing now says.
  assert.equal(playAreaActionLabel("external", "ost", paused, t), "<gameMedia.resumePlayback>");
  assert.equal(playAreaActionLabel("external", "ost", playing, t), "<player.pause>");
  assert.deepEqual(asked, [
    "gameMedia.playPv", "gameMedia.openPvLink", "gameMedia.playSoundtrack", "gameMedia.resumePlayback",
    "player.pause", "gameMedia.resumePlayback", "player.pause",
  ]);
  // Without a translator the pure helper returns the key itself — never a
  // hard-coded Chinese label that would ignore the active locale.
  assert.equal(playAreaActionLabel("local", "pv", idle), "gameMedia.playPv");
  assert.equal(playAreaActionLabel("local", "ost", paused), "gameMedia.resumePlayback");
});
