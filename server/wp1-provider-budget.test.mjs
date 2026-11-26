import assert from "node:assert/strict";
import test from "node:test";
import { createProviderHttp } from "./provider-http.mjs";
import * as entry from "./vercel/entry.mjs";

test("queue budget uses a safe default and clamps (bug: an unsafe or absent budget when the env var is missing)", () => {
  assert.equal(entry.queueRunBudgetMs(undefined), 240000);
  assert.equal(entry.queueRunBudgetMs("invalid"), 240000);
  assert.equal(entry.queueRunBudgetMs("1"), 30000);
  assert.equal(entry.queueRunBudgetMs("999999"), 270000);
});

test("run abort applies only to provider reads (bug: an aborted create left uncertain or quarantined)", async () => {
  const signals = [];
  const request = createProviderHttp({ fetchImpl: async (_url, options) => { signals.push(options.signal); if (options.signal.aborted) throw new DOMException("aborted", "AbortError"); return Response.json({}); } });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(request("/read", { method: "POST", readOnly: true, signal: controller.signal, deadlineAt: Date.now() + 1000 }), { code: "PROVIDER_TIMEOUT" });
  await request("/settings", { method: "POST", signal: controller.signal });
  await request("/create", { method: "POST", signal: controller.signal });
  assert.deepEqual(signals.map(signal => signal.aborted), [true, false, false]);
});
