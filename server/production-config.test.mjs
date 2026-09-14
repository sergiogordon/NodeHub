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
