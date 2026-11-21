import test from "node:test";
import assert from "node:assert/strict";
import { assertProductionConfig } from "./production-config.mjs";

const config = { mode: "live", allowedOrigins: ["https://nodehub.example"] };
const db = { prepare() {}, batch() {} };
const vercelEnv = {
  NODE_ENV: "production",
  NODEHUB_DEPLOYMENT: "vercel-functions",
  TURSO_DATABASE_URL: "libsql://nodehub-example.turso.io",
  TURSO_AUTH_TOKEN: "synthetic-libsql-token",
  NODEHUB_STORAGE_KEY_NEXT: "a".repeat(64),
  CRON_SECRET: "c".repeat(32),
  DB: db,
  AUTOMATION_QUEUE: { send() {} },
};

test("the Vercel deployment is accepted with libSQL, a queue, the rotated storage key and a cron secret", () => {
  assert.doesNotThrow(() => assertProductionConfig(vercelEnv, config));
  assert.doesNotThrow(() => assertProductionConfig({ ...vercelEnv, TURSO_DATABASE_URL: "https://nodehub-example.turso.io" }, config));
  // The current key alone is a checkable shape too, until the re-encryption lands.
  assert.doesNotThrow(() => assertProductionConfig({ ...vercelEnv, NODEHUB_STORAGE_KEY_NEXT: undefined, NODEHUB_STORAGE_KEY: "b".repeat(64) }, config));
});

test("the Vercel deployment refuses each missing or weak requirement", () => {
  assert.throws(() => assertProductionConfig({ ...vercelEnv, DB: undefined }, config), /D1_BINDING_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...vercelEnv, DB: { prepare() {} } }, config), /D1_BINDING_REQUIRED/);
  for (const url of [undefined, "", "file:/data/nodehub.db", ":memory:", "http://nodehub-example.turso.io", "libsql://127.0.0.1:8080", "libsql://u:p@nodehub-example.turso.io", "libsql://nodehub-example.turso.io?authToken=x", "not a url"]) {
    assert.throws(() => assertProductionConfig({ ...vercelEnv, TURSO_DATABASE_URL: url }, config), /LIBSQL_URL_REQUIRED/, String(url));
  }
  for (const token of [undefined, "", "   "]) assert.throws(() => assertProductionConfig({ ...vercelEnv, TURSO_AUTH_TOKEN: token }, config), /LIBSQL_TOKEN_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...vercelEnv, AUTOMATION_QUEUE: undefined }, config), /AUTOMATION_QUEUE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...vercelEnv, AUTOMATION_QUEUE: {} }, config), /AUTOMATION_QUEUE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...vercelEnv, NODEHUB_STORAGE_KEY_NEXT: undefined }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...vercelEnv, NODEHUB_STORAGE_KEY_NEXT: "a".repeat(63) }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  // A malformed second key is a misconfiguration even when the other is valid.
  assert.throws(() => assertProductionConfig({ ...vercelEnv, NODEHUB_STORAGE_KEY: "not-hex" }, config), /ENCRYPTED_STORAGE_REQUIRED/);
  for (const secret of [undefined, "", "c".repeat(31)]) assert.throws(() => assertProductionConfig({ ...vercelEnv, CRON_SECRET: secret }, config), /CRON_SECRET_REQUIRED/);
  assert.throws(() => assertProductionConfig(vercelEnv, { ...config, allowedOrigins: ["http://nodehub.example"] }), /HTTPS_REQUIRED/);
  assert.throws(() => assertProductionConfig({ ...vercelEnv, NODE_ENV: "development" }, config), /PRODUCTION_MODE_REQUIRED/);
  for (const flag of ["demoSessionEnabled", "localAuthEnabled", "messagingLiveAccepted", "providerWritesOptedIn"]) {
    assert.throws(() => assertProductionConfig(vercelEnv, { ...config, [flag]: true }), /FORBIDDEN/);
  }
});

test("the Vercel deployment rejects filesystem store configuration, like the Worker", () => {
  for (const field of [
    "NODEHUB_SESSION_STORE_PATH", "NODEHUB_SESSION_STORE_KEY",
    "NODEHUB_EARNING_HISTORY_PATH", "NODEHUB_EARNING_HISTORY_KEY",
    "NODEHUB_TENANT_STORE_PATH", "NODEHUB_TENANT_STORE_KEY",
  ]) {
    const value = field.endsWith("_KEY") ? "f".repeat(64) : "/tmp/store.enc";
    assert.throws(() => assertProductionConfig({ ...vercelEnv, [field]: value }, config), /FILESYSTEM_STORAGE_FORBIDDEN/);
  }
});

test("the Vercel deployment goes through the same durability gate", () => {
  assert.throws(() => assertProductionConfig(vercelEnv, config, { durableStores: { tenant: false } }), /TENANT_STORE_NOT_DURABLE/);
  assert.throws(() => assertProductionConfig(vercelEnv, config, { durableStores: { earning: false } }), /EARNING_HISTORY_NOT_DURABLE/);
});

test("the existing shapes are unchanged by the new one", () => {
  // Cloudflare does not start requiring the Vercel-only libSQL variables or
  // CRON_SECRET.
  const workerEnv = { NODE_ENV: "production", NODEHUB_DEPLOYMENT: "cloudflare-workers", NODEHUB_STORAGE_KEY: "d".repeat(64), DB: db, AUTOMATION_QUEUE: { send() {} } };
  assert.doesNotThrow(() => assertProductionConfig(workerEnv, config));
});
