import assert from "node:assert/strict";
import { test } from "node:test";
import {
  confirmSafeRows,
  enabledScanTargets,
  mergeScanCandidates,
  safeRowCount,
} from "../src/features/scan/scan-review.ts";

test("only enabled roots with a path are scanned, each with its own clamped depth", () => {
  const roots = [
    { path: "D:/Games", enabled: 1, maxDepth: 2 },
    { path: "E:/Old", enabled: 0, maxDepth: 5 },
    { path: "   ", enabled: 1, maxDepth: 4 },
    { path: "F:/Deep", enabled: true, maxDepth: 999 },
    { path: "G:/Shallow", enabled: 1, maxDepth: 0 },
    { path: "H:/Default", enabled: 1, maxDepth: Number.NaN },
  ];
  assert.deepEqual(enabledScanTargets(roots), [
    { path: "D:/Games", maxDepth: 2 },
    { path: "F:/Deep", maxDepth: 64 },
    { path: "G:/Shallow", maxDepth: 1 },
    { path: "H:/Default", maxDepth: 3 },
  ]);
  assert.deepEqual(enabledScanTargets([]), []);
});

test("candidates from several roots merge by folder, keeping the first row and unioning launch files", () => {
  const a = { folderPath: "D:/Games/One", title: "One", exePaths: ["one.exe"], alreadyImported: false };
  const b = { folderPath: "d:\\games\\one\\", title: "One copy", exePaths: ["ONE.EXE", "extra.exe"], alreadyImported: false };
  const c = { folderPath: "D:/Games/Two", title: "Two", exePaths: ["two.exe"], alreadyImported: true };
  const merged = mergeScanCandidates([a], [b, c], []);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].title, "One");
  assert.deepEqual(merged[0].exePaths, ["one.exe", "extra.exe"]);
  assert.equal(merged[1].alreadyImported, true);
});

test("confirm-all only ticks clean pending rows and skips conflicts and imported ones", () => {
  const candidates = [
    { folderPath: "A", alreadyImported: false },
    { folderPath: "B", alreadyImported: false },
    { folderPath: "C", alreadyImported: true },
    { folderPath: "D", alreadyImported: false },
    { folderPath: "E", alreadyImported: false },
  ];
  const rows = {
    A: { selected: true, checked: false, title: "Clean", exePath: "a.exe" },
    B: { selected: true, checked: false, title: "Dup", exePath: "b.exe" },
    C: { selected: true, checked: false, title: "Imported", exePath: "c.exe" },
    D: { selected: true, checked: false, title: "No launch file", exePath: null },
    E: { selected: true, checked: true, title: "Already checked", exePath: "e.exe" },
  };
  const duplicates = new Set(["dup", "another dup"]);
  assert.equal(safeRowCount(rows, candidates, duplicates), 1);
  const next = confirmSafeRows(rows, candidates, duplicates);
  assert.equal(next.A.checked, true);
  assert.equal(next.B.checked, false);
  assert.equal(next.C.checked, false);
  assert.equal(next.D.checked, false);
  assert.equal(next.E.checked, true);
  // The source rows are not mutated.
  assert.equal(rows.A.checked, false);
  // Nothing to do returns the same record.
  assert.equal(confirmSafeRows(next, candidates, duplicates), next);
});
