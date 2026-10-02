// Real HTTP/session boundary, with an in-memory wallet and synthetic upstream.
import assert from "node:assert/strict";
import test from "node:test";
import { request as httpRequest } from "node:http";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createBffServer } from "./bff.mjs";

for (const mode of ["expired", "refresh denied", "refresh succeeds"]) {
  test(`HTTP drafting revalidates ${mode} during the final conversation read`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-10-02T06:00:00Z") });
    const account = privateKeyToAccount(generatePrivateKey());
    const origin = "http://localhost:5173", subject = "synthetic-uno", licenseId = "synthetic-license", leaseId = "synthetic-lease", thread = "synthetic-thread";
    let advance = false, refreshes = 0, writes = 0;
    const conversation = { id: thread, licenseId, leaseId, unoUserId: subject, uloUserId: "synthetic-ulo", createdAt: "2026-09-01T12:00:00Z", updatedAt: "2026-10-02T05:00:00Z" };
    const upstreamFetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === "/auth/v1/token") {
        const payload = JSON.parse(options.body);
        if (payload.refresh_token) {
          refreshes++;
          if (mode === "refresh denied") return Response.json({ error: "synthetic denied refresh" }, { status: 401 });
        }
        return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
      }
      if (path === "/auth/v1/user") {
        const sub = `web3:ethereum:${account.address.toLowerCase()}`;
        return Response.json({ id: subject, identities: [{ id: sub, user_id: subject, provider: "web3", identity_data: { sub } }] });
      }
      if (path === "/auth/v1/logout") return Response.json({});
      if (path.endsWith("licenses_get_all_ids")) return Response.json([{ id: licenseId, alias: "Synthetic operator", isBound: true, isLeased: true, attested: null }]);
      if (path.endsWith("licenses_get_licenses")) return Response.json([{ id: licenseId, alias: "Synthetic operator", ownerWalletAddress: account.address, nodeId: "synthetic-node", leaseUserId: "synthetic-ulo", leaseTo: "2028-09-01T12:00:00Z", flagged: true }]);
      if (path.endsWith("get_lease_id_by_license")) return Response.json({ leaseCode: leaseId, startAt: "2026-09-01T12:00:00Z", endAt: "2028-09-01T12:00:00Z", sharePercentage: 45, minUptimePercentage: 60 });
      if (path.endsWith("messaging_conversation_get_for_lease")) return Response.json(conversation);
      if (path.endsWith("messaging_contact_eligibility_get")) return Response.json([{ isEligible: true, reason: "OK", activeLeaseId: leaseId, conversationId: thread, unoUserId: subject, uloUserId: "synthetic-ulo", unoOptedIn: true, uloOptedIn: true }]);
      if (path.endsWith("messaging_conversation_get")) {
        if (advance) t.mock.timers.tick(mode === "expired" ? 9 * 3600000 : 3550000);
        return Response.json({ conversation, userRole: "uno", myOptIn: true, theirOptIn: true, isArchived: false, hasMore: false, messages: [{ id: "inbound", conversationId: thread, body: "Can you confirm uptime?", sentAt: "2026-10-02T05:00:00Z", senderUserId: "synthetic-ulo", readAt: null }] });
      }
      writes++;
      assert.fail(`Unexpected provider command: ${path}`);
    };
    const server = createBffServer({ env: {}, config: { mode: "live", allowedOrigins: [origin] }, upstreamFetch });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    let cookies = "";
    const call = (path, body) => new Promise((resolve, reject) => {
      const req = httpRequest({ hostname: "127.0.0.1", port: server.address().port, path, method: body ? "POST" : "GET", headers: { host: "localhost:5173", origin, cookie: cookies, ...(body ? { "content-type": "application/json" } : {}) } }, res => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => {
          if (res.headers["set-cookie"]) cookies = res.headers["set-cookie"].map(value => value.split(";")[0]).join("; ");
          resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
        });
      });
      req.on("error", reject);
      req.end(body ? JSON.stringify(body) : undefined);
    });
    const draftPath = `/api/licenses/messaging/assist/draft?licenseId=${licenseId}&page=1`;
    assert.equal((await call(draftPath)).status, 401);
    const challenge = await call("/api/auth/challenge", { address: account.address, chainId: 1 });
    assert.equal(challenge.status, 200);
    const login = await call("/api/auth/verify", { message: challenge.body.message, signature: await account.signMessage({ message: challenge.body.message }) });
    assert.equal(login.status, 200);
    const initial = await call(draftPath);
    assert.equal(initial.status, 200);
    assert.equal(initial.body.data.reasonCode, "LICENSE_FLAGGED");
    advance = true;
    const result = await call(draftPath);
    if (mode === "refresh succeeds") {
      assert.equal(result.status, 200);
      assert.equal(result.body.data.state, "hold");
      assert.ok(result.body.data.draft);
      assert.equal(refreshes, 1);
    } else {
      assert.equal(result.status, 401);
      assert.equal(result.body.data, undefined);
      assert.doesNotMatch(JSON.stringify(result.body), /synthetic-access|Can you confirm uptime|Prepared/);
      assert.equal((await call(draftPath)).status, 401);
    }
    assert.equal(writes, 0);
  });
}
