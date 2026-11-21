import assert from "node:assert/strict";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";
import { signGrokBotRequest } from "./ulo-reply-hmac.mjs";
import { createGrokLeaseExtend, extensionCost, parseGrokLeaseExtendBody } from "./grok-lease-extend.mjs";
import { createD1GrokLeaseExtendStore, createMemoryGrokLeaseExtendStore } from "./grok-lease-extend-store.mjs";
import { ProviderError } from "./provider-http.mjs";

const TENANT = `acct_${"a".repeat(32)}`;
const OTHER = `acct_${"b".repeat(32)}`;
const LICENSE = "owned-license-1";
const SECRET = `secret-${"x".repeat(40)}`;
const WALLET = "0x1111111111111111111111111111111111111111";
const NOW = Date.parse("2026-10-23T18:00:00.000Z");
const END = "2027-09-09T00:00:00.000Z";
const NEXT = "2028-09-09T00:00:00.000Z";

function sessionFor(tenantId) {
  return {
    tenantId,
    subjectId: "owner-subject",
    walletAddress: WALLET,
    accessToken: "synthetic-provider-access",
    accessExpires: NOW + 3_600_000,
  };
}

function harness({ endAt = END, bound = true, leased = true, owner = WALLET, price = undefined, response = { error: null }, afterEnd = NEXT } = {}) {
  const calls = [];
  let currentEnd = endAt;
  const liveData = {
    async readAuthenticatedSource(_session, source, _pagination, extra) {
      if (source === "licenses.ids") return [{ id: LICENSE, isBound: bound, isLeased: leased }];
      if (source === "licenses.list") {
        if (extra?.licenseId !== LICENSE) return [];
        return [{ id: LICENSE, alias: "Node", ownerWalletAddress: owner, leaseFrom: "2026-09-09T00:00:00.000Z", leaseTo: currentEnd, ...(price === undefined ? {} : { priceMicros: price }) }];
      }
      if (source === "lease.id-by-license") return { startAt: "2026-09-09T00:00:00.000Z", endAt: currentEnd, sharePercentage: 40, minUptimePercentage: 70 };
      throw new Error(`unexpected source ${source}`);
    },
  };
  const service = createGrokLeaseExtend({
    liveData,
    requireTenantSession: async tenantId => {
      if (tenantId !== TENANT) throw new ProviderError("PROVIDER_SESSION_UNAVAILABLE", 503);
      return sessionFor(tenantId);
    },
    authorizeAccount: () => {},
    request: async (path, options) => {
      calls.push({ path, body: options.body, authorization: options.accessToken });
      assert.equal(path, "/rest/v1/rpc/lease_extension_extend");
      assert.deepEqual(Object.keys(options.body).sort(), ["p_durationMonths", "p_licenseId"]);
      if (response && response.priceMicros) return response;
      currentEnd = afterEnd;
      return response;
    },
    store: createMemoryGrokLeaseExtendStore(),
    config: {
      grokSecret: SECRET,
      allowedHmacTenantIds: [TENANT],
      enabled: true,
    },
    auditLog: { record() {} },
    now: () => NOW,
  });
  return { service, calls };
}

const body = (extra = {}) => ({ tenantId: TENANT, licenseId: LICENSE, idempotencyKey: "extend-key-000001", ...extra });

test("duration defaults to 12 and only 1 through 12 is accepted", () => {
  assert.equal(parseGrokLeaseExtendBody({ tenantId: TENANT, licenseId: LICENSE, preview: true }).durationMonths, 12);
  assert.throws(() => parseGrokLeaseExtendBody({ tenantId: TENANT, licenseId: LICENSE, durationMonths: 0, preview: true }), /LEASE_EXTEND_DURATION_INVALID/);
  assert.throws(() => parseGrokLeaseExtendBody({ tenantId: TENANT, licenseId: LICENSE, durationMonths: 13, preview: true }), /LEASE_EXTEND_DURATION_INVALID/);
  assert.throws(() => parseGrokLeaseExtendBody({ tenantId: TENANT, licenseId: LICENSE, durationMonths: 1.5, preview: true }), /LEASE_EXTEND_DURATION_INVALID/);
});

test("the body cannot name revoke, confirm, transfer, or any other action", () => {
  for (const extra of [{ action: "revoke" }, { action: "extend" }, { confirm: true }, { transfer: true }]) {
    assert.throws(() => parseGrokLeaseExtendBody({ ...body(), preview: true, ...extra }), /LEASE_EXTEND_BODY_INVALID/);
  }
});

