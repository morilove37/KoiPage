import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createScrollStore,
  isDetailRoute,
  isSelfManagedScrollRoute,
  shouldRestoreRouteScroll,
} from "../src/lib/use-route-scroll.ts";

test("library and folders remain self-managed scroll routes", () => {
  assert.equal(isSelfManagedScrollRoute("/library"), true);
  assert.equal(isSelfManagedScrollRoute("/folders"), true);
  assert.equal(isSelfManagedScrollRoute("/library/42"), false);
  assert.equal(isSelfManagedScrollRoute("/insights"), false);
  assert.equal(isSelfManagedScrollRoute("/friends"), false);
  assert.equal(isSelfManagedScrollRoute("/friends/me"), false);
});

test("detail routes are detected accurately", () => {
  assert.equal(isDetailRoute("/library/12"), true);
  assert.equal(isDetailRoute("/friends/abc"), true);
  assert.equal(isDetailRoute("/friends/me"), true);
  assert.equal(isDetailRoute("/library"), false);
  assert.equal(isDetailRoute("/friends"), false);
  assert.equal(isDetailRoute("/insights"), false);
});

test("scroll restoration skips self-managed routes and resets detail pages on PUSH", () => {
  assert.equal(shouldRestoreRouteScroll("/library", "POP"), false);
  assert.equal(shouldRestoreRouteScroll("/folders", "PUSH"), false);
  assert.equal(shouldRestoreRouteScroll("/library/12", "PUSH"), false);
  assert.equal(shouldRestoreRouteScroll("/library/12", "REPLACE"), false);
  assert.equal(shouldRestoreRouteScroll("/library/12", "POP"), true);
  assert.equal(shouldRestoreRouteScroll("/friends/42", "PUSH"), false);
  assert.equal(shouldRestoreRouteScroll("/friends/42", "POP"), true);
  assert.equal(shouldRestoreRouteScroll("/insights", "PUSH"), true);
  assert.equal(shouldRestoreRouteScroll("/tags", "PUSH"), true);
  assert.equal(shouldRestoreRouteScroll("/home", "POP"), true);
  assert.equal(shouldRestoreRouteScroll("/settings", "PUSH", "#section-appearance"), false);
  assert.equal(shouldRestoreRouteScroll("/insights", "POP", "#insights-recap"), false);
});

test("scroll store keeps bounded LRU entries", () => {
  const store = createScrollStore(2);
  store.set("/a", { top: 10, left: 0 });
  store.set("/b", { top: 20, left: 0 });
  // Refresh /a so /b becomes oldest.
  store.set("/a", { top: 30, left: 0 });
  store.set("/c", { top: 40, left: 0 });
  assert.equal(store.size, 2);
  assert.equal(store.get("/b"), undefined);
  assert.deepEqual(store.get("/a"), { top: 30, left: 0 });
  assert.deepEqual(store.get("/c"), { top: 40, left: 0 });
  store.clear();
  assert.equal(store.size, 0);
});
