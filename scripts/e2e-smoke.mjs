#!/usr/bin/env node
/**
 * End-to-end smoke test against the running desktop app, over the WebView2
 * remote-debugging protocol.
 *
 * Why this exists: the 94 `tests/*.test.mjs` files only cover pure functions.
 * Nothing there proves the app actually mounts, that the router resolves every
 * page, or that `invoke()` reaches Rust — and those are exactly the failures
 * `tsc` and `cargo check` cannot see. A normal browser cannot stand in for this:
 * without `window.__TAURI_INTERNALS__` every `invoke()` throws, so the app under
 * test would not be the app that ships.
 *
 * Usage:
 *   $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9222'
 *   pnpm tauri dev
 *   node scripts/e2e-smoke.mjs [--port 9222]
 *
 * Exit codes: 0 all passed, 1 a case failed, 2 usage error.
 *
 * The judgement logic (case list, payload validators, error shaping, report
 * text) lives in `scripts/e2e-smoke-model.mjs` so it can be unit-tested without
 * a running app. This file only connects, evaluates and reports.
 */

import {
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
  formatErrorDetail,
  parseArgs,
  renderReport,
  usage,
} from "./e2e-smoke-model.mjs";

/** One evaluate round trip may include a route settle wait; stay well above it. */
const EVAL_TIMEOUT_MS = 60_000;

/** Discovering targets is a local HTTP call; a hung port must not stall the run. */
const DISCOVERY_TIMEOUT_MS = 5_000;

const args = parseArgs(process.argv.slice(2));

if (args.help) {
  console.log(usage());
  process.exit(0);
}

if (args.errors.length > 0) {
  for (const message of args.errors) console.error(message);
  console.error("");
  console.error(usage());
  process.exit(2);
}

const ENDPOINT = `http://127.0.0.1:${args.port}`;

/** A connection problem the user can act on, as opposed to a failed case. */
class ConnectError extends Error {}

/**
 * Find the app page target.
 *
 * WebView2 lists workers and iframes next to the real page, and only the page
 * has a `webSocketDebuggerUrl` that can evaluate in the document.
 */
async function findPageTarget() {
  let response;
  try {
    response = await fetch(`${ENDPOINT}/json/list`, {
      signal: AbortSignal.timeout(DISCOVERY_TIMEOUT_MS),
    });
  } catch {
    throw new ConnectError(`cannot reach ${ENDPOINT}`);
  }
  if (!response.ok) throw new ConnectError(`CDP returned HTTP ${response.status}`);

  const targets = await response.json();
  const page = targets.find(
    (target) => target.type === "page" && typeof target.webSocketDebuggerUrl === "string",
  );
  if (!page) {
    const seen = targets.map((target) => target.type).join(", ") || "nothing";
    throw new ConnectError(`no page target found (saw: ${seen})`);
  }
  return page;
}

/**
 * Run one `Runtime.evaluate` and resolve with its value.
 *
 * One socket per call: the WebView's target is long-lived and reconnecting is
 * cheap, whereas a shared socket would need request routing, reconnect logic
 * and a message queue to be correct.
 */
function evaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      socket.close();
      reject(new Error(`evaluate timed out after ${EVAL_TIMEOUT_MS}ms`));
    }, EVAL_TIMEOUT_MS);

    socket.addEventListener("open", () => {
      socket.send(
        JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: {
            expression,
            awaitPromise: true,
            returnByValue: true,
          },
        }),
      );
    });

    socket.addEventListener("message", (event) => {
      let payload;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if (payload.id !== 1) return; // console/network notifications share the socket

      clearTimeout(timer);
      socket.close();

      if (payload.error) {
        reject(new Error(`CDP error: ${JSON.stringify(payload.error)}`));
        return;
      }
      const result = payload.result;
      if (result?.exceptionDetails) {
        const details = result.exceptionDetails;
        reject(
          new Error(
            details.exception?.description ?? details.text ?? "uncaught exception in page",
          ),
        );
        return;
      }
      resolve(result?.result?.value);
    });

    socket.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error("WebSocket error talking to the WebView"));
    });
  });
}

/**
 * Evaluate and flatten a throw into `{ ok: false, detail }`.
 *
 * A thrown page expression is a failed case, not a crashed runner: the report
 * stays readable and the remaining cases still run.
 */
async function tryEvaluate(wsUrl, expression) {
  try {
    return { ok: true, value: await evaluate(wsUrl, expression) };
  } catch (error) {
    return { ok: false, detail: String(error?.message ?? error) };
  }
}

