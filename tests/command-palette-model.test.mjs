import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * palette-model.ts 里用了 `@/lib/pinyin-search` 别名，Node 不认，
 * 先用仓库自带的 esbuild 打成 CJS 再执行。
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
    contents: "export * from './src/features/search/palette-model';",
    resolveDir: root,
    loader: "ts",
  },
});

const loaded = { exports: {} };
new Function("module", "exports", "require", compiled.outputFiles[0].text)(loaded, loaded.exports, require);
const {
  PALETTE_PAGES,
  actionToPaletteItem,
  gameToPaletteItem,
  moveSelection,
  pageToPaletteItem,
  rankItems,
} = loaded.exports;

/** 造一条假条目，run 记录调用便于断言。 */
function item(id, label, kind = "game", hint) {
  const calls = [];
  return { id, label, kind, hint, run: () => calls.push(id), calls };
}

test("空查询返回前 limit 条，顺序不变", () => {
  const items = [item("a", "甲"), item("b", "乙"), item("c", "丙")];
  assert.deepEqual(rankItems(items, "", 2).map((entry) => entry.id), ["a", "b"]);
  assert.deepEqual(rankItems(items, "   ").map((entry) => entry.id), ["a", "b", "c"]);
});

test("前缀命中排在同为包含命中的条目之前", () => {
  const items = [item("x", "恋爱物语"), item("y", "夏日恋歌")];
  assert.deepEqual(rankItems(items, "恋").map((entry) => entry.id), ["x", "y"]);
});

test("不命中的条目不返回", () => {
  const items = [item("a", "恋与制作人"), item("b", "纯爱")];
  assert.deepEqual(rankItems(items, "zzz").map((entry) => entry.id), []);
});

test("拼音命中排在子串命中之后", () => {
  const items = [item("pinyin", "恋"), item("literal", "lian 学园")];
  assert.deepEqual(rankItems(items, "lian").map((entry) => entry.id), ["literal", "pinyin"]);
});

test("拼音首字母命中：lyzzr → 恋与制作人", () => {
  const items = [item("a", "恋与制作人"), item("b", "纯爱")];
  assert.deepEqual(rankItems(items, "lyzzr").map((entry) => entry.id), ["a"]);
});

test("同分时 action 优先于 page，page 优先于 game", () => {
  const items = [
    item("g", "游戏项", "game"),
    item("p", "页面项", "page"),
    item("a", "动作项", "action"),
  ];
  assert.deepEqual(rankItems(items, "项").map((entry) => entry.id), ["a", "p", "g"]);
});

test("同分同类型保持入参顺序（排序稳定）", () => {
  const items = [item("1", "恋A"), item("2", "恋B"), item("3", "恋C")];
  assert.deepEqual(rankItems(items, "恋").map((entry) => entry.id), ["1", "2", "3"]);
});

test("hint 也参与匹配", () => {
  const items = [item("a", "某某", "game", "Alicesoft")];
  assert.deepEqual(rankItems(items, "alice").map((entry) => entry.id), ["a"]);
});

test("limit 对非空查询同样生效", () => {
  const items = Array.from({ length: 30 }, (_, index) => item(String(index), `恋${index}`));
  assert.equal(rankItems(items, "恋", 5).length, 5);
});

test("大小写不敏感", () => {
  const items = [item("a", "AliceSoft")];
  assert.deepEqual(rankItems(items, "alicesoft").map((entry) => entry.id), ["a"]);
  assert.deepEqual(rankItems(items, "ALICE").map((entry) => entry.id), ["a"]);
});

test("moveSelection：向下移动并在末尾绕回开头", () => {
  assert.equal(moveSelection(0, 1, 3), 1);
  assert.equal(moveSelection(2, 1, 3), 0);
});

test("moveSelection：向上移动并在开头绕回末尾", () => {
  assert.equal(moveSelection(0, -1, 3), 2);
  assert.equal(moveSelection(1, -1, 3), 0);
});

test("moveSelection：空列表返回 -1", () => {
  assert.equal(moveSelection(0, 1, 0), -1);
  assert.equal(moveSelection(5, -1, 0), -1);
});

test("moveSelection：当前无选中时从两端进入", () => {
  assert.equal(moveSelection(-1, 1, 4), 0);
  assert.equal(moveSelection(-1, -1, 4), 3);
});

test("moveSelection：大幅跳跃也落在范围内", () => {
  assert.equal(moveSelection(0, 10, 3), 1);
  assert.equal(moveSelection(0, -10, 3), 2);
});

test("页面项固定九条，路径与路由一致（含文件夹页）", () => {
  assert.equal(PALETTE_PAGES.length, 9);
  assert.deepEqual(PALETTE_PAGES.map((page) => page.path), [
    "/home",
    "/library",
    "/folders",
    "/insights",
    "/player",
    "/tools",
    "/tags",
    "/friends",
    "/settings",
  ]);
});

test("pageToPaletteItem：run 触发 onNavigate(path)", () => {
  const visited = [];
  const entry = pageToPaletteItem({ path: "/library", label: "游戏库" }, (path) => visited.push(path));
  assert.equal(entry.kind, "page");
  assert.equal(entry.id, "page:/library");
  entry.run();
  assert.deepEqual(visited, ["/library"]);
});

test("gameToPaletteItem：run 触发 onOpenGame(id)", () => {
  const opened = [];
  const entry = gameToPaletteItem({ id: 7, title: "恋与制作人", developer: "叠纸" }, (id) => opened.push(id));
  assert.equal(entry.kind, "game");
  assert.equal(entry.id, "game:7");
  assert.equal(entry.hint, "叠纸");
  entry.run();
  assert.deepEqual(opened, [7]);
});

test("gameToPaletteItem：没有开发商时 hint 为 undefined", () => {
  const entry = gameToPaletteItem({ id: 1, title: "X", developer: "" }, () => {});
  assert.equal(entry.hint, undefined);
});

test("gameToPaletteItem：传入 onLaunchGame 时绑定 secondaryRun 与提示", () => {
  const launched = [];
  const entry = gameToPaletteItem(
    { id: 9, title: "千恋万花", developer: "柚子社" },
    () => {},
    (id) => launched.push(id),
  );
  assert.equal(entry.secondaryHint, "Shift+Enter 启动");
  assert.equal(typeof entry.secondaryRun, "function");
  entry.secondaryRun();
  assert.deepEqual(launched, [9]);
});

test("actionToPaletteItem 与 keywords 搜索支持", () => {
  const ran = [];
  const act = actionToPaletteItem({
    id: "action:backup",
    label: "立即备份",
    hint: "数据安全",
    keywords: "beifen snapshot",
    run: () => ran.push("ok"),
  });
  assert.equal(act.kind, "action");
  assert.deepEqual(rankItems([act], "snapshot").map((entry) => entry.id), ["action:backup"]);
  act.run();
  assert.deepEqual(ran, ["ok"]);
});

test("pageToPaletteItem 与 actionToPaletteItem 透传 shortcut 字段", () => {
  const page = pageToPaletteItem({ path: "/home", label: "首页" }, () => {}, "Alt+1");
  assert.equal(page.shortcut, "Alt+1");
  const action = actionToPaletteItem({
    id: "action:help",
    label: "快捷键一览",
    shortcut: "?",
    run: () => {},
  });
  assert.equal(action.shortcut, "?");
});
