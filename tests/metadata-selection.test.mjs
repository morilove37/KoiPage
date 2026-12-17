import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * selection.ts 依赖 ./fields（内部用 `@/lib/rating` 别名与无扩展名相对导入），
 * Node 不认，先用仓库自带的 esbuild 打成 CJS 再执行（同 command-palette-model.test.mjs）。
 */
const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(new URL("../package.json", import.meta.url));
const viteRequire = createRequire(require.resolve("vite/package.json"));
const { build } = viteRequire("esbuild");

const compiled = await build({
  absWorkingDir: root,
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  packages: "external",
  stdin: {
    contents: "export * from './src/features/metadata/selection';",
    resolveDir: root,
    loader: "ts",
  },
});

const loaded = { exports: {} };
new Function("module", "exports", "require", compiled.outputFiles[0].text)(loaded, loaded.exports, require);
const {
  applyButtonLabel,
  applySelectionCount,
  availableFieldSelection,
  missingOnlySelection,
  overwriteAllSelection,
} = loaded.exports;

const detail = {
  title: '作品', titleZh: '作品中文', titleOriginal: '原題', developer: '开发', releaseDate: '2024-01-01', rating: 8.5,
  description: '简介', tags: ['纯爱'], vndbId: 'v1', bangumiId: null, twodfanId: null,
};

test('the cover counts toward the selected total', () => {
  assert.equal(applySelectionCount(0, false), 0);
  assert.equal(applySelectionCount(3, false), 3);
  assert.equal(applySelectionCount(0, true), 1);
  assert.equal(applySelectionCount(3, true), 4);
});

test('the apply button never says 0 when only the cover is selected, and names the cover', () => {
  assert.equal(applyButtonLabel({ draft: false, outcomeShown: false, selectedFields: 0, wantsCover: true }), '应用封面');
  assert.equal(applyButtonLabel({ draft: false, outcomeShown: false, selectedFields: 0, wantsCover: false }), '应用所选字段（0）');
  assert.equal(applyButtonLabel({ draft: false, outcomeShown: false, selectedFields: 2, wantsCover: true }), '应用所选字段（3）');
  assert.equal(applyButtonLabel({ draft: false, outcomeShown: false, selectedFields: 2, wantsCover: false }), '应用所选字段（2）');
  assert.equal(applyButtonLabel({ draft: true, outcomeShown: false, selectedFields: 0, wantsCover: true }), '确认是同一作品并导入');
  assert.equal(applyButtonLabel({ draft: false, outcomeShown: true, selectedFields: 0, wantsCover: false }), '再次应用');
});

test('only fields the upstream actually has data for are available', () => {
  const available = availableFieldSelection(detail);
  assert.equal(available.title, true);
  assert.equal(available.original_title, true);
  assert.equal(available.rating, true);
  assert.equal(available.bangumi_id, false);
  assert.equal(available.twodfan_id, false);
  // No upstream detail → nothing ticked.
  assert.equal(Object.values(availableFieldSelection(null)).filter(Boolean).length, 0);
});

test('missing-only fills blanks and keeps existing values; overwrite-all ticks everything available', () => {
  const existing = { title: '已有标题', original_title: '', developer: '已有开发', release_date: null, rating: 0, description: '  ', tags: '已有 1 个标签' };
  const missing = missingOnlySelection(detail, existing);
  assert.equal(missing.title, false);
  assert.equal(missing.original_title, true);
  assert.equal(missing.developer, false);
  assert.equal(missing.release_date, true);
  // A zero rating is a real value, not an empty field.
  assert.equal(missing.rating, false);
  // Whitespace-only text is empty.
  assert.equal(missing.description, true);
  // Existing tags are kept; the upstream tag list is not merged over them.
  assert.equal(missing.tags, false);
  // Identifiers with no local value yet are missing.
  assert.equal(missing.vndb_id, true);
  // Fields the upstream lacks are never ticked.
  assert.equal(missing.bangumi_id, false);

  const all = overwriteAllSelection(detail);
  assert.equal(all.title, true);
  assert.equal(all.developer, true);
  assert.equal(all.rating, true);
  assert.equal(all.description, true);
  assert.equal(all.tags, true);
  assert.deepEqual(all, availableFieldSelection(detail));
  // Without a current record every available field is "missing".
  assert.deepEqual(missingOnlySelection(detail, null), availableFieldSelection(detail));
});
