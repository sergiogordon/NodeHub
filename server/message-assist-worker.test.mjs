import assert from "node:assert/strict";
import test from "node:test";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

for (const route of ["draft", "batch"]) for (const expiry of ["browser", "access"]) {
  test(`Worker ${route} refuses ${expiry} expiry during its final D1 flush`, async t => {
    const mock = t.mock;
    // No network calls: the real Worker/BFF bridge, a local SQLite D1 binding, and an
    // ephemeral wallet. Advance the clock during the final durable usage write.
    mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-02T06:00:00Z") });
    const account = privateKeyToAccount(generatePrivateKey());
    const origin = "http://localhost:8787";
    const subject = "review-owner", licenseId = "review-license", leaseId = "review-lease", thread = "review-thread";
    let armed = false, advanced = false;
    const batches = [];
    const db = createSqliteD1(); db.exec(readMigrationSql()); t.after(() => db.close());
    const persistBatch = db.batch.bind(db);
    db.batch = async items => {
      batches.push(items.map(item => item.__sql));
      const result = await persistBatch(items);
      if (armed && !advanced && items.some(item => /^INSERT INTO usage_counters/.test(item.__sql))) {
        advanced = true;
        mock.timers.tick(expiry === "browser" ? 1001 : 3601000);
      }
      return result;
    };
    const conversation = { id: thread, licenseId, leaseId, unoUserId: subject, uloUserId: "review-ulo", createdAt: "2026-09-01T12:00:00Z", updatedAt: "2026-10-02T05:00:00Z" };
    const calls = [];
    const upstreamFetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      calls.push(path);
      if (path === "/auth/v1/token") return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
      if (path === "/auth/v1/user") {
        const sub = `web3:ethereum:${account.address.toLowerCase()}`;
        return Response.json({ id: subject, identities: [{ id: sub, user_id: subject, provider: "web3", identity_data: { sub } }] });
      }
      if (path === "/auth/v1/logout") return Response.json({});
      if (path.endsWith("licenses_get_all_ids")) return Response.json([{ id: licenseId, alias: "Synthetic", isBound: true, isLeased: true, attested: null }]);
      if (path.endsWith("licenses_get_licenses")) return Response.json([{ id: licenseId, alias: "Synthetic", ownerWalletAddress: account.address, nodeId: "review-node", leaseUserId: "review-ulo", leaseTo: "2028-09-01T12:00:00Z", flagged: true }]);
      if (path.endsWith("get_lease_id_by_license")) return Response.json({ leaseCode: leaseId, startAt: "2026-09-01T12:00:00Z", endAt: "2028-09-01T12:00:00Z", sharePercentage: 45, minUptimePercentage: 60 });
      if (path.endsWith("messaging_conversation_get_for_lease")) return Response.json(conversation);
      if (path.endsWith("messaging_contact_eligibility_get")) return Response.json([{ isEligible: true, reason: "OK", activeLeaseId: leaseId, conversationId: thread, unoUserId: subject, uloUserId: "review-ulo", unoOptedIn: true, uloOptedIn: true }]);
      if (path.endsWith("messaging_conversation_get")) return Response.json({ conversation, userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: [{ id: "inbound", conversationId: thread, body: "Can you confirm uptime?", sentAt: "2026-10-02T05:00:00Z", senderUserId: "review-ulo", readAt: null }] });
      assert.fail(`Unexpected synthetic provider call: ${path}`);
    };
    const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", DB: db, NODEHUB_STORAGE_KEY: "a1".repeat(32), UNETWORK_ALLOWED_ORIGINS: origin }, upstreamFetch, bufferedResponse: true });
    let cookies = "";
    const call = async (path, body) => {
      const response = await runNodeHandler(handler, new Request(origin + path, { method: body ? "POST" : "GET", headers: { origin, host: "localhost:8787", cookie: cookies, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }));
      const setCookies = response.headers.getSetCookie();
      if (setCookies.length) cookies = setCookies.map(value => value.split(";")[0]).join("; ");
      return { status: response.status, body: await response.json() };
    };
    try {
      const challenge = await call("/api/auth/challenge", { address: account.address, chainId: 1 });
      assert.equal(challenge.status, 200);
      const login = await call("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) });
      assert.equal(login.status, 200);
      const path = route === "draft" ? `/api/licenses/messaging/assist/draft?licenseId=${licenseId}&page=1` : "/api/licenses/messaging/assist/batch?page=1&limit=1";
      assert.equal((await call(path)).status, 200);
      // Browser expiry begins one second before the fixed eight-hour limit.
      // Access expiry crosses the token lifetime during the flush, while the
      // browser session remains valid for the next request to refresh.
      mock.timers.tick(expiry === "browser" ? 8 * 3600000 - 1000 : 1000);
      // Persist any token rotation before the critical usage flush. This case
      // exercises publication expiry, while PR42's real-D1 tests separately
      // exercise expiry/conflicts during rotation persistence itself.
      if (expiry === "browser") assert.equal((await call(path)).status, 200);
      armed = true;
      const expiredResponse = await call(path);
      const nextResponse = await call(path);
      assert.equal(advanced, true, "clock advanced during the durable usage write");
      assert.equal(expiredResponse.status, 401);
      assert.equal(expiredResponse.body.data, undefined);
      assert.doesNotMatch(JSON.stringify(expiredResponse.body), /synthetic-access|Can you confirm uptime|Prepared/);
      assert.equal(nextResponse.status, expiry === "browser" ? 401 : 200);
      assert.equal(calls.filter(path => /message_send|message_create/.test(path)).length, 0);
    } finally { mock.timers.reset(); }

  });
}
