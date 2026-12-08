import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_PORT,
  ROUTES,
  aggregate,
  buildCases,
  buildErrorProbeScript,
  buildErrorReadScript,
  buildIpcProbeScript,
  buildNavigateScript,
  buildShellProbeScript,
  checkRouteResult,
  checkSettingsPayload,
  checkStatsPayload,
  connectHint,
  dedupeErrors,
  formatErrorDetail,
  formatErrorEntry,
  formatSummary,
  normalizeError,
  parseArgs,
  renderReport,
  usage,
} from "../scripts/e2e-smoke-model.mjs";

/* ------------------------------------------------------------------ args -- */

test("no flags means the WebView2 default port", () => {
  const parsed = parseArgs([]);
  assert.equal(parsed.port, DEFAULT_PORT);
  assert.equal(parsed.port, "9222");
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.help, false);
});

test("--port accepts both spellings", () => {
  assert.equal(parseArgs(["--port", "9333"]).port, "9333");
  assert.equal(parseArgs(["--port=9333"]).port, "9333");
});

test("a bad port is reported, not silently ignored", () => {
  for (const value of ["", "0", "65536", "abc", "-1", "92 22"]) {
    assert.equal(parseArgs(["--port", value]).errors.length, 1, `port ${value} should be rejected`);
  }
  assert.equal(parseArgs(["--port"]).errors.length, 1);
});

test("unknown flags are collected rather than thrown", () => {
  const parsed = parseArgs(["--verbose", "--port", "9222"]);
  assert.equal(parsed.port, "9222");
  assert.equal(parsed.errors.length, 1);
  assert.match(parsed.errors[0], /--verbose/);
});

test("--help wins over nothing and stays out of the port", () => {
  assert.equal(parseArgs(["--help"]).help, true);
  assert.equal(parseArgs(["-h"]).help, true);
});

test("the connect hint names the exact environment variable and port", () => {
  const hint = connectHint("9222");
  assert.match(hint, /WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS/);
  assert.match(hint, /--remote-debugging-port=9222/);
  assert.match(hint, /node scripts\/e2e-smoke\.mjs/);
});

test("the connect hint follows a custom port", () => {
  assert.match(connectHint("9333"), /--remote-debugging-port=9333/);
});

test("usage documents the exit codes", () => {
  const text = usage();
  assert.match(text, /--port/);
  assert.match(text, /退出码/);
});

/* ----------------------------------------------------------------- cases -- */

test("every top-level route from App.tsx is covered exactly once", () => {
  const ids = buildCases().map((item) => item.id);
  for (const route of ["/home", "/library", "/tags", "/tools", "/friends", "/settings", "/insights", "/player"]) {
    assert.equal(ids.filter((id) => id === `route:${route}`).length, 1, `${route} missing`);
  }
  assert.equal(new Set(ids).size, ids.length, "case ids must be unique");
});

test("routes needing a game id are not in the list", () => {
  assert.equal(ROUTES.includes("/library/12"), false);
  assert.equal(ROUTES.includes("/folders"), false);
});

test("the error assertion runs last so it sees every route", () => {
  const ids = buildCases().map((item) => item.id);
  assert.equal(ids.at(-1), "errors");
  assert.equal(ids[0], "shell");
});

/* -------------------------------------------------------------- aggregate -- */

test("counters add up and failures are not hidden", () => {
  const results = [
    { ok: true, name: "a" },
    { ok: false, name: "b", detail: "boom" },
    { ok: true, name: "c" },
  ];
  assert.deepEqual(aggregate(results), { total: 3, passed: 2, failed: 1 });
  assert.equal(formatSummary(results), "2 passed / 1 failed");
});

test("an empty run reports zeroes instead of NaN", () => {
  assert.deepEqual(aggregate([]), { total: 0, passed: 0, failed: 0 });
  assert.equal(formatSummary([]), "0 passed / 0 failed");
});

test("the report shows one line per case plus a digest", () => {
  const text = renderReport([
    { ok: true, name: "页面已加载", note: "complete" },
    { ok: false, name: "路由 /tags 可渲染", detail: "命中了 React 错误边界" },
  ]);
  assert.match(text, /^✔ 页面已加载 \(complete\)$/m);
  assert.match(text, /^✘ 路由 \/tags 可渲染 — 命中了 React 错误边界$/m);
  assert.match(text, /失败详情：/);
  assert.match(text, /1 passed \/ 1 failed$/);
});

test("a clean run prints no failure digest", () => {
  const text = renderReport([{ ok: true, name: "a" }]);
  assert.equal(text.includes("失败详情"), false);
});

/* ------------------------------------------------------------ error shape -- */

