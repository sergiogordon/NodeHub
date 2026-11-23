import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import { createBffServer } from "./bff.mjs";
import { createDemoFixture } from "./demo-fixture.mjs";
import { createEncryptedFileWalletSessionStore } from "./wallet-session-store.mjs";

function start(server) {
  return new Promise((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`));
    server.once("error", reject);
  });
}

function call(base, path, { method = "GET", headers = {}, body } = {}) {
  const target = new URL(path, base);
  return new Promise((resolve, reject) => {
    const request = httpRequest({ hostname: "127.0.0.1", port: target.port, path: `${target.pathname}${target.search}`, method, headers: { host: "localhost:5173", ...headers } }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) responseHeaders.append(name, item);
        }
        resolve(new Response(Buffer.concat(chunks), { status: response.statusCode, headers: responseHeaders }));
      });
    });
    request.on("error", reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

test("the demo fixture has a useful fleet, reward history, and multiple conversations", async () => {
  const fixture = createDemoFixture(Date.parse("2026-09-17T12:00:00.000Z"));
  assert.equal(fixture.licenses.list.length, 1000);
  assert.equal(fixture.licenses.list.filter(row => row.isLeased).length, 781);
  assert.equal(fixture.licenses.list.filter(row => row.isBound).length, 781);
  assert.equal(fixture.licenses.list.filter(row => row.isLeased && row.isBound === false).length, 1);
  assert.equal(fixture.rewards.dailyStatistics.length, 180);
  assert.equal(fixture.rewards.allocations.length, 23450);
  assert.equal(fixture.statistics.licenseDaily.length, 180);
  assert.equal(fixture.statistics.licensePerformance.length, 1000);
  assert.equal(fixture.messaging.length, 781);
  assert.ok(fixture.statistics.fleetSummary[0].flaggedLicenses > 0);
  const completedMicros = fixture.rewards.allocations.filter(row => row.completedAt).reduce((total, row) => total + Number(row.amountMicros), 0);
  const averagePerLeasedLicensePerDay = completedMicros / 30 / 781 / 1_000_000;
  assert.ok(averagePerLeasedLicensePerDay > 0.57 && averagePerLeasedLicensePerDay < 0.62);
});

test("the loopback demo serves the richer fixture through the real BFF routes", async t => {
  const server = createBffServer({ config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: ["http://localhost:5173"] }, upstreamFetch: async () => { throw new Error("demo fixture must not call upstream"); } });
  const base = await start(server);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const headers = { origin: "http://localhost:5173" };
  const read = async path => {
    const response = await fetch(`${base}${path}`, { headers });
    assert.equal(response.status, 200, path);
    return response.json();
  };

  const [summary, licenses, statistics, inventory, allocations, messaging, dailyAllocations, history, management, earningCounts, fleetPerformance] = await Promise.all([
    read("/api/dashboard/summary"),
    read("/api/licenses?page=1"),
    read("/api/statistics?page=1"),
    read("/api/licenses/inventory"),
    read("/api/rewards/allocations?page=1"),
    read("/api/licenses/messaging?licenseId=demo-license-02&page=1"),
    read("/api/rewards/daily-allocations"),
    read("/api/licenses/history?licenseId=demo-license-02&days=30"),
    read("/api/licenses/management?licenseId=demo-license-02&page=1"),
    read("/api/statistics/earning-licenses"),
    read("/api/statistics/fleet-performance"),
  ]);
  assert.equal(summary.data.licenseSummary.totalLicensesCount, 1000);
  assert.equal(summary.data.daily.length, 180);
  assert.equal(licenses.data.licenses.length, 1000);
  assert.equal(statistics.data.licensePerformance.length, 1000);
  assert.equal(statistics.data.licenseDaily.length, 180);
  assert.equal(inventory.data.licenses.length, 1000);
  assert.equal(allocations.data.allocations.length, 23450);
  assert.equal(messaging.data.licenseId, "demo-license-02");
  assert.equal(messaging.data.conversation.messages.length, 1);
  let dailyBatch = dailyAllocations.data;
  const dailyDates = new Set(dailyBatch.daily.map(row => row.date));
  let batches = 1;
  while (dailyBatch.coverage.state !== "complete" && batches < 20) {
    const query = new URLSearchParams({ offset: String(dailyBatch.coverage.nextOffset), anchor: dailyBatch.coverage.anchor, asOf: dailyBatch.coverage.fetchedAt, pageSize: String(dailyBatch.coverage.pageSize) });
    const next = await read(`/api/rewards/daily-allocations?${query}`);
    dailyBatch = next.data;
    for (const row of dailyBatch.daily) dailyDates.add(row.date);
    batches += 1;
  }
  assert.equal(dailyBatch.coverage.state, "complete");
  assert.equal(dailyBatch.coverage.allocationCount, 23450);
  assert.ok(batches <= 8);
  assert.equal(dailyDates.size, 30);
  assert.equal(history.data.daily.length, 30);
  assert.equal(history.data.licenseId, "demo-license-02");
  assert.equal(management.data.licenseId, "demo-license-02");
  assert.equal(management.data.source, "synthetic-fixture");
  assert.equal(earningCounts.data.last30Days, 781);
  assert.equal(fleetPerformance.data.totalLicenses, 1000);
  assert.equal(fleetPerformance.data.rows.length, 1000);
});

test("the HTTPS public demo cookie keeps live mode on synthetic reads", async t => {
  let upstreamCalls = 0;
  const server = createBffServer({
    config: { mode: "live", publicDemoEnabled: true, allowedOrigins: ["https://localhost:5173"] },
    upstreamFetch: async () => { upstreamCalls += 1; throw new Error("public demo must not call upstream"); },
  });
  const base = await start(server);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const headers = { host: "localhost:5173", origin: "https://localhost:5173" };

  const startResponse = await call(base, "/api/demo/session", { headers });
  assert.equal(startResponse.status, 200);
  assert.match(startResponse.headers.get("set-cookie") ?? "", /^__Host-nodehub_demo=1; Path=\/; HttpOnly; SameSite=Lax; Max-Age=3600; Secure$/);
  const cookie = startResponse.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);

  const demoHeaders = { ...headers, cookie };
  const session = await call(base, "/api/session", { headers: demoHeaders }).then(response => response.json());
  assert.equal(session.data.authenticated, true);
  assert.equal(session.data.demo, true);
  assert.equal(session.data.source, "synthetic-fixture");

  const [summary, statistics, inventory] = await Promise.all([
    call(base, "/api/dashboard/summary", { headers: demoHeaders }).then(response => response.json()),
    call(base, "/api/statistics?page=1", { headers: demoHeaders }).then(response => response.json()),
    call(base, "/api/licenses/inventory", { headers: demoHeaders }).then(response => response.json()),
  ]);
  const currentDay = new Date().toISOString().slice(0, 10);
  const expectedLeaseTo = new Date(Date.parse(`${currentDay}T00:00:00.000Z`) + 120 * 86_400_000).toISOString();
  assert.equal(summary.data.source, "synthetic-fixture");
  assert.equal(statistics.data.source, "synthetic-fixture");
  assert.equal(statistics.data.licenseDaily.at(-1).date, currentDay);
  assert.equal(inventory.data.source, "synthetic-fixture");
  assert.equal(inventory.data.licenses.find(row => row.id === "fixture-license-1")?.leaseTo, expectedLeaseTo);
  assert.equal(upstreamCalls, 0);

  const scanStart = await call(base, "/api/licenses/messaging/scan", { method: "POST", headers: { ...demoHeaders, "content-type": "application/json" }, body: "{}" }).then(response => response.json());
  assert.equal(scanStart.data.run.state, "running");
  let scanStatus;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    scanStatus = await call(base, `/api/licenses/messaging/scan/status?runId=${encodeURIComponent(scanStart.data.run.runId)}`, { headers: demoHeaders }).then(response => response.json());
    if (scanStatus.data.run.state !== "running") break;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  assert.equal(scanStatus.data.run.state, "completed");
  assert.equal(scanStatus.data.items[0].licenseId, "fixture-license-1");
  assert.match(scanStatus.data.items[0].alias, /^Synthetic license/);

  const clearResponse = await call(base, "/api/demo/session", { method: "DELETE", headers: demoHeaders });
  assert.equal(clearResponse.status, 200);
  assert.match(clearResponse.headers.get("set-cookie") ?? "", /^__Host-nodehub_demo=; Path=\/; HttpOnly; SameSite=Lax; Max-Age=0; Secure$/);
  const signedOut = await call(base, "/api/session", { headers }).then(response => response.json());
  assert.equal(signedOut.data.authenticated, false);
  assert.equal(signedOut.data.source, "unetwork");

  const crossOrigin = await call(base, "/api/demo/session", { headers: { ...headers, origin: "https://evil.example" } });
  assert.equal(crossOrigin.status, 403);
});

test("License Pass replay skips public-demo session refresh and persistence", async t => {
  const directory = mkdtempSync(join(tmpdir(), "nodehub-replay-session-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const sessionFile = join(directory, "sessions.enc");
  const sessionKey = randomBytes(32);
  const sessionHandle = randomBytes(32).toString("base64url");
  const origin = "https://localhost:5173";
  const store = createEncryptedFileWalletSessionStore({ filePath: sessionFile, encryptionKey: sessionKey });
  const now = Date.now();
  store.sessions.set(sessionHandle, {
    accessToken: "synthetic-near-expiry-access-token",
    refreshToken: "synthetic-refresh-token",
    accessExpires: now + 1_000,
    origin,
    subjectId: "synthetic-session-subject",
    walletAddress: "0x1111111111111111111111111111111111111111",
    chainId: 1,
    tenantId: null,
    organizationId: null,
    expires: now + 60 * 60_000,
    refreshing: null,
  });
  store.persist();
  const before = readFileSync(sessionFile);
  let upstreamCalls = 0;
  const server = createBffServer({
    env: {
      ...process.env,
      BFF_MODE: "live",
      NODE_ENV: "test",
      NODEHUB_SESSION_STORE_PATH: sessionFile,
      NODEHUB_SESSION_STORE_KEY: sessionKey.toString("hex"),
    },
    config: { mode: "live", publicDemoEnabled: true, allowedOrigins: [origin] },
    upstreamFetch: async () => { upstreamCalls += 1; throw new Error("replay must not resolve the dashboard session"); },
  });
  const base = await start(server);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const response = await call(base, "/api/public/license-pass/replay", {
    method: "POST",
    headers: {
      host: "localhost:5173",
      origin,
      cookie: `__Host-nodehub_demo=1; __Host-nodehub_session=${sessionHandle}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ token: "synthetic-replay-token", requestKey: "synthetic-replay-key-00000001" }),
  });
  assert.equal(response.status, 409);
  assert.equal(upstreamCalls, 0);
  assert.deepEqual(readFileSync(sessionFile), before);
});

