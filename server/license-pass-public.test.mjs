import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createInMemoryLicensePassStore, createLicensePass } from "./license-pass.mjs";
import { LICENSE_PASS_CREATE_LEASE_COMMAND, LICENSE_PASS_SETTINGS_COMMAND } from "./license-pass-provider.mjs";

const NOW = Date.parse("2026-09-17T00:00:00.000Z");
const WALLET = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

function harness({ count = 3, readMode = "confirmed", readLeaseCode: readLeaseCodeOverride = null, providerSessionForTenant: providerSessionLookup = null, beforeCreate = async () => {}, now = () => NOW, writeGate = () => ({ enabled: true, reason: "ENABLED" }), rateLimit = null } = {}) {
  const store = createInMemoryLicensePassStore();
  const rows = new Map(Array.from({ length: count }, (_, index) => {
    const id = `license-${index}`;
    return [id, { id, alias: `License ${index}`, isLeased: false, isBound: false, flagged: false, inTransit: false, ownerWalletAddress: WALLET }];
  }));
  const calls = [];
  let leaseVisible = readMode === "confirmed";
  const session = { tenantId: "acct_aaaaaaaa", walletAddress: WALLET, accessToken: "provider-session" };
  const feature = createLicensePass({
    store,
    env: { NODEHUB_LICENSE_PASS_CREATE_HARDENING: "0", NODEHUB_LICENSE_PASS_PILOT_TENANT: "acct_aaaaaaaa" },
    sessions: { requireSession: async () => session, requireTenantSession: async () => session },
    providerSessionForTenant: providerSessionLookup ?? (async () => session),
    readOwnedLicenses: async (_session, ids) => ids.map(id => rows.get(id)).filter(Boolean),
    request: async path => {
      calls.push(path);
      if (path.endsWith("licenses_create_license_lease")) {
        await beforeCreate(path);
        leaseVisible = readMode !== "ambiguous";
      }
    },
    readLeaseCode: readLeaseCodeOverride ?? (async (_session, licenseId) => leaseVisible ? ({ licenseId, leaseCode: "LEASE-CODE-1", startAt: "2026-09-17T00:00:00.000Z", endAt: "2026-10-17T00:00:00.000Z", sharePercentage: 50, minUptimePercentage: 30 }) : null),
    writeGate,
    settingsCommand: { ...LICENSE_PASS_SETTINGS_COMMAND, liveAccepted: true },
    command: { ...LICENSE_PASS_CREATE_LEASE_COMMAND, liveAccepted: true },
    now,
    rateLimit,
  });
  const browserFeature = { ...feature, request: (body, options) => feature.request(body, { origin: "https://partner.example", ...options }) };
  return { feature: browserFeature, store, rows, calls, setLeaseVisible: value => { leaseVisible = value; } };
}

async function published(state, ids = ["license-0", "license-1", "license-2"], hardLimit = 1000) {
  let data = (await state.feature.ownerPassUpdate({}, { action: "create", name: "Public dispenser", policy: { hardLimit, allowedOrigins: ["https://partner.example"] } })).data;
  const update = async (action, body = {}) => {
    data = (await state.feature.ownerPassUpdate({}, { widgetId: data.widget.widgetId, expectedRevision: data.widget.revision, action, ...body })).data;
  };
  await update("publish");
  const token = data.token;
  await update("open");
  await update("add-pool", { licenseIds: ids });
  return { widgetId: data.widget.widgetId, token };
}

