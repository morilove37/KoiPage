import assert from "node:assert/strict";
import { test } from "node:test";
import { parsePreferences, planStartup, setDismissed } from "../src/features/announcements/model.ts";
import {
  HOME_DRAG_TIP_SEEN_KEY,
  isHomeDragTipSeen,
  shouldShowHomeDragTip,
} from "../src/features/home/drag-tip.ts";

test("home drag tip key is stable and parses truthy spellings only", () => {
  assert.equal(HOME_DRAG_TIP_SEEN_KEY, "home_card_drag_tip_seen_v1");
  for (const value of ["1", "true", "TRUE", " yes ", "on"]) {
    assert.equal(isHomeDragTipSeen(value), true, value);
  }
  for (const value of [null, "", "0", "false", "no", "off", "maybe"]) {
    assert.equal(isHomeDragTipSeen(value), false, String(value));
  }
});

test("fresh install does not trigger the drag tip until a version update", () => {
  const firstInstall = planStartup(parsePreferences(null), "0.8.5");
  assert.equal(
    shouldShowHomeDragTip({
      seen: isHomeDragTipSeen(null),
      hasUpdated: Boolean(firstInstall.preferences.updateNoticeVersion),
      blocked: false,
      hasDraggableCards: true,
    }),
    false,
  );

  const firstUpdate = planStartup(firstInstall.preferences, "0.8.6");
  assert.equal(
    shouldShowHomeDragTip({
      seen: isHomeDragTipSeen(null),
      hasUpdated: Boolean(firstUpdate.preferences.updateNoticeVersion),
      blocked: false,
      hasDraggableCards: true,
    }),
    true,
  );
});

test("once shown on an update, future version updates never show the drag tip again", () => {
  let preferences = planStartup(parsePreferences(null), "0.8.5").preferences;
  preferences = setDismissed(preferences, "welcome", "0.8.5", true);

  const v86 = planStartup(preferences, "0.8.6");
  assert.equal(
    shouldShowHomeDragTip({
      seen: isHomeDragTipSeen(null),
      hasUpdated: Boolean(v86.preferences.updateNoticeVersion),
      blocked: false,
      hasDraggableCards: true,
    }),
    true,
  );

  // User has now seen the tip; subsequent version updates must keep it suppressed.
  const v87 = planStartup(setDismissed(v86.preferences, "version", "0.8.6", true), "0.8.7");
  assert.equal(Boolean(v87.preferences.updateNoticeVersion), true);
  assert.equal(
    shouldShowHomeDragTip({
      seen: isHomeDragTipSeen("1"),
      hasUpdated: Boolean(v87.preferences.updateNoticeVersion),
      blocked: false,
      hasDraggableCards: true,
    }),
    false,
  );

  const v90 = planStartup(v87.preferences, "0.9.0");
  assert.equal(
    shouldShowHomeDragTip({
      seen: isHomeDragTipSeen("1"),
      hasUpdated: Boolean(v90.preferences.updateNoticeVersion),
      blocked: false,
      hasDraggableCards: true,
    }),
    false,
  );
});

test("loading state, blocking dialogs, or fewer than two swappable cards suppress the tip", () => {
  const base = { seen: false, hasUpdated: true, blocked: false, hasDraggableCards: true };
  assert.equal(shouldShowHomeDragTip({ ...base, seen: null }), false);
  assert.equal(shouldShowHomeDragTip({ ...base, seen: true }), false);
  assert.equal(shouldShowHomeDragTip({ ...base, blocked: true }), false);
  assert.equal(shouldShowHomeDragTip({ ...base, hasDraggableCards: false }), false);
  assert.equal(shouldShowHomeDragTip(base), true);
});
