import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export * from './src/lib/resource-state';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true, write: false, platform: "node", format: "cjs", logLevel: "silent",
});
const module = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), module, module.exports);
const { clearResourceCache, readResourceCache, startResourceRead } = module.exports;

const envelope = (data, state = "ok", sources = [{ id: "summary", state: "ok" }]) => ({ version: 1, route: "/api/test", state, data, sources });
const waitForTurn = () => new Promise(resolve => setTimeout(resolve, 0));

for (const state of ["unavailable", "error"]) test(`structured ${state} revalidation keeps the last successful snapshot visible`, async () => {
  clearResourceCache();
  const previous = { identity: "wallet-a", data: { value: 7 }, loading: false, refreshing: false, error: null, partial: false, missing: [], updatedAt: "2026-09-16T10:00:00.000Z", receivedAt: "2026-09-16T10:00:01.000Z" };
  const seen = [];
  const stop = startResourceRead("wallet-a", async () => envelope(null, state, [{ id: "summary", state }]), value => seen.push(value), undefined, { previous });
  await waitForTurn();
  stop();
  const final = seen.at(-1);
  assert.deepEqual(final.data, previous.data);
  assert.equal(final.error, null);
  assert.match(final.refreshError, /last successful snapshot/);
  assert.equal(final.updatedAt, previous.updatedAt);
});

test("explicitly namespaced reads deduplicate concurrent requests without crossing accounts", async () => {
  clearResourceCache();
  let calls = 0;
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const loader = async () => { calls += 1; await pending; return envelope({ account: "a" }); };
  const first = [], second = [];
  const stopFirst = startResourceRead("wallet-a", loader, value => first.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  const stopSecond = startResourceRead("wallet-a", loader, value => second.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  assert.equal(calls, 1);
  resolve();
  await waitForTurn();
  assert.deepEqual(first.at(-1).data, { account: "a" });
  assert.deepEqual(second.at(-1).data, { account: "a" });
  stopFirst(); stopSecond();
  assert.ok(readResourceCache("summary:wallet-a", "session-a", "wallet-a"));
  const bridge = [];
  const stopBridge = startResourceRead("wallet-a", async () => envelope({ account: "bridge" }), value => bridge.push(value), undefined, { cacheKey: "bridge:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  stopBridge();
  assert.deepEqual(readResourceCache("summary:wallet-a", "session-a", "wallet-a").data, { account: "a" }, "resource namespaces stay isolated within one session");

  const other = [];
  const stopOther = startResourceRead("wallet-b", async () => envelope({ account: "b" }), value => other.push(value), undefined, { cacheKey: "summary:wallet-b", scopeKey: "session-b" });
  await waitForTurn();
  stopOther();
  assert.deepEqual(other.at(-1).data, { account: "b" });
  assert.equal(calls, 1, "the deduplicated loader ran once; the other account used its own loader");
});

test("a retained snapshot revalidates once when a route becomes active again", async () => {
  clearResourceCache();
  let calls = 0;
  const first = [];
  const stopFirst = startResourceRead("wallet-a", async () => { calls += 1; return envelope({ version: 1 }); }, value => first.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  stopFirst();
  const second = [];
  const stopSecond = startResourceRead("wallet-a", async () => { calls += 1; return envelope({ version: 2 }); }, value => second.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  stopSecond();
  assert.equal(calls, 2);
  assert.deepEqual(second[0].data, { version: 1 }, "cached data is shown immediately while the route revalidates");
  assert.deepEqual(second.at(-1).data, { version: 2 });
  assert.equal(second.at(-1).observedAt, undefined);
  assert.match(second.at(-1).receivedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test("a new read starts after the last subscriber aborts an old request", async () => {
  clearResourceCache();
  let calls = 0;
  let resolveOld;
  const oldPending = new Promise(resolve => { resolveOld = resolve; });
  const stopOld = startResourceRead("wallet-a", async () => { calls += 1; await oldPending; return envelope({ version: "old" }); }, () => {}, undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  stopOld();
  const next = [];
  const stopNext = startResourceRead("wallet-a", async () => { calls += 1; return envelope({ version: "new" }); }, value => next.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  stopNext();
  resolveOld();
  assert.equal(calls, 2);
  assert.deepEqual(next.at(-1).data, { version: "new" });
});

test("same-wallet re-login scope invalidates late responses and the prior cache entry", async () => {
  clearResourceCache();
  let calls = 0;
  let resolve;
  const pending = new Promise(done => { resolve = done; });
  const loader = async () => { calls += 1; await pending; return envelope({ account: "old" }); };
  const seen = [];
  const stop = startResourceRead("wallet-a", loader, value => seen.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-a" });
  await waitForTurn();
  clearResourceCache("session-a");
  resolve();
  await waitForTurn();
  stop();
  const next = [];
  const stopNext = startResourceRead("wallet-a", async () => { calls += 1; return envelope({ account: "fresh" }); }, value => next.push(value), undefined, { cacheKey: "summary:wallet-a", scopeKey: "session-b" });
  await waitForTurn();
  stopNext();
  assert.equal(calls, 2);
  assert.deepEqual(next.at(-1).data, { account: "fresh" });
  assert.equal(seen.at(-1).data, null, "the cleared session cannot publish a late response");
});
