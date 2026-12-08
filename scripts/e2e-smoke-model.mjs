#!/usr/bin/env node
/**
 * Pure logic behind `scripts/e2e-smoke.mjs`.
 *
 * Why split: the smoke runner needs a live Tauri WebView and an open debug
 * port, neither of which a unit test can provide. Everything that decides
 * *what* to check, *how to judge* a result and *how to phrase* the report lives
 * here instead, so a regression in the case list, the payload validators or the
 * error de-duplication is caught by `node --test` with no app running.
 *
 * Nothing in this file touches the network, the filesystem or the DOM. The
 * functions that build page scripts only return strings; the runner sends them.
 */

/** WebView2's default remote-debugging port; `--port` overrides it. */
export const DEFAULT_PORT = "9222";

/**
 * Top-level routes from `src/App.tsx`. `/folders` renders the library page in
 * folder mode and `/library/:id` needs a game id, so neither is a fair smoke
 * target when the user's library may be empty.
 */
export const ROUTES = [
  "/home",
  "/library",
  "/tags",
  "/tools",
  "/friends",
  "/settings",
  "/insights",
  "/player",
];

/**
 * Unique to `src/components/ui/error-boundary.tsx`. Matching on the heading
 * instead ("出错了") would also match ordinary copy elsewhere in the app.
 */
export const ERROR_BOUNDARY_MARKER = "界面没有渲染出来";

/** A route that still shows the Suspense fallback after this long is stuck. */
export const ROUTE_SETTLE_TIMEOUT_MS = 10_000;

/** The shell mounts behind a splash screen; give a cold dev build time. */
export const SHELL_TIMEOUT_MS = 15_000;

/** Read-only commands answer from SQLite, but a blocked pool must not hang the run. */
export const IPC_TIMEOUT_MS = 10_000;

/** Upper bound on collected errors, so one error loop cannot flood the report. */
const MAX_COLLECTED_ERRORS = 50;

/** Truncation for stacks: the first frame is what identifies the failure. */
const MAX_STACK_CHARS = 400;

/* ------------------------------------------------------------------ args -- */

function isValidPort(value) {
  return typeof value === "string" && /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535;
}

/**
 * Parse the runner's CLI.
 *
 * Returns errors instead of throwing so the runner can print every problem at
 * once and exit with a usage code, rather than dying on the first bad flag.
 */
export function parseArgs(argv = []) {
  const result = { port: DEFAULT_PORT, help: false, errors: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      result.help = true;
    } else if (arg === "--port") {
      const value = argv[index + 1];
      if (value === undefined) result.errors.push("--port 后面需要一个端口号");
      else if (!isValidPort(value)) result.errors.push(`端口号不合法：${value}`);
      else result.port = value;
      index += 1;
    } else if (arg.startsWith("--port=")) {
      const value = arg.slice("--port=".length);
      if (!isValidPort(value)) result.errors.push(`端口号不合法：${value}`);
      else result.port = value;
    } else {
      result.errors.push(`未知参数：${arg}`);
    }
  }
  return result;
}

/** The one message a user needs when the debug port is not listening. */
export function connectHint(port) {
  return [
    `连不上 WebView2 调试端口 http://127.0.0.1:${port}。`,
    `请先设置 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=${port} 再启动开发版：`,
    "",
    `  $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=${port}'`,
    "  pnpm tauri dev",
    "",
    "等应用窗口出现后重新运行：node scripts/e2e-smoke.mjs",
  ].join("\n");
}

/** Usage text for `--help`. */
export function usage() {
  return [
    "用法：node scripts/e2e-smoke.mjs [--port 9222]",
    "",
    "在已开启 WebView2 远程调试的开发版上跑一遍端到端冒烟用例。",
    "退出码：0 全部通过，1 有用例失败，2 参数错误。",
  ].join("\n");
}

/* ----------------------------------------------------------------- cases -- */

/**
 * The case list, in execution order.
 *
 * `errors` runs last on purpose: it asserts that nothing collected during the
 * whole session — IPC probes and every route visit — produced an uncaught error.
 */
