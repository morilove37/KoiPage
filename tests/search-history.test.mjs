import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * history.ts 走 `@/lib/db` 的 settings 读写，Node 不认识这个别名，
 * 所以先用仓库自带的 esbuild 打成一个 CJS 包再执行。
 * absWorkingDir 必须是仓库根，否则 `./src/...` 解析不到。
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
    contents: "export * from './src/features/search/history';",
    resolveDir: root,
    loader: "ts",
  },
});

const loaded = { exports: {} };
new Function("module", "exports", "require", compiled.outputFiles[0].text)(loaded, loaded.exports, require);
const {
  SEARCH_HISTORY_KEY,
  SEARCH_HISTORY_LIMIT,
  parseHistory,
  pushHistory,
  removeHistory,
} = loaded.exports;

test("key 与上限符合约定", () => {
  assert.equal(SEARCH_HISTORY_KEY, "koipage.library.search-history.v1");
  assert.equal(SEARCH_HISTORY_LIMIT, 12);
});

test("parseHistory：合法数组原样返回", () => {
  assert.deepEqual(parseHistory('["恋","纯爱"]'), ["恋", "纯爱"]);
});

test("parseHistory：非法 JSON 返回空数组", () => {
  assert.deepEqual(parseHistory("{not json"), []);
  assert.deepEqual(parseHistory(""), []);
  assert.deepEqual(parseHistory(null), []);
});

test("parseHistory：非数组 / 非字符串元素被剔除", () => {
  assert.deepEqual(parseHistory('{"a":1}'), []);
  assert.deepEqual(parseHistory('"恋"'), []);
  assert.deepEqual(parseHistory('[1,null,"恋",true]'), ["恋"]);
});

test("parseHistory：空串与纯空白被跳过，重复项去重", () => {
  assert.deepEqual(parseHistory('["","  ","恋","恋"]'), ["恋"]);
});

test("parseHistory：超过 12 条截断", () => {
  const raw = JSON.stringify(Array.from({ length: 20 }, (_, index) => `词${index}`));
  assert.equal(parseHistory(raw).length, 12);
  assert.equal(parseHistory(raw)[0], "词0");
});

test("pushHistory：最新的排最前", () => {
  assert.deepEqual(pushHistory(["a"], "b"), ["b", "a"]);
});

test("pushHistory：重复词提到最前而不是新增一条", () => {
  assert.deepEqual(pushHistory(["a", "b", "c"], "b"), ["b", "a", "c"]);
});

test("pushHistory：去重大小写不敏感，保留用户最新输入的写法", () => {
  assert.deepEqual(pushHistory(["Alice"], "alice"), ["alice"]);
});

test("pushHistory：空串 / 纯空白忽略，返回原列表副本", () => {
  const list = ["a"];
  assert.deepEqual(pushHistory(list, ""), ["a"]);
  assert.deepEqual(pushHistory(list, "   "), ["a"]);
  assert.notEqual(pushHistory(list, ""), list);
});

test("pushHistory：超过 12 条时挤掉最旧的", () => {
  let list = [];
  for (let index = 0; index < 15; index += 1) list = pushHistory(list, `词${index}`);
  assert.equal(list.length, 12);
  assert.equal(list[0], "词14");
  assert.equal(list.includes("词0"), false);
  assert.equal(list.includes("词3"), true);
});

test("pushHistory：超长输入被截断到 80 字", () => {
  const long = "字".repeat(120);
  assert.equal(pushHistory([], long)[0].length, 80);
});

test("pushHistory：不修改入参", () => {
  const list = ["a", "b"];
  pushHistory(list, "c");
  assert.deepEqual(list, ["a", "b"]);
});

test("removeHistory：删除指定项，大小写不敏感", () => {
  assert.deepEqual(removeHistory(["a", "B", "c"], "b"), ["a", "c"]);
  assert.deepEqual(removeHistory(["a"], "zzz"), ["a"]);
});
