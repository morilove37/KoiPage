import { test } from "node:test";
import assert from "node:assert/strict";
import {
  filterPatchCandidates,
  formatLanguageList,
  formatPatchBytes,
  summarizeConflicts,
  validateCustomSourceInput,
} from "../src/features/patches/model.ts";

test("formatPatchBytes formats B/KB/MB cleanly", () => {
  assert.equal(formatPatchBytes(0), "0 B");
  assert.equal(formatPatchBytes(512), "512 B");
  assert.equal(formatPatchBytes(1536), "1.5 KB");
  assert.equal(formatPatchBytes(1024 * 1024 * 2.5), "2.5 MB");
});

test("filterPatchCandidates filters by category and hides MTL when requested", () => {
  const items = [
    {
      id: "1",
      provider: "vndb",
      providerLabel: "VNDB",
      title: "简体中文汉化补丁",
      category: "translation",
      languages: ["zh-Hans"],
      version: null,
      released: null,
      producer: null,
      official: false,
      machineTranslation: false,
      notes: null,
      url: null,
      directDownloadUrl: null,
      expectedSha256: null,
    },
    {
      id: "2",
      provider: "vndb",
      providerLabel: "VNDB",
      title: "机翻补丁",
      category: "translation",
      languages: ["zh-Hans"],
      version: null,
      released: null,
      producer: null,
      official: false,
      machineTranslation: true,
      notes: null,
      url: null,
      directDownloadUrl: null,
      expectedSha256: null,
    },
    {
      id: "3",
      provider: "vndb",
      providerLabel: "VNDB",
      title: "18+ Patch",
      category: "r18",
      languages: ["en"],
      version: null,
      released: null,
      producer: null,
      official: true,
      machineTranslation: false,
      notes: null,
      url: null,
      directDownloadUrl: null,
      expectedSha256: null,
    },
  ];

  assert.equal(filterPatchCandidates(items, "all", false).length, 3);
  assert.equal(filterPatchCandidates(items, "translation", true).map((i) => i.id).join(","), "1");
  assert.equal(filterPatchCandidates(items, "r18", true).map((i) => i.id).join(","), "3");
});

test("summarizeConflicts and validateCustomSourceInput return clear messages", () => {
  assert.equal(summarizeConflicts([]), "");
  assert.match(
    summarizeConflicts([{ relPath: "data.xp3", reason: "被新补丁覆盖", ownerPatchId: "p2", ownerPatchName: "补丁B" }]),
    /data\.xp3/,
  );
  assert.equal(formatLanguageList(["zh-Hans", "en"]), "简中 / 英文");
  assert.ok(validateCustomSourceInput("", "https://a.com/p.json"));
  assert.ok(validateCustomSourceInput("源", "https://[bad"));
  assert.equal(validateCustomSourceInput("社区源", "https://example.com/patches.json"), null);
  assert.equal(validateCustomSourceInput("本地源", "E:\\patches.json"), null);
});
