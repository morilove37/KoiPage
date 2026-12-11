import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parsePreferences, planStartup, setDismissed } from "../src/features/announcements/model.ts";

test("first launch shows welcome without treating a new installation as an upgrade", () => {
  const plan = planStartup(parsePreferences(null), "0.3.1");
  assert.deepEqual(plan.queue, ["welcome"]);
  assert.equal(plan.preferences.lastVersion, "0.3.1");
  assert.equal(plan.preferences.updateNoticeVersion, null);
});

test("closing without suppression shows the welcome on next launch", () => {
  const first = planStartup(parsePreferences(null), "0.3.1");
  const next = setDismissed(first.preferences, "welcome", "0.3.1", false);
  assert.deepEqual(planStartup(next, "0.3.1").queue, ["welcome"]);
});

test("welcome suppression survives upgrades while version suppression expires on the next update", () => {
  let preferences = planStartup(parsePreferences(null), "0.3.1").preferences;
  preferences = setDismissed(preferences, "welcome", "0.3.1", true);
  assert.deepEqual(planStartup(preferences, "0.3.1").queue, []);
  const upgraded = planStartup(preferences, "0.4.0");
  assert.deepEqual(upgraded.queue, ["version"]);
  assert.deepEqual(planStartup(upgraded.preferences, "0.4.0").queue, ["version"]);
  preferences = setDismissed(upgraded.preferences, "version", "0.4.0", true);
  assert.deepEqual(planStartup(preferences, "0.4.0").queue, []);
  assert.deepEqual(planStartup(preferences, "0.4.1").queue, ["version"]);
});

test("welcome and update reminders remain independent and repeat until opted out", () => {
  const first = planStartup(parsePreferences(null), "0.3.1");
  const upgraded = planStartup(first.preferences, "0.3.2");
  assert.deepEqual(upgraded.queue, ["welcome", "version"]);
  const dismissed = setDismissed(upgraded.preferences, "version", "0.3.2", true);
  assert.deepEqual(planStartup(dismissed, "0.3.2").queue, ["welcome"]);
});

test("manual review can retain or change suppression without inventing an update", () => {
  const first = planStartup(parsePreferences(null), "0.3.1").preferences;
  const manual = setDismissed(first, "version", "0.3.1", false);
  assert.equal(manual.updateNoticeVersion, null);
  const suppressed = setDismissed(first, "welcome", "0.3.1", true);
  assert.equal(setDismissed(suppressed, "welcome", "0.3.1", false).welcomeDismissed, false);
  assert.equal(first.welcomeDismissed, false);
});

test("invalid settings recover safely and stored values are validated", () => {
  for (const value of [null, "", "broken", "null", "[]", "42", '{"welcomeDismissed":"false","lastVersion":42}']) {
    assert.deepEqual(planStartup(parsePreferences(value), "0.3.1").queue, ["welcome"]);
  }
  const preferences = setDismissed(planStartup(parsePreferences(null), "0.3.1").preferences, "welcome", "0.3.1", true);
  assert.deepEqual(parsePreferences(JSON.stringify(preferences)), preferences);
});

test("the v0.7.9 announcement puts the bundled comic between its introduction and details", () => {
  const notesFile = new URL("../docs/releases/v0.7.9.md", import.meta.url);
  const notes = readFileSync(notesFile, "utf8");
  const comic = notes.match(/\n!\[更新小漫画《放映室开张！》\]\((\.\/media\/v0\.7\.9-comic\.webp)\)\r?\n/);
  assert.ok(comic, "Missing the inline announcement comic");
  assert.ok(notes.indexOf("本次更新") < comic.index && comic.index < notes.indexOf("### 影音与播放器"));
  const image = readFileSync(new URL(comic[1], notesFile));
  assert.equal(image.toString("ascii", 8, 12), "WEBP");
});

test("the v0.8.2 announcement bundles all five comic pages in reading order", () => {
  const notesFile = new URL("../docs/releases/v0.8.2.md", import.meta.url);
  const notes = readFileSync(notesFile, "utf8");
  const [, introduction, comic, firstHeading] = notes.trim().split(/\r?\n\s*\r?\n/);
  assert.match(introduction, /^本次更新/);
  assert.equal(firstHeading, "### 游戏库界面与性能");
  const imagePaths = comic.split(/\r?\n/).map(line => {
    const match = /^!\[[^\]]+\]\((\.\/media\/v0\.8\.2-comic(?:-\d{2})?\.webp)\)$/.exec(line);
    assert.ok(match, `Invalid comic image line: ${line}`);
    return match[1];
  });
  assert.deepEqual(imagePaths, ["", "-02", "-03", "-04", "-05"].map(suffix => `./media/v0.8.2-comic${suffix}.webp`));
  for (const imagePath of imagePaths) {
    const image = readFileSync(new URL(imagePath, notesFile));
    assert.equal(image.toString("ascii", 8, 12), "WEBP");
  }
});