test("a missing or foreign tenant never reads the provider", async () => {
  const h = harness();
  await assert.rejects(h.service.preview({ tenantId: OTHER, licenseId: LICENSE, durationMonths: 12, preview: true }), { code: "ULO_REPLY_TENANT_FORBIDDEN" });
  assert.equal(h.calls.length, 0);
});

test("preview returns the current and proposed expiry and does not extend", async () => {
  const h = harness();
  const result = await h.service.preview({ tenantId: TENANT, licenseId: LICENSE, durationMonths: 12, preview: true });
  assert.equal(result.changed, false);
  assert.equal(result.currentLeaseEndAt, END);
  assert.equal(result.proposedLeaseEndAt, NEXT);
  assert.deepEqual(result.cost, { reported: false, micros: "0", zero: true });
  assert.equal(h.calls.length, 0);
});

test("an unowned, unbound, unleased, or expired license is rejected before the provider write", async () => {
  const cases = [
    [harness({ owner: "0x2222222222222222222222222222222222222222" }), "LEASE_EXTEND_LICENSE_NOT_OWNED"],
    [harness({ bound: false }), "LEASE_EXTEND_NOT_BOUND"],
    [harness({ leased: false }), "LEASE_EXTEND_NOT_LEASED"],
    [harness({ endAt: "2020-01-01T00:00:00.000Z" }), "LEASE_EXPIRED"],
  ];
  for (const [h, code] of cases) {
    await assert.rejects(h.service.extend(body()), { code });
    assert.equal(h.calls.length, 0);
  }
});

test("a reported nonzero cost is returned and the extend RPC is not called", async () => {
  const h = harness({ price: 250000 });
  const result = await h.service.extend(body({ durationMonths: 12 }));
  assert.equal(result.refused, true);
  assert.equal(result.errorCode, "LEASE_EXTEND_COST_UNAPPROVED");
  assert.equal(result.cost.micros, "250000");
  assert.equal(result.cost.zero, false);
  assert.equal(h.calls.length, 0);
  const replay = await h.service.extend(body({ durationMonths: 12 }));
  assert.equal(replay.idempotentReplay, true);
  assert.equal(h.calls.length, 0);
});

test("extension cost treats an absent quote as zero and any other reported value as not free", () => {
  assert.equal(extensionCost([{}]).zero, true);
  assert.equal(extensionCost([{ priceMicros: 0 }]).zero, true);
  assert.equal(extensionCost([{ price: "0" }]).zero, true);
  assert.equal(extensionCost([{ cost: "12.50" }]).zero, false);
  assert.equal(extensionCost([{ feeMicros: 1 }]).zero, false);
});

test("an offset timestamp for the same instant still verifies the extension", async () => {
  const h = harness({ afterEnd: "2028-09-09T00:00:00+00:00" });
  const result = await h.service.extend(body({ durationMonths: 12 }));
  assert.equal(result.status, "verified");
  assert.equal(result.leaseEndAt, "2028-09-09T00:00:00+00:00");
  assert.equal(h.calls.length, 1);
});

test("a successful extend is idempotent and a later read shows the new expiry", async () => {
  const h = harness();
  const first = await h.service.extend(body({ durationMonths: 12 }));
  assert.equal(first.status, "verified");
  assert.equal(first.previousLeaseEndAt, END);
  assert.equal(first.leaseEndAt, NEXT);
  assert.equal(first.actor, "grok-bot");
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].body.p_durationMonths, 12);
  assert.equal(h.calls[0].authorization, "synthetic-provider-access");
  const second = await h.service.extend(body({ durationMonths: 12 }));
  assert.equal(second.idempotentReplay, true);
  assert.equal(second.leaseEndAt, NEXT);
  assert.equal(h.calls.length, 1);
  const read = await h.service.read({ tenantId: TENANT, licenseId: LICENSE, idempotencyKey: "extend-key-000001" });
  assert.equal(read.leaseEndAt, NEXT);
  assert.equal(read.record.leaseEndAt, NEXT);
  assert.equal(read.record.actor, "grok-bot");
});

