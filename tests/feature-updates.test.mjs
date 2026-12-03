import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const featureUpdates = read("../docs/feature-updates.md");
const changelog = read("../CHANGELOG.md");

const sections = text => [...text.matchAll(/^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?$/gm)].map(match => ({ version: match[1], date: match[2] ?? null }));

test("every released version in the changelog is recorded in the feature update log", () => {
  const recorded = new Set(sections(featureUpdates).map(entry => entry.version));
  const released = sections(changelog).map(entry => entry.version).filter(version => version !== "未发布");
  assert.ok(released.length > 0);
  for (const version of released) {
    assert.ok(recorded.has(version), `docs/feature-updates.md is missing the ${version} section.`);
  }
});

test("feature update entries carry a release date and at least one user facing line", () => {
  const entries = sections(featureUpdates);
  assert.ok(entries.length > 0);
  for (const entry of entries) {
    assert.match(entry.date ?? "", /^\d{4}-\d{2}-\d{2}$/, `${entry.version} needs a release date.`);
  }
  const blocks = featureUpdates.split(/^## \[/m).slice(1);
  for (const block of blocks) {
    const version = block.slice(0, block.indexOf("]"));
    assert.match(block, /^-\s+\S/m, `${version} has no user facing entries.`);
  }
});

test("the log keeps a working section at the top for unreleased work", () => {
  assert.match(featureUpdates, /^## 开发中$/m);
  const firstVersionIndex = featureUpdates.search(/^## \[/m);
  const workingIndex = featureUpdates.search(/^## 开发中$/m);
  assert.ok(workingIndex >= 0 && workingIndex < firstVersionIndex, "「开发中」must stay above the released versions.");
});

test("released versions are ordered newest first without duplicates", () => {
  const versions = sections(featureUpdates).map(entry => entry.version);
  assert.equal(new Set(versions).size, versions.length);
  for (let index = 1; index < versions.length; index += 1) {
    assert.ok(compare(versions[index - 1], versions[index]) > 0, `${versions[index - 1]} must come before ${versions[index]}.`);
  }
});

function compare(left, right) {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}
