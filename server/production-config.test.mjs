import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { assertProductionConfig } from "./production-config.mjs";
import { DURABLE_EARNING_HISTORY, DURABLE_TENANT_DIRECTORY, assertDurableStoresForPublicHosting } from "./storage/readiness.mjs";

const env = { NODE_ENV: "production", NODEHUB_DEPLOYMENT: "single-process", NODEHUB_SESSION_STORE_PATH: resolve("/data/sessions.enc"), NODEHUB_SESSION_STORE_KEY: "a".repeat(64), NODEHUB_EARNING_HISTORY_PATH: resolve("/data/history.enc"), NODEHUB_EARNING_HISTORY_KEY: "b".repeat(64), NODEHUB_TENANT_STORE_PATH: resolve("/data/tenants.enc"), NODEHUB_TENANT_STORE_KEY: "c".repeat(64) };
const config = { mode: "live", allowedOrigins: ["https://nodehub.example"] };
test("hosted live mode requires HTTPS, durable encrypted stores and disabled development and write modes", () => {
  assert.doesNotThrow(() => assertProductionConfig(env, config));
  for (const field of Object.keys(env)) assert.throws(() => assertProductionConfig({ ...env, [field]: undefined }, config));
  assert.throws(() => assertProductionConfig(env, { ...config, allowedOrigins: ["http://nodehub.example"] }), /HTTPS_REQUIRED/);
  assert.throws(() => assertProductionConfig(env, { ...config, allowedOrigins: ["https://localhost"] }), /HTTPS_REQUIRED/);
  assert.throws(() => assertProductionConfig(env, { ...config, allowedOrigins: [...config.allowedOrigins, "https://other.example"] }), /SINGLE_ORIGIN/);
  assert.throws(() => assertProductionConfig({ ...env, NODEHUB_EARNING_HISTORY_PATH: env.NODEHUB_SESSION_STORE_PATH }, config), /PATH_COLLISION/);
  assert.throws(() => assertProductionConfig({ ...env, NODEHUB_TENANT_STORE_PATH: env.NODEHUB_SESSION_STORE_PATH }, config), /PATH_COLLISION/);
  if (process.platform === "win32") assert.throws(() => assertProductionConfig({ ...env, NODEHUB_TENANT_STORE_PATH: env.NODEHUB_SESSION_STORE_PATH.toUpperCase() }, config), /PATH_COLLISION/);
  for (const flag of ["demoSessionEnabled", "localAuthEnabled", "messagingLiveAccepted"]) assert.throws(() => assertProductionConfig(env, { ...config, [flag]: true }), /FORBIDDEN/);
  assert.throws(() => assertProductionConfig(env, { ...config, providerWritesOptedIn: true }), /FORBIDDEN/);
});

const d1 = { prepare() {}, batch() {} };
const workerEnv = { NODE_ENV: "production", NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_STORAGE_KEY: "d".repeat(64), DB: d1, AUTOMATION_QUEUE: { send() {} } };

test("the Cloudflare deployment proves durable storage with a D1 binding plus the Worker Secret", () => {
  assert.throws(() => assertProductionConfig({ ...workerEnv, DB: undefined }, config), /D1_BINDING_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, DB: { prepare() {} } }, config), /D1_BINDING_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, AUTOMATION_QUEUE: undefined }, config), /AUTOMATION_QUEUE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY: undefined }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY: "e".repeat(63) }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  // Storage key rotation: a malformed new key, or a "rotation" to the same
  // key, is refused; a malformed old key next to a new one is refused too.
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY_NEXT: "e".repeat(63) }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY_NEXT: workerEnv.NODEHUB_STORAGE_KEY }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY: "e".repeat(63), NODEHUB_STORAGE_KEY_NEXT: "f".repeat(64) }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_DEPLOYMENT: "something-else" }, config), /LIVE_MODE_LOCAL_ONLY/);
  assert.throws(() => assertProductionConfig(workerEnv, { ...config, allowedOrigins: ["http://app.nodehub.example"] }), /HTTPS_REQUIRED/);
  assert.throws(() => assertProductionConfig(workerEnv, { ...config, demoSessionEnabled: true }), /FORBIDDEN/);
  // A Worker must never be handed filesystem storage it cannot own, because a
  // "successful" file write there is not durable.
  for (const field of [
    "NODEHUB_SESSION_STORE_PATH", "NODEHUB_SESSION_STORE_KEY",
    "NODEHUB_EARNING_HISTORY_PATH", "NODEHUB_EARNING_HISTORY_KEY",
    "NODEHUB_TENANT_STORE_PATH", "NODEHUB_TENANT_STORE_KEY",
  ]) {
    const value = field.endsWith("_KEY") ? "f".repeat(64) : "/data/store.enc";
    assert.throws(() => assertProductionConfig({ ...workerEnv, [field]: value }, config), /FILESYSTEM_STORAGE_FORBIDDEN/);
  }
});

