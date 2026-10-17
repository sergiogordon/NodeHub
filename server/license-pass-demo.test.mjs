import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createBffRequestHandler } from "./bff.mjs";
import { createInMemoryLicensePassStore, createLicensePass } from "./license-pass.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { createEncryptedFileWalletSessionStore } from "./wallet-session-store.mjs";

const ORIGIN = "https://localhost:5173";

function call(handler, pathname, { method = "GET", body, cookie } = {}) {
  return runNodeHandler(handler, new Request(`${ORIGIN}${pathname}`, {
    method,
    headers: {
      host: "localhost:5173",
      origin: ORIGIN,
      ...(cookie ? { cookie } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }));
}

function withTimeout(promise, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} hung`)), 2_000)),
  ]);
}

test("public demo License Pass creates a synthetic dispenser and never calls Unetwork", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-demo-license-pass-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sessionFile = join(directory, "sessions.enc");
  const sessionKey = randomBytes(32);
  const sessionHandle = randomBytes(32).toString("base64url");
  const store = createEncryptedFileWalletSessionStore({ filePath: sessionFile, encryptionKey: sessionKey });
  const now = Date.now();
  store.sessions.set(sessionHandle, {
    accessToken: "synthetic-near-expiry-access-token",
    refreshToken: "synthetic-refresh-token",
    accessExpires: now + 1_000,
    origin: ORIGIN,
    subjectId: "synthetic-session-subject",
    walletAddress: "0x1111111111111111111111111111111111111111",
    chainId: 1,
    tenantId: null,
    organizationId: null,
    expires: now + 60 * 60_000,
    refreshing: null,
  });
  store.persist();

  let upstreamCalls = 0;
  const handler = createBffRequestHandler({
    env: {
      NODE_ENV: "development",
      NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1",
      NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0",
      NODEHUB_SESSION_STORE_PATH: sessionFile,
      NODEHUB_SESSION_STORE_KEY: sessionKey.toString("hex"),
    },
    config: { mode: "live", publicDemoEnabled: true, allowedOrigins: [ORIGIN] },
    upstreamFetch: () => {
      upstreamCalls += 1;
      return new Promise(() => {});
    },
  });

  const started = await withTimeout(call(handler, "/api/demo/session"), "demo session");
  assert.equal(started.status, 200);
  const demoCookie = started.headers.get("set-cookie")?.split(";", 1)[0];
  assert.equal(demoCookie, "__Host-nodehub_demo=1");
  const cookie = `${demoCookie}; __Host-nodehub_session=${sessionHandle}`;

  const listed = await withTimeout(call(handler, "/api/license-pass/passes", { cookie }), "demo pass list");
  assert.equal(listed.status, 200, await listed.clone().text());
  const listedBody = await listed.json();
  assert.equal(listedBody.data.walletModeEnabled, true);
  assert.equal(listedBody.data.walletOptions.available, true);
  assert.equal(listedBody.data.walletOptions.defaults.sharePercentage, 50);
  assert.equal(listedBody.data.walletOptions.defaults.durationMonths, 2);
  assert.equal(listedBody.data.walletOptions.defaults.minUptimePercentage, 30);
  assert.equal(listedBody.data.walletOptions.defaults.marketplaceOn, false);
  assert.equal(listedBody.data.walletOptions.groups[0].name, "Demo inventory");
  assert.equal(listedBody.data.walletOptions.groups[0].licenseCount, 2);
  assert.equal(listedBody.data.passes.length, 0);
  assert.equal(upstreamCalls, 0);

  const created = await withTimeout(call(handler, "/api/license-pass/passes", {
    method: "POST",
    cookie,
    body: {
      action: "wallet-create",
      explicitOptIn: true,
      inventoryLimit: 1000,
      groupOverrides: [],
      policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
      name: "License dispenser",
      terms: "Each successful request issues one lease code. Keep it private and redeem it in the official Unetwork app.",
    },
  }), "demo dispenser create");
  assert.equal(created.status, 200, await created.clone().text());
  const createdBody = await created.json();
  const token = createdBody.data.token;
  assert.match(token, /^demo-fake-not-a-real-secret-[0-9a-z]{4}$/);
  assert.equal(createdBody.data.widget.state, "closed");
  assert.equal(createdBody.data.widget.scalableMode, true);
  assert.equal(createdBody.data.widget.explicitOptIn, true);
  assert.equal(createdBody.data.terms.sharePercentage, 50);
  assert.equal(createdBody.data.terms.durationMonths, 2);
  assert.equal(upstreamCalls, 0);

  const reloaded = await withTimeout(call(handler, "/api/license-pass/passes", { cookie }), "demo pass reload");
  assert.equal(reloaded.status, 200);
  const reloadedBody = await reloaded.json();
  assert.equal(reloadedBody.data.token, token);
  assert.equal(reloadedBody.data.widget.widgetId, createdBody.data.widget.widgetId);
  assert.equal(reloadedBody.data.passes.some(pass => pass.scalableMode === true), true);

  const opened = await withTimeout(call(handler, "/api/license-pass/passes", {
    method: "POST",
    cookie,
    body: { action: "open", widgetId: createdBody.data.widget.widgetId, expectedRevision: createdBody.data.widget.revision },
  }), "demo go live");
  assert.equal(opened.status, 200, await opened.clone().text());
  assert.equal((await opened.json()).data.widget.state, "open");
  assert.equal(upstreamCalls, 0);

  const issued = await withTimeout(call(handler, "/api/public/license-pass/request", {
    method: "POST",
    cookie,
    body: { token, requestKey: "demo-request-key-0001", email: "visitor@example.com" },
  }), "demo public request");
  assert.notEqual(issued.status, 200);
  const issuedBody = await issued.json();
  assert.equal(issuedBody.error.code, "LICENSE_PASS_GENERATION_DISABLED");
  assert.equal(issuedBody.data, undefined);
  assert.equal(JSON.stringify(issuedBody).includes("leaseCode"), false);

  const liveRequest = await withTimeout(call(handler, "/api/public/license-pass/request", {
    method: "POST",
    body: { token, requestKey: "demo-request-key-0001", email: "visitor@example.com" },
  }), "live public request");
  assert.notEqual(liveRequest.status, 200);
  const liveBody = await liveRequest.json();
  assert.equal(liveBody.data, undefined);
  assert.equal(upstreamCalls, 0);
});

test("a production demo store refuses issuance before any provider call", async () => {
  let providerCalls = 0;
  const tenantId = "acct_fixture_license_pass_widget_00000000";
  const session = {
    tenantId,
    subjectId: "fixture-uno-user-1",
    walletAddress: "0xd3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3d3",
    accessToken: "fixture-access-token",
  };
  const feature = createLicensePass({
    store: createInMemoryLicensePassStore(),
    sessions: { requireSession: async () => session },
    env: {
      NODE_ENV: "production",
      NODEHUB_LICENSE_PASS_SCALABLE_ENABLED: "1",
      NODEHUB_LICENSE_PASS_ISSUING: "1",
      NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0",
      UNETWORK_LIVE_MUTATIONS: "1",
    },
    resolveTenantOwner: async () => ({ tenantId, subjectId: session.subjectId, walletAddress: session.walletAddress }),
    providerSessionForTenant: async () => session,
    request: () => { providerCalls += 1; throw new Error("provider must not be reached"); },
    readLeaseCode: async () => { providerCalls += 1; return null; },
    createToken: () => "demo-fake-not-a-real-secret-0001",
    readWalletPassOptions: async () => ({
      owner: { subjectId: session.subjectId, walletAddress: session.walletAddress },
      groups: [],
      walletSettings: {
        licenseLeaseDefaultSharePercentage: 50,
        licenseLeaseDefaultDurationMonths: 2,
        licenseLeaseDefaultMinUptimePercentage: 30,
        licenseMarketplaceOn: false,
      },
    }),
  });
  const created = await feature.ownerPassUpdate({}, {
    action: "wallet-create",
    explicitOptIn: true,
    name: "License dispenser",
    terms: "Each successful request issues one lease code. Keep it private and redeem it in the official Unetwork app.",
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
  });
  await assert.rejects(
    () => feature.request({ token: created.data.token, requestKey: "demo-request-key-0001", email: "visitor@example.com" }),
    (error) => error.code === "LICENSE_PASS_DURABLE_STORE_REQUIRED" && error.status === 503,
  );
  assert.equal(providerCalls, 0);
});
