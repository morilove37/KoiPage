import assert from "node:assert/strict";
import test from "node:test";

import {
  BACK_TO_TOP_THRESHOLD,
  scrollBehavior,
  shouldShowBackToTop,
} from "../src/lib/back-to-top.ts";

test("the button appears only after the list has been scrolled a screen or so", () => {
  assert.equal(BACK_TO_TOP_THRESHOLD, 600);
  assert.equal(shouldShowBackToTop(0), false);
  assert.equal(shouldShowBackToTop(599), false);
  assert.equal(shouldShowBackToTop(600), false);
  assert.equal(shouldShowBackToTop(601), true);
  assert.equal(shouldShowBackToTop(2048), true);
});

test("a custom threshold moves the trigger point", () => {
  assert.equal(shouldShowBackToTop(120, 100), true);
  assert.equal(shouldShowBackToTop(99, 100), false);
});

test("unmeasurable scroll positions never flash the button", () => {
  assert.equal(shouldShowBackToTop(Number.NaN), false);
  assert.equal(shouldShowBackToTop(Number.POSITIVE_INFINITY), false);
  assert.equal(shouldShowBackToTop(-40), false);
});

test("reduced motion jumps instead of animating", () => {
  assert.equal(scrollBehavior(true), "instant");
  assert.equal(scrollBehavior(false), "smooth");
});