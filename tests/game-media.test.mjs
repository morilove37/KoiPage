import assert from "node:assert/strict";
import { test } from "node:test";
import { canRetryLocalDecode, nextTrackIndex, playbackTime } from "../src/features/media/model.ts";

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