test("the signed route rejects missing auth, bad duration, and a foreign action, and does not call the provider", async t => {
  const calls = [];
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const env = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    DB: db,
    NODEHUB_STORAGE_KEY: "8b".repeat(32),
    UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
    NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
    NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT,
    NODEHUB_GROK_LEASE_EXTEND: "1",
  };
  const handler = createBffRequestHandler({
    env,
    upstreamFetch: async () => { calls.push("upstream"); return Response.json({}); },
  });
  const send = async (path, { method = "POST", payload = body(), sign = true, timestamp = Date.now() } = {}) => {
    const raw = method === "GET" ? "" : JSON.stringify(payload);
    const signedPath = method === "GET" ? path : path.split("?")[0];
    const headers = { host: "localhost:8787", "content-type": "application/json" };
    if (sign) {
      headers["x-grok-timestamp"] = String(timestamp);
      headers["x-grok-signature"] = signGrokBotRequest({ secret: SECRET, timestamp, method, path: signedPath, rawBody: raw });
    }
    const response = await runNodeHandler(handler, new Request(`http://localhost:8787${path}`, {
      method,
      headers,
      ...(method === "GET" ? {} : { body: raw }),
    }));
    return { status: response.status, body: await response.json() };
  };
  const unsigned = await send("/api/automation/leases/extend", { sign: false });
  assert.equal(unsigned.status, 401);
  assert.equal(unsigned.body.error.code, "ULO_REPLY_GROK_AUTH_EXPIRED");
  const forgedAt = Date.now();
  const forgedRaw = JSON.stringify(body({ preview: true }));
  const forged = await runNodeHandler(handler, new Request("http://localhost:8787/api/automation/leases/extend", {
    method: "POST",
    headers: {
      host: "localhost:8787",
      "content-type": "application/json",
      "x-grok-timestamp": String(forgedAt),
      "x-grok-signature": "a".repeat(64),
    },
    body: forgedRaw,
  }));
  const forgedBody = await forged.json();
  assert.equal(forged.status, 401);
  assert.equal(forgedBody.error.code, "ULO_REPLY_GROK_AUTH_INVALID");
  const revoked = await send("/api/automation/leases/extend", { payload: { ...body({ preview: true }), action: "revoke" } });
  assert.equal(revoked.status, 400);
  assert.equal(revoked.body.error.code, "LEASE_EXTEND_BODY_INVALID");
  const duration = await send("/api/automation/leases/extend", { payload: body({ preview: true, durationMonths: 13 }) });
  assert.equal(duration.status, 400);
  assert.equal(duration.body.error.code, "LEASE_EXTEND_DURATION_INVALID");
  const foreign = await send("/api/automation/leases/extend", { payload: { ...body({ preview: true }), tenantId: OTHER } });
  assert.equal(foreign.status, 403);
  assert.equal(foreign.body.error.code, "ULO_REPLY_TENANT_FORBIDDEN");
  const timestamp = Date.now();
  const first = await send("/api/automation/leases/extend", { payload: body({ preview: true }), timestamp });
  assert.equal(first.status, 503);
  assert.equal(first.body.error.code, "PROVIDER_SESSION_UNAVAILABLE");
  const replay = await send("/api/automation/leases/extend", { payload: body({ preview: true }), timestamp });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error.code, "ULO_REPLY_GROK_REPLAY");
  const wallet = await send("/api/licenses/management/confirm", { payload: { confirmationId: "a".repeat(43) }, sign: false });
  assert.notEqual(wallet.status, 200);
  assert.equal(calls.length, 0);
});

test("the durable idempotency row records the actor and both expiries and does not call twice", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const calls = [];
  const reads = { endAt: END };
  const durable = createGrokLeaseExtend({
    liveData: {
      async readAuthenticatedSource(_session, source, _pagination, extra) {
        if (source === "licenses.ids") return [{ id: LICENSE, isBound: true, isLeased: true }];
        if (source === "licenses.list" && extra?.licenseId === LICENSE) return [{ id: LICENSE, ownerWalletAddress: WALLET, leaseFrom: "2026-09-09T00:00:00.000Z", leaseTo: reads.endAt }];
        if (source === "lease.id-by-license") return { endAt: reads.endAt, startAt: "2026-09-09T00:00:00.000Z" };
        throw new Error(source);
      },
    },
    requireTenantSession: async () => ({ tenantId: TENANT, subjectId: "owner-subject", walletAddress: WALLET, accessToken: "synthetic-provider-access" }),
    authorizeAccount: () => {},
    request: async (path, options) => {
      assert.equal(path, "/rest/v1/rpc/lease_extension_extend");
      reads.endAt = NEXT;
      calls.push(options.body);
      return { error: null };
    },
    store: createD1GrokLeaseExtendStore({ db }),
    config: { grokSecret: SECRET, allowedHmacTenantIds: [TENANT], enabled: true },
    now: () => NOW,
  });
  const first = await durable.extend({ tenantId: TENANT, licenseId: LICENSE, durationMonths: 12, idempotencyKey: "durable-key-00001" });
  assert.equal(first.status, "verified");
  assert.equal(first.previousLeaseEndAt, END);
  assert.equal(first.leaseEndAt, NEXT);
  assert.equal(first.actor, "grok-bot");
  const second = await durable.extend({ tenantId: TENANT, licenseId: LICENSE, durationMonths: 12, idempotencyKey: "durable-key-00001" });
  assert.equal(second.idempotentReplay, true);
  assert.equal(calls.length, 1);
  const stored = await durable.read({ tenantId: TENANT, licenseId: LICENSE, idempotencyKey: "durable-key-00001" });
  assert.equal(stored.record.previousLeaseEndAt, END);
  assert.equal(stored.record.leaseEndAt, NEXT);
  assert.equal(stored.leaseEndAt, NEXT);
});