test("an Error is reduced to a single line with its stack kept", () => {
  const normalized = normalizeError({
    kind: "error",
    message: "Cannot read properties of undefined",
    source: "http://127.0.0.1:1420/src/x.tsx",
    line: 12,
    column: 4,
    stack: "Error: boom\n    at Foo\n    at Bar",
  });
  assert.equal(normalized.message, "Cannot read properties of undefined");
  assert.equal(normalized.line, 12);
  assert.equal(normalized.kind, "error");
  assert.match(normalized.stack, /at Foo/);
});

test("multi-line messages collapse to one report line", () => {
  assert.equal(normalizeError({ message: "a\n  b\tc" }).message, "a b c");
});

test("a rejection carrying a bare string still produces a message", () => {
  const normalized = normalizeError({ kind: "rejection", reason: "network down" });
  assert.equal(normalized.kind, "rejection");
  assert.equal(normalized.message, "network down");
});

test("an empty rejection says so instead of printing undefined", () => {
  assert.equal(normalizeError({ kind: "rejection" }).message, "未知错误");
  assert.equal(normalizeError(null).message, "未知错误");
});

test("an overlong stack is truncated but not dropped", () => {
  const normalized = normalizeError({ message: "boom", stack: "x".repeat(5000) });
  assert.equal(normalized.stack.length, 400);
});

test("repeats of the same error collapse into one entry with a count", () => {
  const entries = [
    { message: "boom", source: "app.js", line: 3 },
    { message: "boom", source: "app.js", line: 3 },
    { message: "other", source: "app.js", line: 9 },
  ];
  const deduped = dedupeErrors(entries);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].count, 2);
  assert.equal(deduped[0].message, "boom");
  assert.equal(deduped[1].count, 1);
});

test("the same message from different lines stays two entries", () => {
  const deduped = dedupeErrors([
    { message: "boom", line: 1 },
    { message: "boom", line: 2 },
  ]);
  assert.equal(deduped.length, 2);
});

test("first-seen order is preserved", () => {
  const deduped = dedupeErrors([{ message: "z" }, { message: "a" }]);
  assert.deepEqual(deduped.map((entry) => entry.message), ["z", "a"]);
});

test("a formatted entry carries the kind, location and repeat count", () => {
  const line = formatErrorEntry({ kind: "rejection", message: "boom", source: "app.js", line: 7, count: 3 });
  assert.equal(line, "[rejection] boom (app.js:7) ×3");
  assert.equal(formatErrorEntry({ kind: "error", message: "boom", count: 1 }), "[error] boom");
});

test("the error detail is capped so one bad route cannot flood it", () => {
  const entries = Array.from({ length: 5 }, (_, index) => ({ message: `err${index}` }));
  const detail = formatErrorDetail(entries, 2);
  assert.match(detail, /5 个页面级 JS 错误/);
  assert.match(detail, /err0/);
  assert.match(detail, /err1/);
  assert.equal(detail.includes("err2"), false);
  assert.match(detail, /另有 3 个/);
});

test("no errors reads as a pass reason", () => {
  assert.equal(formatErrorDetail([]), "未发现页面级 JS 错误");
});

/* ------------------------------------------------------------------- IPC -- */

test("settings_get_all accepts an empty library", () => {
  assert.deepEqual(checkSettingsPayload([]), { ok: true, detail: "0 项设置" });
});

test("settings_get_all accepts rows with a null value", () => {
  assert.equal(checkSettingsPayload([{ key: "theme", value: null }, { key: "lang", value: "zh" }]).ok, true);
});

test("settings_get_all rejects a wrong shape", () => {
  assert.equal(checkSettingsPayload(null).ok, false);
  assert.equal(checkSettingsPayload({ key: "x" }).ok, false);
  assert.equal(checkSettingsPayload([{ value: "x" }]).ok, false);
  assert.equal(checkSettingsPayload([{ key: "x", value: 1 }]).ok, false);
});

test("games_stats accepts all zeroes", () => {
  const verdict = checkStatsPayload({ total: 0, favorite: 0, playTimeSeconds: 0, byStatus: [] });
  assert.equal(verdict.ok, true);
  assert.equal(verdict.detail, "0 部游戏");
});

test("games_stats accepts populated counters", () => {
  const verdict = checkStatsPayload({
    total: 12,
    favorite: 3,
    playTimeSeconds: 90_000,
    byStatus: [["finished", 4], ["playing", 8]],
  });
  assert.equal(verdict.ok, true);
});

