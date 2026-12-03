import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import tailwindcss from "tailwindcss";

test("global motion styles ship their referenced keyframes", async () => {
  const from = fileURLToPath(new URL("../src/index.css", import.meta.url));
  const css = await readFile(from, "utf8");
  const { root } = await postcss([tailwindcss()]).process(css, { from });
  const frames = new Set();
  root.walkAtRules("keyframes", rule => frames.add(rule.params));
  const missing = new Set();
  root.walkDecls("animation", declaration => {
    // All application animation shorthands put the name first.
    const [name] = declaration.value.split(/\s+/);
    if (name !== "none" && !frames.has(name)) missing.add(name);
  });
  assert.deepEqual([...missing], []);
});
