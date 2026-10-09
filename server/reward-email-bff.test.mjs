import test from "node:test";
import assert from "node:assert/strict";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createRewardEmailTransport } from "./reward-email.mjs";

for (const channel of ["beta", "production"]) test(`${channel} exposes manual email readiness behind wallet authentication without dispatch`, async t => {
  const origin = "http://localhost:5173";
  const owner = privateKeyToAccount(generatePrivateKey());
  const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
  let cookie = "", calls = 0;
  const handler = createBffRequestHandler({
    env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, DB: db, NODEHUB_STORAGE_KEY: "ab".repeat(32), NODEHUB_RELEASE_CHANNEL: channel },
    upstreamFetch: async url => {
      calls++;
      const path = new URL(url).pathname;
      if (path === "/auth/v1/token") return Response.json({ access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600, token_type: "bearer", user: { id: "fixture-owner" } });
      if (path === "/auth/v1/user") {
        const identity = `web3:ethereum:${owner.address.toLowerCase()}`;
        return Response.json({ id: "fixture-owner", identities: [{ id: identity, user_id: "fixture-owner", provider: "web3", identity_data: { sub: identity } }] });
      }
      assert.fail("Readiness must not call a provider: " + path);
    },
  });
  async function call(path, body) {
    const response = await runNodeHandler(handler, new Request(origin + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin, cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    if (response.headers.getSetCookie().length) cookie = response.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    return { status: response.status, body: await response.json() };
  }
  assert.equal((await call("/api/reward-review")).status, 401);
  const challenge = await call("/api/auth/challenge", { address: owner.address, chainId: 1 });
  assert.equal(challenge.status, 200);
  assert.equal((await call("/api/auth/verify", { message: challenge.body.message, signature: await owner.signMessage({ message: challenge.body.message }) })).status, 200);
  const before = calls;
  const result = await call("/api/reward-review");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data.emailDelivery, createRewardEmailTransport().readiness);
  assert.deepEqual(result.body.data.drafts, []);
  assert.equal((await call("/api/reward-review", { send: true })).status, 400);
  assert.equal(calls, before);
});
