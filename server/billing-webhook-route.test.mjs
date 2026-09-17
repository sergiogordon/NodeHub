/**
 * End-to-end proof that `POST /api/billing/webhook` is wired to the billing
 * boundary, that it verifies the Stripe signature before touching tenant state,
 * and that a verified event actually changes the plan the rest of the app reads.
 */
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { createHmac, randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import { createBffServer } from "./bff.mjs";
import { BILLING_MAX_BODY_BYTES } from "./billing-limits.mjs";

const SECRET = "whsec_route_test_secret";
const ORIGIN = "http://localhost:5173";

function sign(body, secret = SECRET, timestampSeconds = Math.floor(Date.now() / 1000)) {
  const digest = createHmac("sha256", secret).update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
}

// Node's fetch may replace a caller-supplied Host header, and the sign-in flow
// checks it, so requests go through the raw HTTP client.
const request = (url, init = {}) => new Promise((resolve, reject) => {
  const req = httpRequest(url, { method: init.method ?? "GET", headers: init.headers }, res => {
    const chunks = [];
    res.on("data", chunk => chunks.push(chunk));
    res.on("error", reject);
    res.on("end", () => {
      const headers = new Headers();
      for (const [key, value] of Object.entries(res.headers)) for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) headers.append(key, item);
      resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers }));
    });
  });
  req.on("error", reject);
  req.end(init.body);
});

