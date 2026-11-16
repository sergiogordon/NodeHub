import test from "node:test";
import assert from "node:assert/strict";
import { createLicensePassOpsAlert } from "./license-pass-ops-alert.mjs";

const env = { NODEHUB_OPS_ALERT_WEBHOOK_URL: "https://example.invalid/hook", NODEHUB_OPS_ALERT_WEBHOOK_KEY: "test-key" };
const entry = n => ({ entryId: `lpe_${String(n).padStart(32, "0")}`, licenseId: "private-license", allocationId: `lpa_${"a".repeat(32)}`, email: "secret@example.invalid", leaseCode: "secret-code", token: "secret-token" });

test("unconfigured webhook makes no request", async () => {
  let calls = 0;
  for (const config of [{}, { ...env, NODEHUB_OPS_ALERT_WEBHOOK_KEY: " " }, { ...env, NODEHUB_OPS_ALERT_WEBHOOK_URL: " " }]) {
    await createLicensePassOpsAlert({ env: config, fetchImpl: () => { calls++; } })({ kind: "foreign_lease", entry: entry(1) });
  }
  assert.equal(calls, 0);
});

test("CCV shape, bearer auth, safe fields, and hourly deduplication", async () => {
  let calls = 0; let options; let time = 10000000;
  const send = createLicensePassOpsAlert({ env, now: () => time, fetchImpl: async (_url, init) => { calls++; options = init; return new Response(null, { status: 204 }); } });
  const alert = { kind: "foreign_lease", entry: entry(2), reason: "FOREIGN_LEASE" };
  await send(alert); await send(alert);
  assert.equal(calls, 1);
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers.Authorization, "Bearer test-key");
  const body = JSON.parse(options.body);
  assert.deepEqual(Object.keys(body).sort(), ["allocation_id", "count", "created_at", "entry_id", "error_codes", "event", "kind", "lead_ids", "license_ref_hash", "self_check_error", "self_check_reason", "source"].sort());
  assert.equal(body.event, "license_pass_ops_alert"); assert.equal(body.source, "nodehub");
  assert.deepEqual(body.error_codes, [{ code: "FOREIGN_LEASE", count: 1 }]);
  assert.match(body.license_ref_hash, /^[a-f0-9]{64}$/);
  for (const forbidden of ["private-license", "secret@example.invalid", "secret-code", "secret-token"]) assert.ok(!options.body.includes(forbidden));
  time += 3600000; await send(alert); assert.equal(calls, 2);
});

test("HTTP errors, redirects and timeouts are swallowed", async () => {
  for (const [n, fetchImpl] of [[3, async () => new Response(null, { status: 500 })], [4, async () => new Response(null, { status: 302, headers: { location: "https://example.invalid/other" } })], [5, () => new Promise(() => {})]]) {
    await assert.doesNotReject(createLicensePassOpsAlert({ env, fetchImpl, timeoutMs: 5 })({ kind: "foreign_lease", entry: entry(n) }));
  }
});
