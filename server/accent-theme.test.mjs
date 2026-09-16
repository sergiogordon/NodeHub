import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

const bundle = await build({
  stdin: { contents: "export * from './lib/accent.ts'; export * from './lib/accent-constants.ts';", loader: "ts", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node",
  format: "cjs",
  bundle: true,
  write: false,
  external: ["react", "react/jsx-runtime"],
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { ACCENT_PALETTE, DEFAULT_ACCENT, accentStorageKey, accentTokens, normalizeAccentHex, parseAccentInput, readAccentColor, writeAccentColor } = compiled.exports;

const componentBundle = await build({
  stdin: { contents: "export { AccentColorSettings } from './components/accent-color-settings.tsx';", loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node",
  format: "cjs",
  bundle: true,
  write: false,
  external: ["react", "react/jsx-runtime"],
  logLevel: "silent",
});
const componentModule = { exports: {} };
new Function("require", "module", "exports", componentBundle.outputFiles[0].text)(createRequire(import.meta.url), componentModule, componentModule.exports);

function rgb(hex) {
  return { r: Number.parseInt(hex.slice(1, 3), 16), g: Number.parseInt(hex.slice(3, 5), 16), b: Number.parseInt(hex.slice(5, 7), 16) };
}

test("accent input normalizes hex values and preset ids", () => {
  assert.equal(normalizeAccentHex(" #ABC "), "#aabbcc");
  assert.equal(normalizeAccentHex("not-a-color"), null);
  assert.equal(parseAccentInput("violet"), "#7c3aed");
  assert.equal(parseAccentInput("#7C3AED"), "#7c3aed");
  assert.equal(parseAccentInput("rgb(1, 2, 3)"), null);
});

test("accent preferences stay scoped to the account identity", () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  assert.equal(accentStorageKey("0xA"), "nodehub.accent.v1:0xa");
  writeAccentColor("0xA", "#C026D3", storage);
  assert.equal(readAccentColor("0xA", storage), "#c026d3");
  assert.equal(readAccentColor("0xB", storage), null);
  values.set(accentStorageKey("0xA"), "garbage");
  assert.equal(readAccentColor("0xA", storage), null);
});

test("every preset derives readable button tokens in both themes", () => {
  const luminance = color => [color.r, color.g, color.b].map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);
  for (const preset of [...ACCENT_PALETTE, { id: "custom", label: "Custom", hex: "#ffffff" }, { id: "black", label: "Black", hex: "#000000" }]) {
    const tokens = accentTokens(preset.hex);
    for (const theme of ["light", "dark"]) {
      assert.ok(contrast(rgb(tokens[theme]["button-bg"]), rgb(tokens[theme]["accent-ink"])) >= 4.5, `${preset.label} ${theme} button contrast`);
    }
  }
  assert.equal(DEFAULT_ACCENT, "#0b8f4e");
});

test("the settings surface exposes a color wheel and the complete preset palette", () => {
  const html = renderToStaticMarkup(createElement(componentModule.exports.AccentColorSettings, { value: DEFAULT_ACCENT, onChange() {}, onReset() {} }));
  assert.match(html, /type="color"/);
  assert.match(html, /aria-label="Choose a custom accent color"/);
  assert.equal((html.match(/role="radio"/g) ?? []).length, ACCENT_PALETTE.length);
  assert.match(html, /Reset to Green/);
});