test("the route stays disabled until its own flag is set", async t => {
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const handler = createBffRequestHandler({
    env: {
      NODE_ENV: "development",
      BFF_MODE: "live",
      DB: db,
      NODEHUB_STORAGE_KEY: "8b".repeat(32),
      UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
      NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
      NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT,
    },
    upstreamFetch: async () => { throw new Error("provider must not be called"); },
  });
  const timestamp = Date.now();
  const raw = JSON.stringify(body({ preview: true }));
  const response = await runNodeHandler(handler, new Request("http://localhost:8787/api/automation/leases/extend", {
    method: "POST",
    headers: {
      host: "localhost:8787",
      "content-type": "application/json",
      "x-grok-timestamp": String(timestamp),
      "x-grok-signature": signGrokBotRequest({ secret: SECRET, timestamp, method: "POST", path: "/api/automation/leases/extend", rawBody: raw }),
    },
    body: raw,
  }));
  const payload = await response.json();
  assert.equal(response.status, 503);
  assert.equal(payload.error.code, "LEASE_EXTEND_DISABLED");
});

test("NODEHUB_GROK_BOT_HMAC_SECRET_NEXT lets a caller sign with the next secret during a rotation", async t => {
  const NEXT_SECRET = "q".repeat(48);
  const db = createSqliteD1();
  db.exec(readMigrationSql());
  t.after(() => db.close());
  const baseEnv = {
    NODE_ENV: "development",
    BFF_MODE: "live",
    DB: db,
    NODEHUB_STORAGE_KEY: "8b".repeat(32),
    UNETWORK_ALLOWED_ORIGINS: "http://localhost:8787",
    NODEHUB_GROK_BOT_HMAC_SECRET: SECRET,
    NODEHUB_ULO_REPLY_HMAC_TENANT_IDS: TENANT,
    NODEHUB_GROK_LEASE_EXTEND: "1",
  };
  const sendWith = async (env, secret) => {
    const handler = createBffRequestHandler({ env, upstreamFetch: async () => Response.json({}) });
    const timestamp = Date.now();
    const raw = JSON.stringify(body({ preview: true }));
    const response = await runNodeHandler(handler, new Request("http://localhost:8787/api/automation/leases/extend", {
      method: "POST",
      headers: {
        host: "localhost:8787",
        "content-type": "application/json",
        "x-grok-timestamp": String(timestamp),
        "x-grok-signature": signGrokBotRequest({ secret, timestamp, method: "POST", path: "/api/automation/leases/extend", rawBody: raw }),
      },
      body: raw,
    }));
    return { status: response.status, code: (await response.json()).error?.code };
  };
  // Without the overlap the next secret is just a wrong secret.
  assert.deepEqual(await sendWith(baseEnv, NEXT_SECRET), { status: 401, code: "ULO_REPLY_GROK_AUTH_INVALID" });
  // With it, both secrets get past authentication (and stop at the missing provider session).
  const overlapEnv = { ...baseEnv, NODEHUB_GROK_BOT_HMAC_SECRET_NEXT: NEXT_SECRET };
  assert.deepEqual(await sendWith(overlapEnv, NEXT_SECRET), { status: 503, code: "PROVIDER_SESSION_UNAVAILABLE" });
  assert.deepEqual(await sendWith(overlapEnv, SECRET), { status: 503, code: "PROVIDER_SESSION_UNAVAILABLE" });
  // A short next value is ignored rather than weakening verification.
  assert.deepEqual(await sendWith({ ...baseEnv, NODEHUB_GROK_BOT_HMAC_SECRET_NEXT: "short" }, "short"), { status: 401, code: "ULO_REPLY_GROK_AUTH_INVALID" });
});
