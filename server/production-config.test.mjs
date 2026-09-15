import test from "node:test";
import assert from "node:assert/strict";
import { assertProductionConfig } from "./production-config.mjs";

const env = { NODE_ENV: "production", NODEHUB_DEPLOYMENT: "single-process", NODEHUB_SESSION_STORE_PATH: "/data/sessions.enc", NODEHUB_SESSION_STORE_KEY: "a".repeat(64), NODEHUB_EARNING_HISTORY_PATH: "/data/history.enc", NODEHUB_EARNING_HISTORY_KEY: "b".repeat(64), NODEHUB_TENANT_STORE_PATH: "/data/tenants.enc", NODEHUB_TENANT_STORE_KEY: "c".repeat(64) };
const config = { mode: "live", allowedOrigins: ["https://nodehub.example"] };
test("hosted live mode requires HTTPS, durable encrypted stores and disabled development and write modes", () => {
  assert.doesNotThrow(() => assertProductionConfig(env, config));
  for (const field of Object.keys(env)) assert.throws(() => assertProductionConfig({ ...env, [field]: undefined }, config));
  assert.throws(() => assertProductionConfig(env, { ...config, allowedOrigins: ["http://nodehub.example"] }), /HTTPS_REQUIRED/);
  assert.throws(() => assertProductionConfig(env, { ...config, allowedOrigins: ["https://localhost"] }), /HTTPS_REQUIRED/);
  assert.throws(() => assertProductionConfig(env, { ...config, allowedOrigins: [...config.allowedOrigins, "https://other.example"] }), /SINGLE_ORIGIN/);
  assert.throws(() => assertProductionConfig({ ...env, NODEHUB_EARNING_HISTORY_PATH: env.NODEHUB_SESSION_STORE_PATH }, config), /PATH_COLLISION/);
  assert.throws(() => assertProductionConfig({ ...env, NODEHUB_TENANT_STORE_PATH: env.NODEHUB_SESSION_STORE_PATH }, config), /PATH_COLLISION/);
  for (const flag of ["demoSessionEnabled", "localAuthEnabled", "messagingLiveAccepted", "liveMutationsAccepted"]) assert.throws(() => assertProductionConfig(env, { ...config, [flag]: true }), /FORBIDDEN/);
});

const d1 = { prepare() {}, batch() {} };
const workerEnv = { NODE_ENV: "production", NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_STORAGE_KEY: "d".repeat(64), DB: d1 };

test("the Cloudflare deployment proves durable storage with a D1 binding plus the Worker Secret", () => {
  assert.throws(() => assertProductionConfig({ ...workerEnv, DB: undefined }, config), /D1_BINDING_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, DB: { prepare() {} } }, config), /D1_BINDING_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY: undefined }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...workerEnv, NODEHUB_STORAGE_KEY: "e".repeat(63) }, config), /ENCRYPTED_STORAGE_REQUIRED/);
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

test("the Cloudflare deployment stays closed until every store access control depends on is durable", () => {
  // A Worker can host the BFF correctly while the tenant directory and observed
  // earning history are still per-isolate. Entitlements, usage counters, and
  // billing replay protection do not survive that, so the shape is refused
  // rather than deployed with a durable session and volatile authorization.
  assert.throws(() => assertProductionConfig(workerEnv, config), /PRODUCTION_TENANT_STORE_NOT_DURABLE/);
});
