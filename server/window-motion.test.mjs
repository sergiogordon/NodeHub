import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { collapsedTransform } from "../src/lib/window-motion.ts";

const box = { left: 496, top: 190, width: 448, height: 520 };

test("a floating window collapses onto the center of the control that opened it", () => {
  assert.equal(collapsedTransform(box, { left: 340, top: 420, width: 314, height: 46 }), "translate(-223px, -7px) scale(0.701)");
});

test("the collapsed size stays legible for a tiny control and smaller than the window for a wide one", () => {
  assert.match(collapsedTransform(box, { left: 1400, top: 160, width: 12, height: 12 }), /scale\(0\.28\)$/);
  assert.match(collapsedTransform(box, { left: 0, top: 400, width: 1400, height: 46 }), /scale\(0\.72\)$/);
});

test("without a visible origin, or before layout, it settles in place", () => {
  assert.equal(collapsedTransform(box, null), "translateY(8px) scale(0.96)");
  assert.equal(collapsedTransform({ ...box, width: 0 }, box), "translateY(8px) scale(0.96)");
});

test("the license card is a centered modal dialog, not a corner drawer", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const card = readFileSync(new URL("../src/components/license-inspector.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(css + card, /license-inspector-drawer/);
  const rule = /\.license-inspector\[open\] \{[^}]*\}/.exec(css)?.[0] ?? "";
  assert.match(rule, /inset: 0;/);
  assert.match(rule, /margin: auto;/);
  assert.match(card, /<dialog ref=\{panel\}/);
  assert.match(card, /useWindowMotion\(panel/);
});

test("motion is skipped on request and never holds up closing", () => {
  const source = readFileSync(new URL("../src/lib/window-motion.ts", import.meta.url), "utf8");
  assert.match(source, /prefers-reduced-motion: reduce/);
  assert.match(source, /window\.setTimeout\(finish/);
  assert.match(source, /layer\.inert = true/);
});
