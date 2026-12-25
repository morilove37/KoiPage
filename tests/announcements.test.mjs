import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

test("the v0.8.3 announcement keeps plain text sections without the bundled comic", () => {
  const notesFile = new URL("../docs/releases/v0.8.3.md", import.meta.url);
  const notes = readFileSync(notesFile, "utf8");
  assert.ok(!/!\[[^\]]*\]\(/.test(notes), "The announcement must not embed comic images");
  const [, introduction, firstHeading] = notes.trim().split(/\r?\n\s*\r?\n/);
  assert.match(introduction, /^本次更新/);
  assert.equal(firstHeading, "### 游戏库界面与性能");
  assert.ok(!existsSync(new URL("./media/v0.8.3-comic.webp", notesFile)));
});

test("the v0.8.6 announcement leads with the one-version email deadline and thanks the supporter", () => {
  const notesFile = new URL("../docs/releases/v0.8.6.md", import.meta.url);
  const notes = readFileSync(notesFile, "utf8");
  assert.ok(!/!\[[^\]]*\]\(/.test(notes), "The announcement must not embed comic images");
  const blocks = notes.trim().split(/\r?\n\s*\r?\n/);
  assert.equal(blocks[0], "## 恋页 KoiPage v0.8.6");
  // The deadline is a blockquote so the dialog renders it as a highlighted callout.
  const warning = blocks[1].split(/\r?\n/);
  assert.ok(warning.length >= 2 && warning.every(line => /^>\s?/.test(line)), "The deadline must be a blockquote callout");
  assert.match(warning[0], /未绑定邮箱的账号将在一个版本后被删除/);
  assert.ok(!/两个版本/.test(notes), "The reminder must say one version, not two");
  const firstHeading = blocks.findIndex(block => block.startsWith("### "));
  assert.ok(blocks.indexOf(blocks[1]) < firstHeading);
  assert.match(notes, /### 特别鸣谢[\s\S]*^- 夕一 —— 来源：爱发电$/m);
  assert.ok(!existsSync(new URL("./media/v0.8.6-comic.webp", notesFile)));
});

test("the v0.8.8 announcement declares that the next release deletes accounts without a bound email", () => {
  const notesFile = new URL("../docs/releases/v0.8.8.md", import.meta.url);
  const notes = readFileSync(notesFile, "utf8");
  assert.ok(!/!\[[^\]]*\]\(/.test(notes), "The announcement must not embed comic images");
  const blocks = notes.trim().split(/\r?\n\s*\r?\n/);
  assert.equal(blocks[0], "## 恋页 KoiPage v0.8.8");
  // The declaration is a blockquote so the dialog renders it as a highlighted callout.
  const warning = blocks[1].split(/\r?\n/);
  assert.ok(warning.length >= 2 && warning.every(line => /^>\s?/.test(line)), "The declaration must be a blockquote callout");
  assert.match(warning[0], /下次发布新版本将注销所有未绑定邮箱的账号/);
  assert.ok(!/一个版本后|两个版本/.test(notes), "The reminder must say the next release deletes the accounts");
  const firstHeading = blocks.findIndex(block => block.startsWith("### "));
  assert.ok(blocks.indexOf(blocks[1]) < firstHeading);
  assert.ok(!existsSync(new URL("./media/v0.8.8-comic.webp", notesFile)));
});