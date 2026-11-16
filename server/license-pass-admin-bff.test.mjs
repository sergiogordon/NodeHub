import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { createD1LicensePassStore } from "./storage/d1-license-pass-store.mjs";

test("admin tool routes are disabled by default and require an owner session when enabled", async () => {
  const origin = "http://localhost:5173";
  let upstreamCalls = 0;
  const call = async (enabled, path, authorization = "") => {
    const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: enabled ? "1" : "0" },
      upstreamFetch: async () => { upstreamCalls++; throw new Error("unexpected upstream"); } });
    return runNodeHandler(handler, new Request(origin + path, { method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json", ...(authorization ? { authorization } : {}) }, body: "{}" }));
  };
  for (const path of ["/api/license-pass/admin/alias", "/api/license-pass/admin/terms/preview", "/api/license-pass/admin/terms/confirm", "/api/license-pass/admin/extend", "/api/license-pass/admin/bulk-extend"]) {
    assert.equal((await call(false, path)).status, 404);
    assert.equal((await call(true, path)).status, 401);
    assert.equal((await call(true, path, `Bearer ${randomBytes(32).toString("hex")}`)).status, 401);
  }
  assert.equal(upstreamCalls, 0);
});

test("owner endpoints enforce alias readback and terms confirmation", async t => {
  const db = createSqliteD1(); t.after(() => db.close()); db.exec(readMigrationSql());
  const origin = "http://localhost:5173", account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  let subject = "owner-fixture", activeWallet = account.address.toLowerCase();
  const wallet = activeWallet;
  let alias = "old", writes = 0, mode = "normal";
  const paths = [];
  const env = { DB: db, NODEHUB_STORAGE_KEY: randomBytes(32).toString("hex"), NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: origin, NODEHUB_LICENSE_PASS_ADMIN_TOOLS_ENABLED: "1", UNETWORK_LIVE_MUTATIONS: "1" };
  const upstreamFetch = async (input, options) => {
      const url = new URL(input); paths.push(url.pathname);
      if (url.searchParams.has("grant_type")) return Response.json({ access_token: randomBytes(32).toString("hex"), refresh_token: randomBytes(32).toString("hex"), expires_in: 3600, token_type: "bearer", user: { id: subject } });
      if (url.pathname.endsWith("/user")) return Response.json({ id: subject, identities: [{ id: `web3:ethereum:${activeWallet}`, provider: "web3", user_id: subject, identity_data: { sub: `web3:ethereum:${activeWallet}` } }] });
      if (url.pathname.endsWith("licenses_get_all_ids")) return Response.json([{ id: "license-one", alias, isBound: false, isLeased: false, attested: null }]);
      if (url.pathname.endsWith("licenses_get_licenses")) return Response.json([{ id: "license-one", alias, ownerWalletAddress: wallet, isBound: false, isLeased: false }]);
      if (url.pathname.endsWith("licenses_update_license_alias")) { writes++; if (mode === "refused") return new Response("refused", { status: 409 }); if (mode === "normal") alias = JSON.parse(options.body).alias; return Response.json(true); }
      throw new Error("unexpected provider request");
    };
  const handler = createBffRequestHandler({ env, upstreamFetch });
  const call = (path, body, cookie = "") => runNodeHandler(handler, new Request(origin + path, { method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json", cookie }, body: JSON.stringify(body) }));
  const challengeResponse = await call("/api/auth/challenge", { address: account.address, chainId: 1 });
  const challenge = await challengeResponse.json();
  const verified = await call("/api/auth/verify", { message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }, challengeResponse.headers.getSetCookie()[0].split(";")[0]);
  assert.equal(verified.status, 200);
  const cookie = verified.headers.getSetCookie()[0].split(";")[0];
  const response = await call("/api/license-pass/admin/alias", { licenseId: "license-one", alias: " new " }, cookie);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, "confirmed", `${result.reasonCode} ${paths.join(",")}`);
  assert.equal(alias, "new");
  assert.equal(writes, 1);
  await db.prepare("UPDATE license_pass_admin_write_pacing SET next_write_at = 0").run();
  mode = "stale";
  const mismatch = await call("/api/license-pass/admin/alias", { licenseId: "license-one", alias: "other" }, cookie);
  assert.equal((await mismatch.json()).status, "unconfirmed");
  await db.prepare("UPDATE license_pass_admin_write_pacing SET next_write_at = 0").run();
  mode = "refused";
  const refused = await call("/api/license-pass/admin/alias", { licenseId: "license-one", alias: "other" }, cookie);
  assert.equal((await refused.json()).reasonCode, "PROVIDER_HTTP_409");
  assert.equal(writes, 3);
  const noConfirmation = await call("/api/license-pass/admin/terms/confirm", { previewId: "a".repeat(64), confirm: false }, cookie);
  assert.equal((await noConfirmation.json()).reasonCode, "TERMS_CONFIRM_REQUIRED");
  const unknownPreview = await call("/api/license-pass/admin/terms/confirm", { previewId: "a".repeat(64), confirm: true }, cookie);
  assert.equal((await unknownPreview.json()).reasonCode, "TERMS_PREVIEW_REQUIRED");
  assert.equal(writes, 3);
  // Seed an issued pass through the real D1 adapter and exercise the HTTP
  // preview/confirmation boundary. Reissue remains disabled in this fixture.
  const membership = await db.prepare("SELECT account_id FROM organization_members WHERE subject_id = ?").bind(subject).first();
  const tenantId = membership.account_id, at = new Date().toISOString(), expiresAt = new Date(Date.now() + 900000).toISOString();
  const store = createD1LicensePassStore({ db, storageKey: env.NODEHUB_STORAGE_KEY });
  await store.addPoolEntries([{ tenantId, entryId: "entry-terms", licenseId: "license-terms", alias: null, leaseState: "not_leased", state: "available", addedAt: at, updatedAt: at }]);
  const claimed = await store.claimReservation({ reservation: { tenantId, reservationId: "reservation-terms", widgetId: "widget-terms", claimHash: "f".repeat(64), state: "reserved", leaseCode: null, createdAt: at, updatedAt: at, expiresAt },
    job: { tenantId, jobId: "job-terms", reservationId: "reservation-terms", status: "queued", reason: null, createdAt: at, updatedAt: at } });
  assert.equal(claimed.reserved, true);
  assert.equal(await store.assignReservation({ tenantId, entryId: "entry-terms", reservationId: "reservation-terms", leaseCode: randomBytes(16).toString("hex"), updatedAt: at }), true);
  await db.prepare("UPDATE license_pass_reservations SET owner_subject_id = ?, owner_wallet_address = ? WHERE tenant_id = ? AND reservation_id = ?").bind(subject, wallet, tenantId, "reservation-terms").run();
  const terms = { sharePercentage: 60, durationMonths: 3, minUptimePercentage: 40, marketplaceOn: false };
  const previewResponse = await call("/api/license-pass/admin/terms/preview", { reservationId: "reservation-terms", terms }, cookie);
  const preview = await previewResponse.json();
  assert.equal(preview.status, "preview");
  assert.match(preview.warning, /new code.*12 months.*unbound.*re-claim/i);
  const confirmation = await call("/api/license-pass/admin/terms/confirm", { previewId: preview.previewId, confirm: true }, cookie);
  assert.equal((await confirmation.json()).reasonCode, "REISSUE_DISABLED");
  assert.equal(writes, 3);
  const other = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
  subject = "other-fixture"; activeWallet = other.address.toLowerCase();
  const otherChallengeResponse = await call("/api/auth/challenge", { address: other.address, chainId: 1 });
  const otherChallenge = await otherChallengeResponse.json();
  const otherVerified = await call("/api/auth/verify", { message: otherChallenge.message, signature: await other.signMessage({ message: otherChallenge.message }) }, otherChallengeResponse.headers.getSetCookie()[0].split(";")[0]);
  assert.equal(otherVerified.status, 200);
  const otherCookie = otherVerified.headers.getSetCookie()[0].split(";")[0];
  const foreign = await call("/api/license-pass/admin/alias", { licenseId: "license-one", alias: "other" }, otherCookie);
  assert.equal((await foreign.json()).reasonCode, "ALIAS_OWNER_UNVERIFIED");
  assert.equal(writes, 3);
  // Model an authenticated organization admin whose tenant has a different
  // owner, then reload the tenant as a fresh isolate would.
  const member = await db.prepare("SELECT account_id, organization_id FROM organization_members WHERE subject_id = ?").bind("owner-fixture").first();
  const newOwner = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`).address.toLowerCase();
  await db.prepare("UPDATE accounts SET unetwork_subject = ?, wallet_address = ? WHERE id = ?").bind("replacement-owner", newOwner, member.account_id).run();
  await db.prepare("UPDATE organization_members SET role = 'admin' WHERE account_id = ? AND subject_id = ?").bind(member.account_id, "owner-fixture").run();
  await db.prepare("INSERT INTO organization_members (organization_id, account_id, subject_id, wallet_address, role, created_at) VALUES (?, ?, ?, ?, 'owner', ?)").bind(member.organization_id, member.account_id, "replacement-owner", newOwner, new Date().toISOString()).run();
  const freshHandler = createBffRequestHandler({ env, upstreamFetch });
  for (const path of ["/api/license-pass/admin/alias", "/api/license-pass/admin/terms/preview", "/api/license-pass/admin/terms/confirm", "/api/license-pass/admin/extend", "/api/license-pass/admin/bulk-extend"]) {
    const denied = await runNodeHandler(freshHandler, new Request(origin + path, { method: "POST", headers: { host: "localhost:5173", origin, "content-type": "application/json", cookie }, body: "{}" }));
    assert.equal(denied.status, 403, path);
  }
  assert.equal(writes, 3);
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
