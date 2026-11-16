import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";

test("admin tool routes are disabled by default and require an owner session when enabled", async () => {
  const origin = "http://localhost:5173";
  let upstreamCalls = 0;
  const call = async (enabled, path) => {
    const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: enabled ? "1" : "0" },
      upstreamFetch: async () => { upstreamCalls++; throw new Error("unexpected upstream"); } });
    return runNodeHandler(handler, new Request(origin + path, { method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json" }, body: "{}" }));
  };
  for (const path of ["/api/license-pass/admin/alias", "/api/license-pass/admin/terms/preview", "/api/license-pass/admin/terms/confirm", "/api/license-pass/admin/extend", "/api/license-pass/admin/bulk-extend"]) {
    assert.equal((await call(false, path)).status, 404);
    assert.equal((await call(true, path)).status, 401);
  }
  assert.equal(upstreamCalls, 0);
});

test("authenticated owner receives review-only extension refusals without provider writes", async () => {
  const origin = "http://localhost:5173";
  const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  const subject = "owner-fixture", wallet = account.address.toLowerCase();
  const upstream = [];
  const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1" },
    upstreamFetch: async input => {
      const url = new URL(input); upstream.push(url.pathname);
      if (url.searchParams.has("grant_type")) return Response.json({ access_token: randomBytes(32).toString("hex"), refresh_token: randomBytes(32).toString("hex"), expires_in: 3600, token_type: "bearer", user: { id: subject } });
      if (url.pathname.endsWith("/user")) return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${wallet}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${wallet}` } }] });
      throw new Error("unexpected provider request");
    } });
  const call = (path, body, cookie = "") => runNodeHandler(handler, new Request(origin + path, { method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json", cookie }, body: JSON.stringify(body) }));
  const challengeResponse = await call("/api/auth/challenge", { address: account.address, chainId: 1 });
  assert.equal(challengeResponse.status, 200);
  const challenge = await challengeResponse.json();
  const challengeCookie = challengeResponse.headers.getSetCookie()[0].split(";")[0];
  const verified = await call("/api/auth/verify", { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }, challengeCookie);
  assert.equal(verified.status, 200);
  const cookie = verified.headers.getSetCookie()[0].split(";")[0];
  for (const path of ["/api/license-pass/admin/extend", "/api/license-pass/admin/bulk-extend"]) {
    const result = await call(path, {}, cookie);
    assert.equal(result.status, 200);
    assert.equal((await result.json()).reasonCode, "EXTEND_REVIEW_ONLY");
  }
  assert.ok(upstream.every(path => path.startsWith("/auth/")));
});