test("games_stats rejects missing, negative or malformed fields", () => {
  assert.equal(checkStatsPayload({}).ok, false);
  assert.equal(checkStatsPayload({ total: -1, favorite: 0, playTimeSeconds: 0, byStatus: [] }).ok, false);
  assert.equal(checkStatsPayload({ total: "1", favorite: 0, playTimeSeconds: 0, byStatus: [] }).ok, false);
  assert.equal(checkStatsPayload({ total: 1, favorite: 0, playTimeSeconds: 0, byStatus: [["a"]] }).ok, false);
  assert.equal(checkStatsPayload([]).ok, false);
});

/* ----------------------------------------------------------------- routes -- */

test("a settled route passes", () => {
  const verdict = checkRouteResult("/tags", {
    runId: "r1",
    pathname: "/tags",
    hasMain: true,
    loading: false,
    textLength: 240,
    boundary: false,
    elapsedMs: 310,
  }, "r1");
  assert.equal(verdict.ok, true);
});

test("a route that hit the error boundary fails", () => {
  const verdict = checkRouteResult("/tools", {
    runId: "r1", pathname: "/tools", hasMain: true, loading: false, textLength: 90, boundary: true,
  }, "r1");
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /错误边界/);
});

test("a route stuck on the loading placeholder fails", () => {
  const verdict = checkRouteResult("/friends", {
    runId: "r1", pathname: "/friends", hasMain: true, loading: true, textLength: 4, boundary: false,
  }, "r1");
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /加载态/);
});

test("a route that silently stayed on the old path fails", () => {
  const verdict = checkRouteResult("/settings", {
    runId: "r1", pathname: "/home", hasMain: true, loading: false, textLength: 100, boundary: false,
  }, "r1");
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /\/home/);
});

test("a full page reload is caught by the run id", () => {
  const verdict = checkRouteResult("/player", {
    runId: "other", pathname: "/player", hasMain: true, loading: false, textLength: 100, boundary: false,
  }, "r1");
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /刷新/);
});

test("an empty page body fails even without a boundary", () => {
  const verdict = checkRouteResult("/insights", {
    runId: "r1", pathname: "/insights", hasMain: true, loading: false, textLength: 0, boundary: false,
  }, "r1");
  assert.equal(verdict.ok, false);
  assert.match(verdict.detail, /正文为空/);
});

test("a missing evaluate result fails instead of throwing", () => {
  assert.equal(checkRouteResult("/home", undefined, "r1").ok, false);
});

/* ---------------------------------------------------------- page scripts -- */

/** The scripts are shipped as source text, so a syntax error ships silently. */
function assertParses(expression) {
  assert.doesNotThrow(() => new Function(`return ${expression}`), "generated script must parse");
}

test("every generated script parses as a JS expression", () => {
  assertParses(buildErrorProbeScript("run-1"));
  assertParses(buildShellProbeScript("run-1", 1000));
  assertParses(buildIpcProbeScript("settings_get_all", 1000));
  assertParses(buildNavigateScript("/library", 1000));
  assertParses(buildErrorReadScript());
});

test("the error probe is idempotent and stamps the run id", () => {
  const script = buildErrorProbeScript("run-42");
  assert.match(script, /__e2eListening/);
  assert.match(script, /unhandledrejection/);
  assert.match(script, /addEventListener\("error"/);
  assert.match(script, /"run-42"/);
});

test("the ipc probe forwards the command name as a literal", () => {
  assert.match(buildIpcProbeScript("games_stats", 1000), /invoke\("games_stats"/);
});

test("the navigate script targets the requested route and the real router channel", () => {
  const script = buildNavigateScript("/friends", 1000);
  assert.match(script, /"\/friends"/);
  assert.match(script, /history\.pushState/);
  assert.match(script, /PopStateEvent\("popstate"/);
  assert.match(script, /data-route-loading/);
  assert.match(script, /界面没有渲染出来/);
});

test("the navigate script waits for the splash screen to release the root", () => {
  const script = buildNavigateScript("/home", 1000);
  assert.match(script, /inert/);
  assert.match(script, /startup-splash/);
});

test("the read script caps how much it pulls back", () => {
  assert.match(buildErrorReadScript(), /slice\(0, 50\)/);
});

test("the shell probe reports whether it runs inside Tauri", () => {
  const script = buildShellProbeScript("run-1", 1000);
  assert.match(script, /__TAURI_INTERNALS__/);
  assert.match(script, /hasRoot/);
});

test("timeouts are inlined as numbers, not left as bare identifiers", () => {
  assert.match(buildShellProbeScript("r", 1234), /1234/);
  assert.match(buildNavigateScript("/home", 4321), /4321/);
  assert.match(buildIpcProbeScript("x", 777), /777/);
});