export function buildCases() {
  return [
    { id: "shell", name: "页面已加载（存在 main / #root）" },
    { id: "tauri", name: "运行在 Tauri WebView 内（__TAURI_INTERNALS__ 可用）" },
    { id: "ipc-settings", name: "IPC settings_get_all 返回合法结构" },
    { id: "ipc-stats", name: "IPC games_stats 返回合法结构" },
    ...ROUTES.map((route) => ({ id: `route:${route}`, name: `路由 ${route} 可渲染` })),
    { id: "errors", name: "页面级 JS 错误为零" },
  ];
}

/* -------------------------------------------------------------- judging -- */

/** Fold per-case results into the counters the exit code and summary need. */
export function aggregate(results = []) {
  const total = results.length;
  const passed = results.filter((result) => result.ok).length;
  return { total, passed, failed: total - passed };
}

/** The single line a CI log or a human skims for. */
export function formatSummary(results = []) {
  const { passed, failed } = aggregate(results);
  return `${passed} passed / ${failed} failed`;
}

/**
 * Render the whole report: one line per case, the failure digest, the summary.
 *
 * The digest repeats reasons that already appear inline; that is deliberate —
 * the inline form is read while scrolling, the digest is what survives when the
 * output is copied into a ticket.
 */
export function renderReport(results = []) {
  const lines = [];
  for (const result of results) {
    if (result.ok) {
      lines.push(`✔ ${result.name}${result.note ? ` (${result.note})` : ""}`);
    } else {
      lines.push(`✘ ${result.name} — ${result.detail || "失败"}`);
    }
  }

  const failed = results.filter((result) => !result.ok);
  if (failed.length > 0) {
    lines.push("");
    lines.push("失败详情：");
    for (const result of failed) lines.push(`  - ${result.name}：${result.detail || "失败"}`);
  }

  lines.push("");
  lines.push(formatSummary(results));
  return lines.join("\n");
}

/* -------------------------------------------------------- error shaping -- */

/** Collapse whitespace so one error occupies one report line. */
function singleLine(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

/**
 * Turn one raw event from the page into a stable record.
 *
 * The page collector already sends `{kind, message, source, line, column,
 * stack}`, but `unhandledrejection` can carry anything as its reason — a
 * string, an Error, a plain object, `undefined` — so every field is coerced
 * here rather than trusting the page.
 */
export function normalizeError(entry) {
  const source = entry && typeof entry === "object" ? entry : {};
  const kind = source.kind === "rejection" ? "rejection" : "error";

  let message = source.message;
  if (message === undefined || message === null || message === "") {
    message = source.reason === undefined || source.reason === null ? "未知错误" : source.reason;
  }
  const text = singleLine(message) || "未知错误";

  const stack = typeof source.stack === "string" && source.stack.trim()
    ? source.stack.trim().slice(0, MAX_STACK_CHARS)
    : "";

  return {
    kind,
    message: text,
    source: typeof source.source === "string" ? source.source : "",
    line: Number.isFinite(source.line) ? source.line : 0,
    column: Number.isFinite(source.column) ? source.column : 0,
    stack,
  };
}

/**
 * Merge repeats and keep first-seen order.
 *
 * A broken component usually throws once per route visit, so without this the
 * report would show the same failure eight times and hide the second, different
 * one.
 */
export function dedupeErrors(entries = []) {
  const seen = new Map();
  for (const entry of entries) {
    const normalized = normalizeError(entry);
    const key = [normalized.kind, normalized.message, normalized.source, normalized.line].join("|");
    const existing = seen.get(key);
    if (existing) existing.count += 1;
    else seen.set(key, { ...normalized, count: 1 });
  }
  return [...seen.values()];
}

/** `[rejection] boom (app.js:12) ×3` — enough to grep for without the stack. */
export function formatErrorEntry(entry) {
  const location = entry.source ? ` (${entry.source}${entry.line ? `:${entry.line}` : ""})` : "";
  const count = entry.count > 1 ? ` ×${entry.count}` : "";
  return `[${entry.kind}] ${entry.message}${location}${count}`;
}

/** Inline reason for the `errors` case, capped so one bad route cannot flood it. */
export function formatErrorDetail(entries = [], limit = 3) {
  const deduped = dedupeErrors(entries);
  if (deduped.length === 0) return "未发现页面级 JS 错误";
  const shown = deduped.slice(0, limit).map(formatErrorEntry).join("；");
  const rest = deduped.length - Math.min(limit, deduped.length);
  return `${deduped.length} 个页面级 JS 错误：${shown}${rest > 0 ? `；另有 ${rest} 个` : ""}`;
}

/* --------------------------------------------------------- IPC payloads -- */

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * `settings_get_all` returns `Vec<Setting>` = `[{ key, value }]`, camelCase, and
 * an empty array is the normal state on a fresh install — which is exactly why
 * this validator checks shape, never content.
 */
export function checkSettingsPayload(value) {
  if (!Array.isArray(value)) return { ok: false, detail: `期望数组，实际是 ${typeof value}` };
  for (let index = 0; index < value.length; index += 1) {
    const row = value[index];
    if (!isPlainObject(row)) return { ok: false, detail: `第 ${index} 项不是对象` };
    if (typeof row.key !== "string") return { ok: false, detail: `第 ${index} 项缺少字符串 key` };
    if (row.value !== null && typeof row.value !== "string") {
      return { ok: false, detail: `第 ${index} 项的 value 既不是字符串也不是 null` };
    }
  }
  return { ok: true, detail: `${value.length} 项设置` };
}

/**
 * `games_stats` returns `{ total, favorite, playTimeSeconds, byStatus }` with
 * `byStatus` serialised from `Vec<(String, i64)>` as pairs. All zeroes is valid.
 */
export function checkStatsPayload(value) {
  if (!isPlainObject(value)) return { ok: false, detail: `期望对象，实际是 ${Array.isArray(value) ? "数组" : typeof value}` };
  for (const field of ["total", "favorite", "playTimeSeconds"]) {
    if (typeof value[field] !== "number" || !Number.isFinite(value[field]) || value[field] < 0) {
      return { ok: false, detail: `${field} 不是非负数字` };
    }
  }
  if (!Array.isArray(value.byStatus)) return { ok: false, detail: "byStatus 不是数组" };
  for (let index = 0; index < value.byStatus.length; index += 1) {
    const pair = value.byStatus[index];
    if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== "string" || typeof pair[1] !== "number") {
      return { ok: false, detail: `byStatus[${index}] 不是 [状态, 数量] 组合` };
    }
  }
  return { ok: true, detail: `${value.total} 部游戏` };
}

