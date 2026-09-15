import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Render the real EarningLicenses view with one canned resource state. The
// stub keeps real React for element creation and delegates every hook to it,
// except that the component's own resource state is seeded while it renders,
// which mirrors what startResourceRead publishes for the same envelope.
const reactEntry = createRequire(import.meta.url).resolve("react");
const reactStub = `
import * as React from "react-real";
export * from "react-real";
let inTarget = false;
let targetCalls = 0;
let resource = null;
export function __setResource(value) { resource = value; }
export function __runWithResource(render) {
  inTarget = true;
  targetCalls = 0;
  try { return render(); } finally { inTarget = false; }
}
export function useState(initial) {
  if (!inTarget) return React.useState(initial);
  targetCalls += 1;
  return targetCalls === 2 ? [resource, () => {}] : [initial, () => {}];
}
`;

const bundle = await build({
  stdin: {
    contents: "import { EarningLicenses as Target } from './src/components/earning-licenses';\nimport { __runWithResource, __setResource } from 'react';\nexport function EarningLicenses(props) { return __runWithResource(() => Target(props)); }\nexport { __setResource };",
    resolveDir: process.cwd(),
    loader: "js",
  },
  plugins: [{
    name: "resource-state-stub",
    setup(api) {
      api.onResolve({ filter: /^react$/ }, () => ({ path: "react-stub", namespace: "react-stub" }));
      api.onResolve({ filter: /^react-real$/ }, () => ({ path: reactEntry, external: true }));
      api.onLoad({ filter: /.*/, namespace: "react-stub" }, () => ({ contents: reactStub, loader: "js" }));
    },
  }],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  jsx: "automatic",
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);

const counts = { source: "upstream", totalLicenses: 12, last24h: 3, last7Days: 7, last30Days: 9, coverage: "complete", basis: "positive-net-rewards", startedAt: "2026-09-13T00:00:00.000Z", fetchedAt: "2026-09-13T00:00:01.000Z" };
const renderWith = resource => {
  compiled.exports.__setResource(resource);
  return renderToStaticMarkup(createElement(compiled.exports.EarningLicenses, { identity: "test-account", revision: 0, onUnauthorized() {} }));
};

test("a partial earning-license scan suppresses totals behind a coverage alert", () => {
  const html = renderWith({ identity: "test-account:0:0", data: counts, loading: false, error: null, partial: true, missing: ["statistics.license-performance"] });
  assert.match(html, /The scan returned only partial coverage\. Earning-license totals stay hidden until every owned page is available\./);
  assert.match(html, /Counts appear only when complete account coverage is verified\./);
  for (const total of ["3", "7", "9"]) assert.doesNotMatch(html, new RegExp(`>${total}<`));
  assert.doesNotMatch(html, /All 12 licenses checked/);
});

test("a complete earning-license scan still renders the returned totals", () => {
  const html = renderWith({ identity: "test-account:0:0", data: counts, loading: false, error: null, partial: false, missing: [] });
  for (const total of ["3", "7", "9"]) assert.match(html, new RegExp(`>${total}<`));
  assert.match(html, /All 12 licenses checked/);
  assert.doesNotMatch(html, /only partial coverage/);
});
