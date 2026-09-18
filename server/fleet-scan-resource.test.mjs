import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export { isCompleteFleetScan } from './src/lib/fleet-scan-resource';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  external: ["react", "react/jsx-runtime"],
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { isCompleteFleetScan } = compiled.exports;

const scan = (overrides = {}) => ({
  source: "upstream",
  totalLicenses: 2,
  coverage: "complete",
  startedAt: "2026-09-16T12:00:00.000Z",
  fetchedAt: "2026-09-16T12:01:00.000Z",
  rows: [{ licenseId: "license-a" }, { licenseId: "license-b" }],
  ...overrides,
});

test("fleet scan completeness requires an ownership-checked one-row-per-license result", () => {
  assert.equal(isCompleteFleetScan(scan()), true);
  assert.equal(isCompleteFleetScan(scan({ source: "synthetic-fixture" })), true);
  for (const overrides of [
    { coverage: "partial" },
    { totalLicenses: 3 },
    { rows: [{ licenseId: "license-a" }] },
    { rows: [{ licenseId: "license-a" }, { licenseId: "license-a" }] },
    { rows: [{ licenseId: "license-a" }, { licenseId: "" }] },
  ]) assert.equal(isCompleteFleetScan(scan(overrides)), false);
});

test("fleet scan completeness rejects missing or unsafe row metadata", () => {
  assert.equal(isCompleteFleetScan(null), false);
  assert.equal(isCompleteFleetScan(undefined), false);
  assert.equal(isCompleteFleetScan(scan({ totalLicenses: -1 })), false);
  assert.equal(isCompleteFleetScan(scan({ totalLicenses: 1.5 })), false);
  assert.equal(isCompleteFleetScan(scan({ rows: null })), false);
  assert.equal(isCompleteFleetScan(scan({ rows: [{ licenseId: 1 }, { licenseId: "license-b" }] })), false);
});