describe("public license dispenser", () => {
  test("a rejected token rewrite keeps the previous dispenser lookup", async () => {
    const store = createInMemoryLicensePassStore();
    const hash = "ab".repeat(32);
    const next = "cd".repeat(32);
    await store.writeConfig({ tenantId: "acct_aaaaaaaa", widgetId: "widget_alpha_1", tokenHash: hash });
    await assert.rejects(
      () => store.writeConfig({ tenantId: "acct_bbbbbbbb", widgetId: "widget_beta_01", tokenHash: hash }),
      (error) => error instanceof Error && error.message === "LICENSE_PASS_STORAGE_INVALID",
    );
    assert.equal((await store.readConfigByTokenHash(hash)).tenantId, "acct_aaaaaaaa");
    await store.writeConfig({ tenantId: "acct_aaaaaaaa", widgetId: "widget_alpha_1", tokenHash: next });
    assert.equal(await store.readConfigByTokenHash(hash), null);
    assert.equal((await store.readConfigByTokenHash(next)).widgetId, "widget_alpha_1");
  });

  test("a token alone resolves the dispenser and returns one lease code", async () => {
    const state = harness({ count: 1 });
    const { token } = await published(state, ["license-0"]);
    const issued = await state.feature.request({ token, requestKey: "request-key-token-only-aaaa" }, { clientKey: "198.51.100.40" });
    assert.equal(issued.data.leaseCode, "LEASE-CODE-1");
    assert.equal(JSON.stringify(issued).includes("license-0"), false);
    await assert.rejects(
      () => state.feature.request({ token: "not-the-widget-token-000000", requestKey: "request-key-token-only-bbbb" }, { clientKey: "198.51.100.41" }),
      (error) => error.code === "LICENSE_PASS_TOKEN_INVALID" && error.status === 401,
    );
  });

  test("issues one provider lease and returns only the code plus safe terms", async () => {
    const state = harness({ count: 1 });
    const publicConfig = await published(state, ["license-0"]);
    const body = { ...publicConfig, requestKey: "request-key-public-aaaaaaaa" };
    const first = await state.feature.request(body, { clientKey: "198.51.100.10" });
    assert.deepEqual(Object.keys(first.data).sort(), ["issuedAt", "leaseCode", "leaseEndsAt", "minimumUptimePercentage", "unoSharePercentage", "uloSharePercentage"].sort());
    assert.equal(first.data.leaseCode, "LEASE-CODE-1");
    assert.equal(JSON.stringify(first).includes("license-0"), false);
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
    const replay = await state.feature.request(body, { clientKey: "198.51.100.10" });
    assert.deepEqual(replay.data, first.data);
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
  });

  test("replay is byte-stable and the legacy pass read cannot retrieve the code", async () => {
    let clock = NOW;
    const state = harness({ count: 1, now: () => clock });
    const publicConfig = await published(state, ["license-0"]);
    const body = { ...publicConfig, requestKey: "request-key-replay-stable-aaaa" };
    const first = await state.feature.request(body, { clientKey: "198.51.100.16" });
    clock += 5_000;
    const replay = await state.feature.request(body, { clientKey: "198.51.100.16" });
    assert.deepEqual(replay.data, first.data);
    const passId = (await state.feature.ownerActivity({}, { limit: 10 })).data.reservations[0].passId;
    const legacyRead = await state.feature.readPass(passId, body.requestKey);
    assert.equal(legacyRead.data.leaseCode, null);
    assert.equal(JSON.stringify(legacyRead).includes("LEASE-CODE-1"), false);
  });

  test("the kill switch runs before rate limiting and a limiter outage fails closed", async () => {
    let rateCalls = 0;
    const disabled = harness({ count: 1, writeGate: () => ({ enabled: false, reason: "WRITE_NOT_APPROVED" }), rateLimit: async () => { rateCalls += 1; return true; } });
    const disabledConfig = await published(disabled, ["license-0"]);
    await assert.rejects(
      () => disabled.feature.request({ ...disabledConfig, requestKey: "request-key-kill-switch-aaaa" }, { clientKey: "198.51.100.17" }),
      error => error.code === "LICENSE_PASS_GENERATION_DISABLED" && error.status === 503,
    );
    assert.equal(rateCalls, 0);
    assert.equal(disabled.calls.length, 0);
    assert.equal((await disabled.store.countPool("acct_aaaaaaaa")).available, 1);
    assert.equal((await disabled.store.countPool("acct_aaaaaaaa")).reserved, 0);

    const unavailable = harness({ count: 1, rateLimit: async () => undefined });
    const unavailableConfig = await published(unavailable, ["license-0"]);
    await assert.rejects(
      () => unavailable.feature.request({ ...unavailableConfig, requestKey: "request-key-rate-fail-aaaa" }, { clientKey: "198.51.100.18" }),
      error => error.code === "LICENSE_PASS_RATE_LIMITED" && error.status === 429,
    );
    assert.deepEqual(unavailable.calls, []);
  });

  test("two simultaneous public requests cannot issue the one pool license twice", async () => {
    const state = harness({ count: 1 });
    const publicConfig = await published(state, ["license-0"]);
    const attempts = await Promise.allSettled([
      state.feature.request({ ...publicConfig, requestKey: "request-key-concurrent-aaaa" }, { clientKey: "198.51.100.11" }),
      state.feature.request({ ...publicConfig, requestKey: "request-key-concurrent-bbbb" }, { clientKey: "198.51.100.12" }),
    ]);
    assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
  });

  test("a bad token and an unknown widget do not reserve a license or call U Network", async () => {
    const state = harness({ count: 1 });
    await published(state, ["license-0"]);
    await assert.rejects(
      () => state.feature.request({ token: "not-the-widget-token-000000", requestKey: "request-key-bad-token-aaaa" }, { clientKey: "198.51.100.50" }),
      (error) => error.code === "LICENSE_PASS_TOKEN_INVALID" && error.status === 401,
    );
    await assert.rejects(
      () => state.feature.request({ widgetId: "missingwidget", token: "not-the-widget-token-000000", requestKey: "request-key-bad-widget-aa" }, { clientKey: "198.51.100.51" }),
      (error) => error.code === "LICENSE_PASS_WIDGET_NOT_FOUND" && error.status === 404,
    );
    assert.equal(state.calls.length, 0);
    assert.equal((await state.store.countPool("acct_aaaaaaaa")).available, 1);
    assert.equal((await state.store.countPool("acct_aaaaaaaa")).reserved, 0);
  });

  test("an ambiguous readback quarantines the allocation and never retries create", async () => {
    const state = harness({ count: 1, readMode: "ambiguous" });
    const publicConfig = await published(state, ["license-0"]);
    const body = { ...publicConfig, requestKey: "request-key-ambiguous-aaaa" };
    await assert.rejects(() => state.feature.request(body, { clientKey: "198.51.100.13" }), error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED");
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
    const activity = await state.feature.ownerActivity({}, { limit: 10 });
    assert.equal(activity.data.allocations[0].state, "ambiguous");
    assert.equal((await state.feature.ownerConfig({})).data.pool.disabled, 1);
    await assert.rejects(() => state.feature.request({ ...publicConfig, requestKey: "request-key-ambiguous-bbbb" }, { clientKey: "198.51.100.14" }), error => error.code === "LICENSE_PASS_POOL_EMPTY");
  });

  test("an expired in-flight request with remaining lifetime capacity keeps its original key", async () => {
    let clock = NOW;
    const state = harness({ count: 3, now: () => clock });
    const publicConfig = await published(state, ["license-0", "license-1", "license-2"], 2);
    const body = { ...publicConfig, requestKey: "request-key-expired-flight-aaaa" };
    const claim = await state.feature.claim(body, { origin: "https://partner.example" });
    const reservation = await state.store.readReservationById(claim.data.passId);
    const markerAt = new Date(NOW + 1).toISOString();
    const markerExpiresAt = new Date(NOW + 2 * 60 * 60 * 1000).toISOString();
    assert.equal(await state.store.renewReservation({ reservationId: reservation.reservationId, expectedExpiresAt: reservation.expiresAt, expiresAt: markerExpiresAt, updatedAt: markerAt }), true);
    state.setLeaseVisible(true); // Provider commit occurred before the worker died.
    clock = Date.parse(markerExpiresAt) + 1;

    await assert.rejects(
      () => state.feature.request(body, { clientKey: "198.51.100.21" }),
      error => error.code === "LICENSE_PASS_GENERATION_UNCONFIRMED" && error.status === 502,
    );
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 0, "same-key retry must not repeat provider create");
    const activity = await state.feature.ownerActivity({}, { limit: 10 });
    assert.equal(activity.data.allocations.find(row => row.reservationId === claim.data.passId).state, "ambiguous");
    assert.equal((await state.store.readReservationById(claim.data.passId)).state, "released");
    assert.equal((await state.store.countPool("acct_aaaaaaaa", { widgetId: publicConfig.widgetId })).disabled, 1);

    // hardLimit is two: a separate visitor still has one independent admission.
    // This proves the safe error classification, rather than an exhausted cap,
    // is what retains the crashed caller's durable idempotency key.
    const second = await state.feature.request({ ...publicConfig, requestKey: "request-key-new-visitor-bbbb" }, { clientKey: "198.51.100.22" });
    assert.equal(second.data.leaseCode, "LEASE-CODE-1");
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
    assert.equal((await state.feature.ownerActivity({}, { limit: 10 })).data.reservations.length, 2);
  });

  test("a read-only reconciliation can confirm an ambiguous lease without a second write", async () => {
    const state = harness({ count: 1, readMode: "ambiguous" });
    const publicConfig = await published(state, ["license-0"]);
    const body = { ...publicConfig, requestKey: "request-key-reconcile-aaaa" };
    await assert.rejects(() => state.feature.request(body, { clientKey: "198.51.100.15" }));
    state.setLeaseVisible(true);
    const activity = await state.feature.ownerActivity({}, { limit: 10 });
    const reconciled = await state.feature.ownerReconcile({}, { reservationId: activity.data.allocations[0].reservationId });
    assert.equal(reconciled.data.state, "issued");
    assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
  });

  for (const winnerState of ["in-flight", "assigned"]) test(`a duplicate session-lookup failure preserves the same-key ${winnerState} outcome`, async () => {
    let lookups = 0;
    const lookupEntered = deferred();
    const failLookup = deferred();
    const createEntered = deferred();
    const finishCreate = deferred();
    const state = harness({
      count: 2,
      providerSessionForTenant: async () => {
        if (++lookups === 1) {
          lookupEntered.resolve();
          await failLookup.promise;
          throw new Error("synthetic provider session lookup failure");
        }
        return { tenantId: "acct_aaaaaaaa", walletAddress: WALLET, accessToken: "provider-session" };
      },
      beforeCreate: async () => { createEntered.resolve(); await finishCreate.promise; },
    });
    let delayed;
    let winner;
    try {
      const publicConfig = await published(state, ["license-0", "license-1"], 2);
      const body = { ...publicConfig, requestKey: "request-key-session-race-aaaa" };
      delayed = state.feature.request(body, { clientKey: "198.51.100.31" }).then(value => ({ value }), error => ({ error }));
      await lookupEntered.promise;
      winner = state.feature.request(body, { clientKey: "198.51.100.32" }).then(value => ({ value }), error => ({ error }));
      await createEntered.promise;
      if (winnerState === "assigned") {
        finishCreate.resolve();
        assert.equal((await winner).value.data.leaseCode, "LEASE-CODE-1");
      }
      failLookup.resolve();
      const duplicateResult = await delayed;
      if (winnerState === "in-flight") {
        assert.equal(duplicateResult.error?.code, "LICENSE_PASS_GENERATION_UNCONFIRMED", "an active same-key issuance must retain its key");
      } else {
        assert.equal(duplicateResult.value?.data.leaseCode, "LEASE-CODE-1", "an assigned same-key replay returns the settled code");
      }
      assert.equal(state.calls.filter(path => path.endsWith("licenses_create_license_lease")).length, 1);
      finishCreate.resolve();
      assert.equal((await winner).value.data.leaseCode, "LEASE-CODE-1");
      assert.equal((await state.feature.ownerActivity({}, { limit: 10 })).data.reservations.length, 1);
    } finally {
      failLookup.resolve();
      finishCreate.resolve();
      await Promise.allSettled([delayed, winner].filter(Boolean));
    }
  });

  test("concurrent reconciliations keep a confirmed lease issued", async () => {
    const state = harness({ count: 1, readMode: "ambiguous" });
    const publicConfig = await published(state, ["license-0"]);
    await assert.rejects(() => state.feature.request({ ...publicConfig, requestKey: "request-key-reconcile-race-aaaa" }, { clientKey: "198.51.100.19" }));
    state.setLeaseVisible(true);
    const activity = await state.feature.ownerActivity({}, { limit: 10 });
    const reservationId = activity.data.allocations[0].reservationId;
    const results = await Promise.all([
      state.feature.ownerReconcile({}, { reservationId }),
      state.feature.ownerReconcile({}, { reservationId }),
    ]);
    assert.deepEqual(results.map(result => result.data.state), ["issued", "issued"]);
    const settled = await state.feature.ownerActivity({}, { limit: 10 });
    assert.equal(settled.data.allocations[0].state, "issued");
    assert.equal(settled.data.reservations[0].state, "assigned");
  });

  test("a null readback cannot regress a concurrent confirmed reconciliation", async () => {
    let reads = 0;
    const state = harness({
      count: 1,
      readMode: "ambiguous",
      readLeaseCode: async (_session, licenseId) => {
        reads += 1;
        if (reads === 1) {
          await new Promise(resolve => setImmediate(resolve));
          return null;
        }
        return { licenseId, leaseCode: "LEASE-CODE-1", startAt: "2026-09-17T00:00:00.000Z", endAt: "2026-10-17T00:00:00.000Z", sharePercentage: 50, minUptimePercentage: 30 };
      },
    });
    const publicConfig = await published(state, ["license-0"]);
    await assert.rejects(() => state.feature.request({ ...publicConfig, requestKey: "request-key-reconcile-mixed-aaaa" }, { clientKey: "198.51.100.20" }));
    const activity = await state.feature.ownerActivity({}, { limit: 10 });
    const reservationId = activity.data.allocations[0].reservationId;
    const results = await Promise.all([
      state.feature.ownerReconcile({}, { reservationId }),
      state.feature.ownerReconcile({}, { reservationId }),
    ]);
    assert.equal(results.some(result => result.data.state === "issued"), true);
    const settled = await state.feature.ownerActivity({}, { limit: 10 });
    assert.equal(settled.data.allocations[0].state, "issued");
    assert.equal(settled.data.reservations[0].state, "assigned");
  });
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}