test("the Cloudflare deployment is accepted only because every store access control depends on is now durable", () => {
  // A Worker can host the BFF correctly while the tenant directory and observed
  // earning history are still per-isolate. Entitlements, usage counters, and
  // billing replay protection do not survive that, so the shape must be refused
  // rather than deployed with a durable session and volatile authorization.
  //
  // Both stores are D1-backed now, so this asserts the shape is accepted *and*
  // that the readiness flags are what allows it. If an adapter is ever pulled
  // back off D1, the flag flips and this test fails, which is the point: the
  // gate cannot quietly become a no-op.
  assert.equal(DURABLE_TENANT_DIRECTORY, true);
  assert.equal(DURABLE_EARNING_HISTORY, true);
  assert.doesNotThrow(() => assertProductionConfig(workerEnv, config));
  // A storage key rotation (old + new key) and the post-migration next-only
  // shape are both encrypted storage.
  assert.doesNotThrow(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY_NEXT: "f".repeat(64) }, config));
  assert.doesNotThrow(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY: undefined, NODEHUB_STORAGE_KEY_NEXT: "f".repeat(64) }, config));
});

test("the durability gate refuses the Cloudflare shape while a store is not durable", () => {
  // `workerEnv`/`config` are otherwise valid: D1 binding, Worker Secret,
  // production HTTPS origin, no write or demo mode. Durability is the only
  // thing missing, and it alone has to refuse the deployment.
  //
  // This is the assertion the flags-only version could not make: it read the
  // same values the gate reads, so it stayed green even with the gate call
  // deleted from `assertProductionConfig`. Denying a store makes the call site
  // observable, so removing that call fails here.
  assert.throws(
    () => assertProductionConfig(workerEnv, config, { durableStores: { tenant: false } }),
    /PRODUCTION_TENANT_STORE_NOT_DURABLE/,
  );
  assert.throws(
    () => assertProductionConfig(workerEnv, config, { durableStores: { earning: false } }),
    /PRODUCTION_EARNING_HISTORY_NOT_DURABLE/,
  );
  // The tenant directory is reported first: it is what `authorize()` and
  // `runMetered()` consult most directly, so a deployment with neither store
  // durable is told about the store, not about a symptom.
  assert.throws(
    () => assertProductionConfig(workerEnv, config, { durableStores: { tenant: false, earning: false } }),
    /PRODUCTION_TENANT_STORE_NOT_DURABLE/,
  );
  // The identical shape is accepted with nothing denied, so the refusals above
  // cannot be attributed to an unrelated rule.
  assert.doesNotThrow(() => assertProductionConfig(workerEnv, config, { durableStores: {} }));
});

test("the readiness gate fails closed for each store independently", () => {
  assert.doesNotThrow(() => assertDurableStoresForPublicHosting());
  assert.doesNotThrow(() => assertDurableStoresForPublicHosting({ tenant: true, earning: true }));
  assert.throws(() => assertDurableStoresForPublicHosting({ tenant: false }), /PRODUCTION_TENANT_STORE_NOT_DURABLE/);
  assert.throws(() => assertDurableStoresForPublicHosting({ earning: false }), /PRODUCTION_EARNING_HISTORY_NOT_DURABLE/);
  assert.throws(() => assertDurableStoresForPublicHosting({ tenant: false, earning: true }), /PRODUCTION_TENANT_STORE_NOT_DURABLE/);
  assert.throws(() => assertDurableStoresForPublicHosting({ tenant: true, earning: false }), /PRODUCTION_EARNING_HISTORY_NOT_DURABLE/);
});