test("the public demo answers billing reads without ending the demo session", async t => {
  let upstreamCalls = 0;
  const server = createBffServer({
    config: { mode: "live", publicDemoEnabled: true, allowedOrigins: ["https://localhost:5173"] },
    upstreamFetch: async () => { upstreamCalls += 1; throw new Error("public demo must not call upstream"); },
  });
  const base = await start(server);
  t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const headers = { host: "localhost:5173", origin: "https://localhost:5173" };
  const startResponse = await call(base, "/api/demo/session", { headers });
  const cookie = startResponse.headers.get("set-cookie")?.split(";", 1)[0];
  assert.ok(cookie);
  const demoHeaders = { ...headers, cookie };

  // A 401 here made the client treat the demo as a signed-out session.
  const status = await call(base, "/api/billing/status", { headers: demoHeaders });
  assert.equal(status.status, 200);
  const statusBody = await status.json();
  assert.equal(statusBody.data.mode, "disabled");
  assert.equal(statusBody.data.configured, false);
  assert.equal(statusBody.data.checkoutAvailable, false);
  assert.equal(statusBody.data.portalAvailable, false);
  assert.equal(statusBody.data.currentPlan.id, "free");
  assert.deepEqual(statusBody.data.availablePlans, []);
  assert.match(statusBody.data.configurationMessage, /demo/i);

  const invoices = await call(base, "/api/billing/invoices", { headers: demoHeaders });
  assert.equal(invoices.status, 200);
  assert.deepEqual((await invoices.json()).data, { invoices: [], available: false });

  // Writes stay refused, with a code that is not a sign-in failure.
  const checkout = await call(base, "/api/billing/checkout", {
    method: "POST",
    headers: { ...demoHeaders, "content-type": "application/json", "idempotency-key": "demo-checkout-1" },
    body: JSON.stringify({ planId: "pro" }),
  });
  assert.equal(checkout.status, 403);
  assert.equal((await checkout.json()).error.code, "BILLING_DEMO_UNAVAILABLE");

  // Without the demo cookie, billing still requires a real session.
  const anonymous = await call(base, "/api/billing/status", { headers });
  assert.equal(anonymous.status, 401);
  assert.equal(upstreamCalls, 0);
});