async function start(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
const subject = "billing-route-subject";

function liveUpstream() {
  return async (url) => {
    const parsed = new URL(url);
    if (parsed.searchParams.get("grant_type")) {
      return Response.json({ access_token: "billing-access", refresh_token: "billing-refresh", expires_in: 3600, token_type: "bearer", user: { id: subject } });
    }
    if (parsed.pathname.endsWith("/user")) {
      const identity = `web3:ethereum:${account.address.toLowerCase()}`;
      return Response.json({ id: subject, identities: [{ id: identity, provider: "web3", user_id: subject, identity_data: { sub: identity } }], user: { id: subject } });
    }
    throw new Error(`unexpected upstream call: ${url}`);
  };
}

function subscriptionEvent(id, accountId, overrides = {}) {
  return JSON.stringify({
    id,
    type: "customer.subscription.updated",
    data: {
      object: {
        id: "sub_route_test",
        customer: "cus_route_test",
        status: "active",
        current_period_end: 1_900_000_000,
        metadata: { nodehubAccountId: accountId, nodehubPlanId: "operator" },
        ...overrides,
      },
    },
  });
}

// A placeholder that survives `JSON.stringify` byte-for-byte, so the padding
// arithmetic below is exact for ASCII.
const PAD = "PAD_TOKEN_0123456789";

/** A signed-event-shaped body of exactly `bytes` bytes. */
function sizedSubscriptionEvent(id, accountId, bytes) {
  const shell = subscriptionEvent(id, accountId, {
    metadata: { nodehubAccountId: accountId, nodehubPlanId: "operator", pad: PAD },
  });
  // The filler replaces the placeholder, so the body grows by its length minus
  // the placeholder's.
  return shell.replace(PAD, "x".repeat(bytes - Buffer.byteLength(shell) + PAD.length));
}

describe("billing webhook route", () => {
  let server;
  let baseUrl;
  let authenticatedHeaders;
  let accountId;

  before(async () => {
    server = createBffServer({
      config: { mode: "live", allowedOrigins: [ORIGIN] },
      env: { STRIPE_WEBHOOK_SECRET: SECRET },
      upstreamFetch: liveUpstream(),
    });
    baseUrl = await start(server);

    const sessionHeaders = { host: "localhost:5173", origin: ORIGIN, "content-type": "application/json" };
    const challengeResponse = await request(`${baseUrl}/api/auth/challenge`, {
      method: "POST",
      headers: sessionHeaders,
      body: JSON.stringify({ address: account.address, chainId: 1 }),
    });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const verified = await request(`${baseUrl}/api/auth/verify`, {
      method: "POST",
      headers: { ...sessionHeaders, cookie: challengeResponse.headers.get("set-cookie").split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
    });
    assert.equal(verified.status, 200, `sign-in failed: ${await verified.clone().text()}`);
    authenticatedHeaders = { host: "localhost:5173", origin: ORIGIN, cookie: verified.headers.getSetCookie()[0].split(";")[0] };
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    accountId = session.data.accountId;
    assert.match(accountId, /^acct_/);
    assert.equal(session.data.planId, "pilot");
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("rejects a non-POST method", async () => {
    const response = await request(`${baseUrl}/api/billing/webhook`, { headers: { host: "localhost:5173" } });
    assert.equal(response.status, 405);
    assert.equal((await response.json()).error.code, "METHOD_NOT_ALLOWED");
  });

  it("rejects an unsigned body", async () => {
    const body = subscriptionEvent("evt_unsigned", accountId);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json" },
      body,
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "BILLING_SIGNATURE_REQUIRED");
  });

  it("rejects a body whose signature does not match its contents", async () => {
    const body = subscriptionEvent("evt_tampered", accountId);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body.replace("operator", "pro")) },
      body,
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, "BILLING_SIGNATURE_INVALID");
  });

  it("reads exactly the shared billing body cap rather than a private copy of it", async () => {
    // The route buffers the body and the verifier hashes it, so both have to
    // agree on the cap. This drives the real route at both sides of the byte:
    // a body the verifier accepts must not be refused by the reader, and one
    // byte more must be refused here rather than buffered and hashed first.
    const atCap = sizedSubscriptionEvent("evt_route_at_cap", accountId, BILLING_MAX_BODY_BYTES);
    assert.equal(Buffer.byteLength(atCap, "utf8"), BILLING_MAX_BODY_BYTES);
    const accepted = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(atCap) },
      body: atCap,
    });
    assert.equal(accepted.status, 200);
    assert.equal((await accepted.json()).data.state, "applied");

    const overCap = sizedSubscriptionEvent("evt_route_over_cap", accountId, BILLING_MAX_BODY_BYTES + 1);
    const rejected = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(overCap) },
      body: overCap,
    });
    assert.equal(rejected.status, 413);
    assert.equal((await rejected.json()).error.code, "BILLING_BODY_TOO_LARGE");
  });

  it("applies a verified event, is idempotent on replay, and blocks event reuse with different content", async () => {
    const body = subscriptionEvent("evt_route_applied", accountId);
    const headers = { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body) };

    const applied = await request(`${baseUrl}/api/billing/webhook`, { method: "POST", headers, body });
    assert.equal(applied.status, 200);
    assert.equal((await applied.json()).data.state, "applied");

    // The change is visible through the product's own session read, not only in
    // the webhook response.
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.planId, "operator");
    assert.equal(session.data.subscriptionStatus, "active");

    const replay = await request(`${baseUrl}/api/billing/webhook`, { method: "POST", headers, body });
    assert.equal(replay.status, 200);
    assert.equal((await replay.json()).data.state, "duplicate");

    const conflictingBody = subscriptionEvent("evt_route_applied", accountId, { status: "past_due" });
    const conflicting = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { ...headers, "stripe-signature": sign(conflictingBody) },
      body: conflictingBody,
    });
    assert.equal(conflicting.status, 409);
    assert.equal((await conflicting.json()).error.code, "BILLING_EVENT_CONFLICT");
  });

  it("a verified event for an unknown account is refused by the tenant directory", async () => {
    const body = subscriptionEvent("evt_unknown_account", `acct_${"z".repeat(32)}`);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body) },
      body,
    });
    assert.equal(response.status, 404);
    assert.equal((await response.json()).error.code, "BILLING_TENANT_NOT_FOUND");
  });

  it("deletion cancels the subscription the product reads", async () => {
    const body = subscriptionEvent("evt_route_deleted", accountId);
    const deleted = body.replace("customer.subscription.updated", "customer.subscription.deleted");
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(deleted) },
      body: deleted,
    });
    assert.equal(response.status, 200);
    const session = await (await request(`${baseUrl}/api/session`, { headers: authenticatedHeaders })).json();
    assert.equal(session.data.subscriptionStatus, "canceled");
  });
});

describe("billing webhook route without a configured secret", () => {
  let server;
  let baseUrl;

  before(async () => {
    // `env` is explicit so this case tests a deployment without the secret, not
    // whatever the ambient process environment happens to contain.
    server = createBffServer({ config: { mode: "live", allowedOrigins: [ORIGIN] }, env: {}, upstreamFetch: liveUpstream() });
    baseUrl = await start(server);
  });

  after(async () => {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  });

  it("stays disabled rather than accepting an unverified event", async () => {
    const body = subscriptionEvent("evt_no_secret", `acct_${"a".repeat(32)}`);
    const response = await request(`${baseUrl}/api/billing/webhook`, {
      method: "POST",
      headers: { host: "localhost:5173", "content-type": "application/json", "stripe-signature": sign(body) },
      body,
    });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, "BILLING_SIGNATURE_VERIFIER_NOT_CONFIGURED");
  });
});