/**
 * Judge one route visit.
 *
 * `runId` is stamped into the page before navigation: if it comes back changed
 * the document reloaded, which silently discards the collected errors and would
 * otherwise make a real navigation bug look like a clean run.
 */
export function checkRouteResult(route, result, runId) {
  if (!isPlainObject(result)) return { ok: false, detail: "页面没有返回结果" };
  if (runId !== undefined && result.runId !== runId) {
    return { ok: false, detail: "导航触发了整页刷新，错误收集失效" };
  }
  if (!result.hasMain) return { ok: false, detail: "找不到 <main> 容器" };
  if (result.pathname !== route) return { ok: false, detail: `路径停在 ${result.pathname || "(空)"}，不是 ${route}` };
  if (result.boundary) return { ok: false, detail: "命中了 React 错误边界" };
  if (result.loading) return { ok: false, detail: `超过 ${ROUTE_SETTLE_TIMEOUT_MS}ms 仍停在加载态` };
  if (!result.textLength) return { ok: false, detail: "页面正文为空" };
  return { ok: true, detail: `正文 ${result.textLength} 字，${result.elapsedMs}ms` };
}

/* -------------------------------------------------------- page scripts -- */

/**
 * Install the error collectors and stamp the run id.
 *
 * Bubble phase, not capture: resource failures (a missing cover image) fire on
 * the element and would otherwise be counted as page-level errors. Guarded by a
 * flag so a second call does not stack duplicate listeners.
 */
export function buildErrorProbeScript(runId) {
  return `(() => {
    const key = "__e2eErrors";
    if (!Array.isArray(window[key])) window[key] = [];
    if (!window.__e2eListening) {
      window.addEventListener("error", (event) => {
        window[key].push({
          kind: "error",
          message: event.message || (event.error && event.error.message) || "unknown error",
          source: event.filename || "",
          line: event.lineno || 0,
          column: event.colno || 0,
          stack: event.error && event.error.stack ? String(event.error.stack) : "",
        });
      });
      window.addEventListener("unhandledrejection", (event) => {
        const reason = event.reason;
        window[key].push({
          kind: "rejection",
          message: reason && reason.message ? String(reason.message) : String(reason),
          source: "",
          line: 0,
          column: 0,
          stack: reason && reason.stack ? String(reason.stack) : "",
        });
      });
      window.__e2eListening = true;
    }
    window.__e2eRunId = ${JSON.stringify(runId)};
    return { installed: true, collected: window[key].length };
  })()`;
}

