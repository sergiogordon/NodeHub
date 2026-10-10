import assert from "node:assert/strict";
import test from "node:test";
import { getLicenseBroadcastAudience, licenseMessagingErrorMessage } from "../src/lib/bff-client.ts";
import { build } from "esbuild";
import { createRequire } from "node:module";
const bundle = await build({ stdin: { contents: "export * from './src/lib/resource-state';", resolveDir: process.cwd(), loader: "ts" }, bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent" });
const bundledModule = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), bundledModule, bundledModule.exports);
const { startResourceRead } = bundledModule.exports;

test("broadcast resolution sends only a same-origin read and exposes non-JSON diagnostics", async () => {
  let request;
  await assert.rejects(getLicenseBroadcastAudience("all_eligible_ulos", async (url, options) => {
    request = { url, options };
    return new Response("Worker unavailable", { status: 503, headers: { "content-type": "text/html" } });
  }), { code: "BFF_INVALID_JSON", status: 502 });
  assert.equal(request.url, "/api/licenses/messaging/broadcast/audience?audience=all_eligible_ulos");
  assert.equal(request.options.method, "GET");
  assert.equal(request.options.credentials, "same-origin");
  assert.equal(request.options.cache, "no-store");
});

test("switching audience cancels stale reads even if a delayed loader ignores abort", async () => {
  const published = [];
  let release;
  const cancel = startResourceRead("old-audience", () => new Promise(resolve => { release = resolve; }), value => published.push(value));
  await Promise.resolve();
  cancel();
  const stop = startResourceRead("new-audience", async () => ({ state: "ok", sources: [], data: { count: 0 } }), value => published.push(value));
  await new Promise(resolve => setImmediate(resolve));
  release({ state: "ok", sources: [], data: { count: 999 } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(published.at(-1).identity, "new-audience");
  assert.equal(published.at(-1).data.count, 0);
  stop();
});

test("broadcast transport errors direct retry of audience rather than license setup", () => {
  for (const code of ["MESSAGING_BROADCAST_REQUEST_FAILED", "BFF_READ_TIMEOUT"]) {
    assert.match(licenseMessagingErrorMessage(code), /audience resolution/i);
    assert.doesNotMatch(licenseMessagingErrorMessage(code), /refresh the license/i);
  }
});

test("non-JSON access denial remains an explicit gate error", async () => {
  await assert.rejects(getLicenseBroadcastAudience("all_eligible_ulos", async () => new Response("Sorry, you have been blocked", { status: 403, headers: { "content-type": "text/html" } })), { code: "BFF_ACCESS_BLOCKED", status: 403 });
  assert.match(licenseMessagingErrorMessage("BFF_ACCESS_BLOCKED"), /access gate blocked/i);
});