async function run() {
  const target = await findPageTarget();
  const wsUrl = target.webSocketDebuggerUrl;

  const results = [];
  const record = (id, name, verdict) => {
    results.push({ id, name, ok: verdict.ok, detail: verdict.ok ? "" : verdict.detail, note: verdict.ok ? verdict.detail : "" });
    return verdict.ok;
  };

  // A per-run id survives in the document only until it reloads, which is how a
  // navigation that falls back to a full page load is detected.
  const runId = `${Date.now().toString(36)}-${process.pid}`;
  const cases = buildCases();

  // Collectors go in first: the shell probe itself can trigger lazy chunk loads.
  const probe = await tryEvaluate(wsUrl, buildErrorProbeScript(runId));
  if (!probe.ok) throw new ConnectError(`could not install the error collector: ${probe.detail}`);

  const shellCase = cases.find((item) => item.id === "shell");
  const shell = await tryEvaluate(wsUrl, buildShellProbeScript(runId));
  if (!shell.ok) {
    record(shellCase.id, shellCase.name, { ok: false, detail: shell.detail });
  } else {
    const value = shell.value ?? {};
    record(shellCase.id, shellCase.name, value.hasRoot
      ? { ok: true, detail: value.readyState }
      : { ok: false, detail: `未找到 main/#root（URL: ${value.url || "未知"}）` });
  }

  const tauriCase = cases.find((item) => item.id === "tauri");
  const shellValue = shell.ok ? shell.value ?? {} : {};
  record(tauriCase.id, tauriCase.name, shellValue.tauri
    ? { ok: true, detail: "invoke 可用" }
    : { ok: false, detail: "window.__TAURI_INTERNALS__.invoke 不存在，页面可能跑在普通浏览器里" });

  // Read-only commands: they answer from SQLite, so they succeed on an empty
  // library too — which is the only state a smoke test can rely on.
  const ipcChecks = [
    { id: "ipc-settings", command: "settings_get_all", validate: checkSettingsPayload },
    { id: "ipc-stats", command: "games_stats", validate: checkStatsPayload },
  ];
  for (const check of ipcChecks) {
    const item = cases.find((entry) => entry.id === check.id);
    if (!shellValue.tauri) {
      record(item.id, item.name, { ok: false, detail: "跳过：IPC 通道不可用" });
      continue;
    }
    const response = await tryEvaluate(wsUrl, buildIpcProbeScript(check.command));
    if (!response.ok) {
      record(item.id, item.name, { ok: false, detail: response.detail });
      continue;
    }
    const value = response.value ?? {};
    if (!value.ok) {
      record(item.id, item.name, { ok: false, detail: `${check.command} 调用失败：${value.detail}` });
      continue;
    }
    record(item.id, item.name, check.validate(value.value));
  }

  for (const route of cases.filter((entry) => entry.id.startsWith("route:"))) {
    const path = route.id.slice("route:".length);
    const response = await tryEvaluate(wsUrl, buildNavigateScript(path));
    if (!response.ok) {
      record(route.id, route.name, { ok: false, detail: response.detail });
      continue;
    }
    record(route.id, route.name, checkRouteResult(path, response.value, runId));
  }

  // Leave the app on the page the user started from.
  await tryEvaluate(wsUrl, buildNavigateScript("/home"));

  const errorCase = cases.find((item) => item.id === "errors");
  const collected = await tryEvaluate(wsUrl, buildErrorReadScript());
  if (!collected.ok) {
    record(errorCase.id, errorCase.name, { ok: false, detail: collected.detail });
  } else {
    const payload = collected.value ?? {};
    const errors = Array.isArray(payload.errors) ? payload.errors : [];
    record(errorCase.id, errorCase.name, errors.length === 0
      ? { ok: true, detail: "0 条" }
      : { ok: false, detail: formatErrorDetail(errors) });
  }

  console.log(`冒烟测试 ${ENDPOINT} · ${target.title || target.url || "未命名页面"}`);
  console.log(renderReport(results));
  console.log("");
  return results.every((result) => result.ok) ? 0 : 1;
}

run()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    // Connection problems are expected when the debug port is closed, so they
    // get a readable instruction instead of a stack trace.
    if (error instanceof ConnectError) {
      console.error(connectHint(args.port));
      process.exitCode = 1;
      return;
    }
    console.error(`冒烟测试无法继续：${error?.message ?? error}`);
    process.exitCode = 1;
  });