/** Wait for React to mount `main`, then describe the shell. */
export function buildShellProbeScript(runId, timeoutMs = SHELL_TIMEOUT_MS) {
  return `(async () => {
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const deadline = performance.now() + ${timeoutMs};
    while (performance.now() < deadline && !document.querySelector("main")) await sleep(50);
    const internals = window.__TAURI_INTERNALS__;
    return {
      runId: window.__e2eRunId ?? null,
      hasRoot: !!document.querySelector("main, #root"),
      hasMain: !!document.querySelector("main"),
      tauri: !!internals && typeof internals.invoke === "function",
      title: document.title || "",
      url: location.href,
      readyState: document.readyState,
      startupSplash: !!document.getElementById("startup-splash"),
    };
  })()`;
}

/**
 * Call one read-only command and return its resolved value.
 *
 * Failures come back as data instead of rejecting the CDP evaluate, so a broken
 * command reads as a failed case with the Rust error text rather than as a
 * crashed runner.
 */
export function buildIpcProbeScript(command, timeoutMs = IPC_TIMEOUT_MS) {
  return `(async () => {
    try {
      const value = await Promise.race([
        window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)}, {}, undefined),
        new Promise((_, reject) => setTimeout(() => reject(new Error("IPC 调用超时")), ${timeoutMs})),
      ]);
      return { ok: true, value };
    } catch (cause) {
      return { ok: false, detail: String((cause && cause.message) || cause) };
    }
  })()`;
}

/**
 * Navigate to `route` and wait until the routed page has painted.
 *
 * Clicking the sidebar link exercises the real navigation path (NavLink →
 * router navigate). Two things can stop that click from doing anything: the
 * splash screen leaves `#root` inert, and a missing handler would let the
 * anchor navigate for real. Both are covered — the click is skipped while the
 * root is inert, and if the pathname did not change we push the history entry
 * ourselves and dispatch `popstate`, which is exactly what the router listens
 * for (`@remix-run/router` → `handlePop`).
 */
export function buildNavigateScript(route, timeoutMs = ROUTE_SETTLE_TIMEOUT_MS) {
  return `(async () => {
    const route = ${JSON.stringify(route)};
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const deadline = performance.now() + ${timeoutMs};
    const started = performance.now();

    while (performance.now() < deadline) {
      const root = document.getElementById("root");
      if (root && !root.inert && !document.getElementById("startup-splash")) break;
      await sleep(50);
    }

    const link = document.querySelector('nav a[href="' + route + '"]');
    if (link) {
      link.click();
      await sleep(120);
    }
    if (location.pathname !== route) {
      history.pushState({}, "", route);
      window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
    }

    let loading = true;
    while (performance.now() < deadline) {
      await sleep(50);
      const main = document.querySelector("main");
      if (!main) continue;
      loading = !!main.querySelector("[data-route-loading]");
      if (!loading && main.innerText.trim().length > 0) break;
    }

    const main = document.querySelector("main");
    const text = (main ? main.innerText : "").replace(/\\s+/g, " ").trim();
    return {
      runId: window.__e2eRunId ?? null,
      pathname: location.pathname,
      hasMain: !!main,
      loading: !!main && !!main.querySelector("[data-route-loading]"),
      textLength: text.length,
      preview: text.slice(0, 120),
      boundary: text.includes(${JSON.stringify(ERROR_BOUNDARY_MARKER)}),
      elapsedMs: Math.round(performance.now() - started),
    };
  })()`;
}

/** Read back everything the collectors saw, plus the run id. */
export function buildErrorReadScript() {
  return `(() => {
    const errors = Array.isArray(window.__e2eErrors) ? window.__e2eErrors.slice(0, ${MAX_COLLECTED_ERRORS}) : [];
    return { runId: window.__e2eRunId ?? null, errors };
  })()`;
}
