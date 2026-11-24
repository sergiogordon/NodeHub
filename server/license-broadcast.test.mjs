import test from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  createMessagingBroadcast,
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
  MESSAGING_BROADCAST_AUDIENCE_ROUTE,
  MESSAGING_BROADCAST_CONFIRM_ROUTE,
  MESSAGING_BROADCAST_MAX_RECIPIENTS,
  MESSAGING_BROADCAST_PREVIEW_ROUTE,
  parseMessagingBroadcastAudienceQuery,
} from "./license-broadcast.mjs";
import { ProviderError } from "./provider-http.mjs";

const session = { subjectId: "uno-owner", walletAddress: "0x" + "a".repeat(40), accessToken: "unit-access" };
const ALL_ULOS = MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS;
const BOUND = MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED;

const identity = (id, alias, { isBound = true, isLeased = true } = {}) => ({ id, alias, isBound, isLeased });
const eligible = (uloUserId, extra = {}) => ({
  isEligible: true,
  reason: "OK",
  activeLeaseId: `lease-${uloUserId}`,
  conversationId: null,
  unoUserId: session.subjectId,
  uloUserId,
  unoOptedIn: true,
  uloOptedIn: true,
  ...extra,
});
const ineligible = (reason, extra = {}) => ({
  isEligible: false,
  reason,
  activeLeaseId: extra.licenseId ?? "lease-none",
  conversationId: null,
  unoUserId: session.subjectId,
  uloUserId: "ulo-x",
  unoOptedIn: true,
  uloOptedIn: reason !== "THEIR_OPT_IN_REQUIRED",
  ...extra,
});

function harness({ optIn = true, identities = [], eligibility = {}, liveAccepted = false, ...options } = {}) {
  const state = { session, eligibilityCalls: [], identityCalls: 0, optInCalls: 0 };
  const service = createMessagingBroadcast({
    sessions: { requireSession: async () => { if (!state.session) throw new ProviderError("SIGN_IN_REQUIRED", 401); return state.session; } },
    readMessagingOptIn: async () => { state.optInCalls += 1; return optIn; },
    readLicenseIdentities: async () => { state.identityCalls += 1; return identities; },
    readMessagingEligibility: async (_session, licenseId) => {
      state.eligibilityCalls.push(licenseId);
      const value = eligibility[licenseId];
      if (value instanceof Error) throw value;
      return value ?? [];
    },
    liveAccepted,
    ...options,
  });
  return { state, service };
}

const query = (audience) => new URLSearchParams({ audience });
const envelope = async (service, audience) => service.audience({}, query(audience));

test("the audience query accepts exactly one known audience id", () => {
  assert.equal(parseMessagingBroadcastAudienceQuery(query(ALL_ULOS)), ALL_ULOS);
  assert.equal(parseMessagingBroadcastAudienceQuery(query(BOUND)), BOUND);
  // The parallel client spells the operator audience `all_ulos`; it resolves to
  // the same canonical id every response echoes.
  assert.equal(parseMessagingBroadcastAudienceQuery(query("all_ulos")), ALL_ULOS);
  for (const value of [
    new URLSearchParams(""),
    query("everyone"),
    query(""),
    new URLSearchParams(`audience=${ALL_ULOS}&audience=${BOUND}`),
    new URLSearchParams(`audience=${ALL_ULOS}&page=1`),
  ]) {
    assert.throws(() => parseMessagingBroadcastAudienceQuery(value), { status: 400 });
  }
});

test("the two audiences differ only in how many licenses per operator are selected", async () => {
  const { service, state } = harness({
    identities: [
      identity("license-a", "Alpha"),
      identity("license-b", "Beta"),
      identity("license-c", "Gamma"),
      identity("license-d", "Delta", { isBound: false }),
      identity("license-e", "Epsilon", { isLeased: false }),
    ],
    eligibility: {
      "license-a": [eligible("ulo-1")],
      "license-b": [eligible("ulo-1")],
      "license-c": [eligible("ulo-2")],
    },
  });

  const perLicense = await envelope(service, BOUND);
  assert.equal(perLicense.route, MESSAGING_BROADCAST_AUDIENCE_ROUTE);
  assert.equal(perLicense.state, "ok");
  assert.equal(perLicense.data.audience.id, BOUND);
  assert.deepEqual(perLicense.data.counts, { totalLicenses: 3, eligible: 3, excluded: 0 });
  assert.deepEqual(perLicense.data.audience, {
    id: BOUND,
    boundLeasedLicenses: 3,
    checkedLicenses: 3,
    eligibleLicenses: 3,
    eligibleUlos: 2,
    eligibleUloCountComplete: true,
    excludedLicenses: 0,
    unresolvedLicenses: 0,
    truncated: false,
    maxRecipients: MESSAGING_BROADCAST_MAX_RECIPIENTS,
  });
  assert.deepEqual(perLicense.data.recipients.map((row) => row.licenseId), ["license-a", "license-b", "license-c"]);
  assert.deepEqual(perLicense.data.exclusions, []);

  const perUlo = await envelope(service, ALL_ULOS);
  assert.equal(perUlo.state, "ok");
  assert.equal(perUlo.data.audience.id, ALL_ULOS);
  assert.equal(perUlo.data.audience.boundLeasedLicenses, 3);
  assert.equal(perUlo.data.audience.checkedLicenses, 3);
  // One operator holds license-a and license-b, so the second is dropped as a
  // duplicate rather than addressed twice.
  assert.equal(perUlo.data.audience.eligibleLicenses, 2);
  assert.equal(perUlo.data.audience.eligibleUlos, 2);
  assert.deepEqual(perUlo.data.recipients.map((row) => row.licenseId), ["license-a", "license-c"]);
  assert.deepEqual(perUlo.data.excluded, [{ licenseId: "license-b", alias: "Beta", reason: "DUPLICATE_ULO" }]);
  assert.deepEqual(perUlo.data.exclusions, [{ reason: "DUPLICATE_ULO", count: 1 }]);
  assert.equal(perUlo.data.counts.excluded, 1);
  assert.equal(perUlo.data.counts.excluded, perUlo.data.counts.totalLicenses - perUlo.data.counts.eligible);
  assert.equal(perUlo.data.exclusions.reduce((total, entry) => total + entry.count, 0), perUlo.data.counts.excluded);
  // A complete audience has no truncated remainder, so the two excluded numbers
  // agree there.
  assert.equal(perUlo.data.counts.excluded, perUlo.data.audience.excludedLicenses);

  // Only bound and leased licenses are ever asked about, and each audience read
  // asks about each candidate exactly once.
  assert.deepEqual(state.eligibilityCalls.slice().sort(), ["license-a", "license-a", "license-b", "license-b", "license-c", "license-c"]);
  assert.equal(state.optInCalls, 2);
});

test("every checked license lands in exactly one bucket, and a large audience is bounded and partial", async () => {
  const identities = [];
  const eligibility = {};
  for (let index = 0; index < MESSAGING_BROADCAST_MAX_RECIPIENTS + 5; index += 1) {
    const id = `license-${String(index).padStart(3, "0")}`;
    identities.push(identity(id, `Alias ${index}`));
    eligibility[id] = index === 0 ? [ineligible("THEIR_OPT_IN_REQUIRED")] : [eligible(`ulo-${index}`)];
  }
  const { service, state } = harness({ identities, eligibility });

  const body = await envelope(service, BOUND);
  const audience = body.data.audience;
  assert.equal(body.state, "partial");
  assert.equal(body.reason, "partial_coverage");
  assert.equal(audience.boundLeasedLicenses, MESSAGING_BROADCAST_MAX_RECIPIENTS + 5);
  assert.equal(audience.checkedLicenses, MESSAGING_BROADCAST_MAX_RECIPIENTS);
  assert.equal(audience.truncated, true);
  assert.equal(audience.eligibleLicenses + audience.excludedLicenses + audience.unresolvedLicenses, audience.checkedLicenses);
  assert.equal(audience.eligibleLicenses, MESSAGING_BROADCAST_MAX_RECIPIENTS - 1);
  assert.equal(audience.excludedLicenses, 1);
  assert.equal(body.data.recipients.length, audience.eligibleLicenses);
  assert.equal(body.data.excluded.length, audience.excludedLicenses);
  assert.deepEqual(body.data.coverage, {
    state: "partial",
    reason: "audience_truncated",
    checkedLicenses: MESSAGING_BROADCAST_MAX_RECIPIENTS,
    truncated: true,
    maxRecipients: MESSAGING_BROADCAST_MAX_RECIPIENTS,
  });
  assert.deepEqual(body.data.exclusions, [
    { reason: "AUDIENCE_TRUNCATED", count: 5 },
    { reason: "THEIR_OPT_IN_REQUIRED", count: 1 },
  ]);
  // The flat counts describe the whole candidate set, so the excluded count
  // covers the truncated remainder as well, and the exclusion buckets always
  // reconcile with it.
  assert.equal(body.data.counts.excluded, body.data.counts.totalLicenses - body.data.counts.eligible);
  assert.equal(body.data.counts.excluded, audience.boundLeasedLicenses - audience.eligibleLicenses);
  assert.equal(body.data.exclusions.reduce((total, entry) => total + entry.count, 0), body.data.counts.excluded);
  assert.notEqual(body.data.counts.excluded, audience.excludedLicenses);
  // The bound is a provider-read bound, not just a display bound.
  assert.equal(state.eligibilityCalls.length, MESSAGING_BROADCAST_MAX_RECIPIENTS);
});

test("the account messaging opt-in gates the whole audience before any license is read", async () => {
  const { service, state } = harness({ optIn: false, identities: [identity("license-a", "Alpha")] });
  await assert.rejects(envelope(service, BOUND), { code: "MY_OPT_IN_REQUIRED", status: 409 });
  assert.equal(state.identityCalls, 0);
  assert.equal(state.eligibilityCalls.length, 0);
});

test("an eligibility record naming another UNO stops the audience", async () => {
  const { service } = harness({
    identities: [identity("license-a", "Alpha")],
    eligibility: { "license-a": [{ ...eligible("ulo-1"), unoUserId: "another-uno" }] },
  });
  await assert.rejects(envelope(service, BOUND), { code: "UPSTREAM_SUBJECT_MISMATCH", status: 401 });
});

test("a license whose eligibility cannot be read is unresolved, never selected, and marks coverage partial", async () => {
  const { service } = harness({
    identities: [identity("license-a", "Alpha"), identity("license-b", "Beta")],
    eligibility: {
      "license-a": [eligible("ulo-1")],
      "license-b": new ProviderError("PROVIDER_SCHEMA_INVALID", 502),
    },
  });
  const body = await envelope(service, BOUND);
  assert.equal(body.state, "partial");
  assert.deepEqual(body.sources.map((entry) => entry.state), ["ok", "ok", "error"]);
  assert.equal(body.data.audience.unresolvedLicenses, 1);
  assert.equal(body.data.audience.eligibleLicenses, 1);
  assert.equal(body.data.audience.eligibleLicenses + body.data.audience.excludedLicenses + body.data.audience.unresolvedLicenses, body.data.audience.checkedLicenses);
  assert.deepEqual(body.data.recipients.map((row) => row.licenseId), ["license-a"]);
  assert.deepEqual(body.data.excluded, []);
  assert.deepEqual(body.data.exclusions, [{ reason: "MESSAGING_ELIGIBILITY_UNAVAILABLE", count: 1 }]);
  assert.equal(body.data.counts.excluded, body.data.counts.totalLicenses - body.data.counts.eligible);
  assert.equal(body.data.exclusions.reduce((total, entry) => total + entry.count, 0), body.data.counts.excluded);
  // An unresolved license is counted in the flat totals but is not a concrete
  // checked exclusion, so the two numbers deliberately differ here.
  assert.notEqual(body.data.counts.excluded, body.data.audience.excludedLicenses);
});

test("a license the provider cannot tie to an operator is never selected into the per-operator audience", async () => {
  const rows = [{ ...eligible("ulo-1"), uloUserId: null }];
  const { service } = harness({ identities: [identity("license-a", "Alpha")], eligibility: { "license-a": rows } });

  const perUlo = await envelope(service, ALL_ULOS);
  assert.equal(perUlo.data.audience.eligibleLicenses, 0);
  assert.equal(perUlo.data.audience.eligibleUloCountComplete, true);
  assert.deepEqual(perUlo.data.excluded, [{ licenseId: "license-a", alias: "Alpha", reason: "ULO_IDENTITY_UNAVAILABLE" }]);

  // The same license is still a recipient when the audience is per license; the
  // only thing it cannot do is prove the operator count.
  const perLicense = await envelope(service, BOUND);
  assert.equal(perLicense.data.audience.eligibleLicenses, 1);
  assert.equal(perLicense.data.audience.eligibleUlos, 0);
  assert.equal(perLicense.data.audience.eligibleUloCountComplete, false);
});

test("the audience payload never carries provider lease, participant, or conversation identifiers", async () => {
  const { service } = harness({
    identities: [identity("license-a", "Alpha")],
    eligibility: { "license-a": [eligible("ulo-secret", { activeLeaseId: "lease-secret", conversationId: "conversation-secret" })] },
  });
  const body = await envelope(service, ALL_ULOS);
  const serialized = JSON.stringify(body);
  for (const secret of ["ulo-secret", "lease-secret", "conversation-secret", session.subjectId]) {
    assert.equal(serialized.includes(secret), false, `audience leaked ${secret}`);
  }
  assert.deepEqual(body.data.sample, [{ licenseId: "license-a", alias: "Alpha" }]);
});

test("preview binds the audience and the exact text, then confirm is single-use and fail-closed", async () => {
  const { service } = harness({
    identities: [identity("license-a", "Alpha"), identity("license-b", "Beta")],
    eligibility: { "license-a": [eligible("ulo-1")], "license-b": [eligible("ulo-2")] },
  });
  const preview = await service.preview({}, { audience: ALL_ULOS, body: "  Planned maintenance tonight.  " });
  assert.equal(preview.version, 1);
  assert.equal(preview.ok, true);
  assert.equal(preview.state, "preview");
  assert.equal(preview.audience.id, ALL_ULOS);
  assert.equal(preview.recipients.length, 2);
  assert.equal(preview.audience.eligibleLicenses, 2);
  assert.equal(preview.recipientCount, 2);
  assert.equal(preview.messageLength, "Planned maintenance tonight.".length);
  assert.equal(preview.confirmationRequired, true);
  assert.equal(preview.readbackRequired, true);
  assert.equal(preview.liveAccepted, false);
  assert.match(preview.confirmationId, /^[A-Za-z0-9_-]{43}$/);

  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "LIVE_BROADCAST_NOT_ACCEPTED", status: 503 });
  // The confirmation was consumed, so a replay is invalid rather than a retry.
  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_BROADCAST_CONFIRMATION_INVALID", status: 409 });
});

test("a confirmation belongs to one session and expires", async () => {
  let clock = 0;
  const { service, state } = harness({
    identities: [identity("license-a", "Alpha")],
    eligibility: { "license-a": [eligible("ulo-1")] },
    now: () => clock,
  });
  const preview = await service.preview({}, { audience: BOUND, body: "Hello operators" });

  state.session = { subjectId: "another-uno", walletAddress: "0x" + "b".repeat(40), accessToken: "unit-access" };
  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_BROADCAST_CONFIRMATION_INVALID", status: 409 });
  state.session = session;

  clock = 120001;
  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_BROADCAST_CONFIRMATION_INVALID", status: 409 });
});

test("preview refuses a partial audience and an empty audience", async () => {
  const many = [];
  const eligibility = {};
  for (let index = 0; index < MESSAGING_BROADCAST_MAX_RECIPIENTS + 1; index += 1) {
    const id = `license-${index}`;
    many.push(identity(id, `Alias ${index}`));
    eligibility[id] = [eligible(`ulo-${index}`)];
  }
  const partial = harness({ identities: many, eligibility });
  await assert.rejects(partial.service.preview({}, { audience: BOUND, body: "Too many" }), { code: "MESSAGING_BROADCAST_PARTIAL_AUDIENCE", status: 409 });

  const empty = harness({ identities: [identity("license-a", "Alpha")], eligibility: { "license-a": [ineligible("NO_ACTIVE_LEASE")] } });
  await assert.rejects(empty.service.preview({}, { audience: BOUND, body: "Nobody to reach" }), { code: "MESSAGING_BROADCAST_EMPTY_AUDIENCE", status: 409 });
});

test("preview bodies are exact, and a rejected body never reaches the provider", async () => {
  const { service, state } = harness({
    identities: [identity("license-a", "Alpha")],
    eligibility: { "license-a": [eligible("ulo-1")] },
  });
  for (const body of [
    { audience: BOUND },
    { body: "Missing audience" },
    { audience: BOUND, body: "Extra", page: 1 },
    { audience: "everyone", body: "Unknown audience" },
    { audience: BOUND, body: "" },
    { audience: BOUND, body: "   " },
    { audience: BOUND, body: "x".repeat(5001) },
    { audience: BOUND, body: "bad\u0000message" },
  ]) {
    await assert.rejects(service.preview({}, body), { status: 400 });
  }
  assert.equal(state.eligibilityCalls.length, 0);
  assert.equal(state.optInCalls, 0);
});

test("confirm requires the exact single-key body", async () => {
  const { service } = harness();
  for (const body of [undefined, {}, { confirmationId: "short" }, { confirmationId: "a".repeat(43), extra: true }]) {
    await assert.rejects(service.confirm({}, body), { status: 400 });
  }
});

test("the audience read is rate limited per session", async () => {
  const { service } = harness({
    identities: [identity("license-a", "Alpha")],
    eligibility: { "license-a": [eligible("ulo-1")] },
    rateLimitPerMinute: 1,
  });
  await envelope(service, BOUND);
  await assert.rejects(envelope(service, BOUND), { code: "MESSAGING_BROADCAST_RATE_LIMITED", status: 429 });
});

test("internal audience pagination does not spend the public per-minute limit", async () => {
  const identities = Array.from({ length: 64 }, (_, index) => identity(`license-${String(index).padStart(3, "0")}`, `Operator ${index}`));
  const eligibility = Object.fromEntries(identities.map((row, index) => [row.id, [eligible(`ulo-${index}`)]]));
  const { service } = harness({ identities, eligibility, rateLimitPerMinute: 1 });
  let cursor = null;
  let pages = 0;
  do {
    const page = await service.communityAudienceForSession(session, cursor);
    cursor = page.nextCursor;
    pages += 1;
  } while (cursor);
  assert.equal(pages, 16);
  await envelope(service, BOUND);
  await assert.rejects(envelope(service, BOUND), { code: "MESSAGING_BROADCAST_RATE_LIMITED", status: 429 });
});

test("fixture mode serves the audience and still refuses to send", async (t) => {
  const { createBffServer } = await import("./bff.mjs");
  const origin = "http://localhost:5173";
  const server = createBffServer({
    config: { mode: "fixture", demoSessionEnabled: true, allowedOrigins: [origin] },
    upstreamFetch: async () => { throw new Error("fixture mode must not call upstream"); },
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const response = await fetch(`${baseUrl}${MESSAGING_BROADCAST_AUDIENCE_ROUTE}?audience=${BOUND}`, { headers: { origin } });
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(body.route, MESSAGING_BROADCAST_AUDIENCE_ROUTE);
  assert.equal(body.data.source, "synthetic-fixture");
  assert.equal(body.data.audience.id, BOUND);
  assert.equal(body.data.audience.eligibleLicenses, 1);
  assert.equal(body.data.recipients.length, 1);

  const preview = await fetch(`${baseUrl}${MESSAGING_BROADCAST_PREVIEW_ROUTE}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ audience: ALL_ULOS, body: "Fixture broadcast" }),
  });
  const previewBody = await preview.json();
  assert.equal(preview.status, 200);
  assert.equal(previewBody.state, "preview");
  assert.equal(previewBody.audience.eligibleLicenses, 1);

  const confirm = await fetch(`${baseUrl}${MESSAGING_BROADCAST_CONFIRM_ROUTE}`, {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ confirmationId: previewBody.confirmationId }),
  });
  const confirmBody = await confirm.json();
  assert.equal(confirm.status, 503);
  assert.equal(confirmBody.error.code, "LIVE_BROADCAST_NOT_ACCEPTED");
});

test("the live BFF resolves the audience from the account and confirms it with one mass send", async (t) => {
  const walletAccount = privateKeyToAccount(generatePrivateKey());
  const origin = "http://localhost:5173";
  const subjectId = "unit-user";
  const identities = [
    { id: "license-a", alias: "Alpha", isBound: true, isLeased: true, attested: null },
    { id: "license-b", alias: "Beta", isBound: true, isLeased: true, attested: null },
    { id: "license-c", alias: "Gamma", isBound: false, isLeased: true, attested: null },
  ];
  let writeAttempts = 0;
  let massSends = 0;
  let massPosted = false;
  const upstreamFetch = async (url, options = {}) => {
    const parsed = new URL(url);
    const body = options.body ? JSON.parse(options.body) : undefined;
    if (parsed.pathname === "/auth/v1/token") return Response.json({ access_token: "unit-access", refresh_token: "unit-refresh", expires_in: 3600, token_type: "bearer", user: { id: subjectId } });
    if (parsed.pathname === "/auth/v1/user") {
      const walletSubject = `web3:ethereum:${walletAccount.address.toLowerCase()}`;
      return Response.json({ id: subjectId, identities: [{ id: walletSubject, user_id: subjectId, provider: "web3", identity_data: { sub: walletSubject } }] });
    }
    assert.equal(options.headers.authorization, "Bearer unit-access");
    if (parsed.pathname.endsWith("licenses_get_all_ids")) return Response.json(identities);
    if (parsed.pathname.endsWith("messaging_opt_in_get")) return Response.json(true);
    if (parsed.pathname.endsWith("messaging_mass_message_recipients_get")) {
      return Response.json([
        { licenseId: "license-a", licenseAlias: "Alpha", leaseId: "lease-license-a", conversationId: "conv-a", uloUserId: "ulo-2" },
        { licenseId: "license-b", licenseAlias: "Beta", leaseId: "lease-license-b", conversationId: "conv-b", uloUserId: "ulo-1" },
      ]);
    }
    if (parsed.pathname.endsWith("messaging_contact_eligibility_get")) {
      assert.equal(body.p_role, "uno");
      assert.match(body.p_license_id, /^license-[abc]$/);
      return Response.json([{
        isEligible: true,
        reason: "OK",
        activeLeaseId: `lease-${body.p_license_id}`,
        conversationId: null,
        unoUserId: subjectId,
        uloUserId: body.p_license_id === "license-b" ? "ulo-1" : "ulo-2",
        unoOptedIn: true,
        uloOptedIn: true,
      }]);
    }
    if (parsed.pathname.endsWith("messaging_conversations_list")) {
      if (parsed.searchParams.get("id")?.startsWith("gt.")) return Response.json([]);
      assert.equal(body.p_role, "uno");
      return Response.json([
        { id: "conv-a", licenseId: "license-a", lastMessageBody: massPosted ? "Planned maintenance." : "older", lastMessageAt: new Date().toISOString() },
        { id: "conv-b", licenseId: "license-b", lastMessageBody: massPosted ? "Planned maintenance." : "older", lastMessageAt: new Date().toISOString() },
      ]);
    }
    if (parsed.pathname.endsWith("messaging_mass_message_send")) {
      massSends += 1;
      assert.deepEqual([...body.leaseIds].sort(), ["lease-license-a", "lease-license-b"]);
      assert.equal(body.body, "Planned maintenance.");
      assert.equal(Object.keys(body).sort().join(), "body,leaseIds");
      massPosted = true;
      return Response.json({ sentCount: body.leaseIds.length });
    }
    if (parsed.pathname.endsWith("messaging_send_message") || parsed.pathname.startsWith("/functions/v1/")) writeAttempts += 1;
    throw new Error(`Unexpected upstream path: ${parsed.pathname}`);
  };
  const server = (await import("./bff.mjs")).createBffServer({ config: { mode: "live", allowedOrigins: [origin], messagingLiveAccepted: true, messagingIdempotencyAccepted: true }, upstreamFetch });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  let cookies = "";
  const call = (path, { method = "GET", body, requestOrigin = origin } = {}) => new Promise((resolve, reject) => {
    const headers = { host: "localhost:5173", origin: requestOrigin, ...(cookies ? { cookie: cookies } : {}), ...(body === undefined ? {} : { "content-type": "application/json" }) };
    const req = httpRequest({ hostname: "127.0.0.1", port: server.address().port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => {
        if (res.headers["set-cookie"]) cookies = res.headers["set-cookie"].map((value) => value.split(";")[0]).join("; ");
        resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) });
      });
    });
    req.on("error", reject);
    if (body !== undefined) req.end(JSON.stringify(body)); else req.end();
  });

  assert.equal((await call(`${MESSAGING_BROADCAST_AUDIENCE_ROUTE}?audience=${BOUND}`)).status, 401);
  assert.equal((await call(`${MESSAGING_BROADCAST_AUDIENCE_ROUTE}?audience=${BOUND}`, { requestOrigin: "https://foreign.example" })).status, 403);

  const challenge = await call("/api/auth/challenge", { method: "POST", body: { address: walletAccount.address, chainId: 1 } });
  assert.equal(challenge.status, 200);
  const verify = await call("/api/auth/verify", { method: "POST", body: { message: challenge.body.message, signature: await walletAccount.signMessage({ message: challenge.body.message }) } });
  assert.equal(verify.status, 200);

  const perLicense = await call(`${MESSAGING_BROADCAST_AUDIENCE_ROUTE}?audience=${BOUND}`);
  assert.equal(perLicense.status, 200);
  assert.equal(perLicense.body.route, MESSAGING_BROADCAST_AUDIENCE_ROUTE);
  assert.equal(perLicense.body.data.audience.boundLeasedLicenses, 2);
  assert.equal(perLicense.body.data.audience.eligibleLicenses, 2);
  assert.deepEqual(perLicense.body.data.recipients.map((row) => row.licenseId), ["license-a", "license-b"]);
  assert.doesNotMatch(JSON.stringify(perLicense.body), /unit-access|unit-user|ulo-1|ulo-2|lease-license/);

  const perUlo = await call(`${MESSAGING_BROADCAST_AUDIENCE_ROUTE}?audience=all_ulos`);
  assert.equal(perUlo.status, 200);
  assert.equal(perUlo.body.data.audience.id, ALL_ULOS);
  assert.equal(perUlo.body.data.audience.eligibleLicenses, 2);
  assert.equal(perUlo.body.data.audience.eligibleUlos, 2);

  const invalidQuery = await call(`${MESSAGING_BROADCAST_AUDIENCE_ROUTE}?audience=${BOUND}&page=1`);
  assert.equal(invalidQuery.status, 400);
  assert.equal(invalidQuery.body.error.code, "MESSAGING_BROADCAST_QUERY_INVALID");

  const preview = await call(MESSAGING_BROADCAST_PREVIEW_ROUTE, { method: "POST", body: { audience: BOUND, body: "  Planned maintenance.  " } });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.state, "preview");
  assert.equal(preview.body.audience.eligibleLicenses, 2);
  assert.equal(preview.body.recipients.length, 2);
  assert.equal(preview.body.messageLength, "Planned maintenance.".length);
  assert.equal(preview.body.liveAccepted, true);

  const confirm = await call(MESSAGING_BROADCAST_CONFIRM_ROUTE, { method: "POST", body: { confirmationId: preview.body.confirmationId } });
  assert.equal(confirm.status, 200);
  assert.equal(confirm.body.state, "verified");
  assert.equal(confirm.body.recipientCount, 2);
  assert.equal(confirm.body.acceptedCount, 2);
  assert.equal(confirm.body.failedCount, 0);
  assert.equal(massSends, 1);
  assert.equal(writeAttempts, 0);
});

test("audienceBundle spends one broadcast rate slot for every segment", async () => {
  const identities = [identity("lic-1", "alpha"), identity("lic-2", "beta")];
  const eligibility = { "lic-1": eligible("ulo-1"), "lic-2": eligible("ulo-2") };
  let timestamp = 0;
  const { state, service } = harness({ identities, eligibility, now: () => timestamp });
  const bundle = await service.audienceBundle({});
  assert.equal(bundle.segments.length, 2);
  assert.equal(bundle.snapshots.length, 2);
  assert.equal(state.identityCalls, 2);
  for (let index = 0; index < 11; index++) await service.audienceBundle({});
  await assert.rejects(() => service.audienceBundle({}), { code: "MESSAGING_BROADCAST_RATE_LIMITED" });
});

test("grokAudiencePageForSession dedupes operators across pages", async () => {
  const identities = Array.from({ length: 6 }, (_, index) => identity(`lic-${index + 1}`, `n${index}`));
  const eligibility = Object.fromEntries(identities.map(row => [row.id, [eligible(`ulo-${row.id}`)]]));
  const { service } = harness({ identities, eligibility });
  const first = await service.grokAudiencePageForSession(session, ALL_ULOS, null, []);
  const second = await service.grokAudiencePageForSession(session, ALL_ULOS, first.nextCursor, first.selectedUloIds);
  assert.equal(first.recipients.length + second.recipients.length, second.selectedUloIds.length);
});

test("dashboard confirm sends one mass chunk and never a per-recipient 1:1 message", async () => {
  const ids = Array.from({ length: 12 }, (_, index) => `license-${String(index).padStart(2, "0")}`);
  const rows = ids.map((id) => ({
    licenseId: id,
    licenseAlias: `Alias ${id}`,
    leaseId: `lease-${id}`,
    conversationId: `conv-${id}`,
    uloUserId: `ulo-${id}`,
  }));
  const calls = [];
  const delivered = new Set();
  let clock = Date.parse("2026-10-15T12:00:00.000Z");
  const text = "Planned maintenance tonight.";
  const { service } = harness({
    identities: ids.map((id) => identity(id, `Alias ${id}`)),
    liveAccepted: true,
    now: () => clock,
    rateLimitPerMinute: 1,
    readMassMessageRecipients: async () => rows,
    request: async (path, options) => {
      calls.push({ path, body: options.body });
      if (String(path).includes("messaging_send_message")) throw new Error("broadcast must not use 1:1 send");
      if (String(path).includes("messaging_conversations_list")) {
        if (String(path).includes("&id=gt.")) return [];
        return rows.map((row) => ({
          id: row.conversationId,
          licenseId: row.licenseId,
          lastMessageBody: delivered.has(row.conversationId) ? text : "older",
          lastMessageAt: new Date(clock).toISOString(),
        }));
      }
      if (String(path).includes("messaging_mass_message_send")) {
        for (const leaseId of options.body.leaseIds) delivered.add(`conv-${String(leaseId).slice("lease-".length)}`);
        return { sentCount: options.body.leaseIds.length };
      }
      throw new Error(`unexpected provider path ${path}`);
    },
  });
  const preview = await service.preview({}, { audience: BOUND, body: `  ${text}  ` });
  assert.equal(preview.liveAccepted, true);
  assert.equal(preview.recipientCount, 12);
  const first = await service.confirm({}, { confirmationId: preview.confirmationId });
  assert.equal(first.state, "partial");
  assert.equal(first.chunkSize, 10);
  assert.equal(first.pendingCount, 2);
  assert.equal(first.nextChunkSize, 50);
  assert.match(first.continuationConfirmationId, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(first.retryAfterMs, 10_000);
  const massCalls = calls.filter((call) => String(call.path).includes("messaging_mass_message_send"));
  assert.equal(massCalls.length, 1);
  assert.equal(massCalls[0].body.leaseIds.length, 10);
  assert.equal(massCalls[0].body.body, text);
  assert.equal(calls.some((call) => String(call.path).includes("messaging_send_message")), false);
  await assert.rejects(service.confirm({}, { confirmationId: first.continuationConfirmationId }), { code: "MESSAGING_BROADCAST_RATE_LIMITED", status: 429 });
  clock += 10_000;
  const second = await service.confirm({}, { confirmationId: first.continuationConfirmationId });
  assert.equal(second.state, "verified");
  assert.equal(second.acceptedCount, 12);
  assert.equal(second.failedCount, 0);
  assert.equal(calls.filter((call) => String(call.path).includes("messaging_mass_message_send")).length, 2);
});

test("dashboard confirm treats a verification read failure as unconfirmed and does not resend that chunk", async () => {
  const ids = Array.from({ length: 12 }, (_, index) => `license-${String(index).padStart(2, "0")}`);
  const rows = ids.map((id) => ({
    licenseId: id,
    licenseAlias: id,
    leaseId: `lease-${id}`,
    conversationId: `conv-${id}`,
    uloUserId: `ulo-${id}`,
  }));
  const calls = [];
  let clock = Date.parse("2026-10-15T12:00:00.000Z");
  let sendsSinceRead = 0;
  const { service } = harness({
    identities: ids.map((id) => identity(id, id)),
    liveAccepted: true,
    now: () => clock,
    readMassMessageRecipients: async () => rows,
    request: async (path, options) => {
      calls.push({ path, body: options.body });
      if (String(path).includes("messaging_conversations_list")) {
        if (String(path).includes("&id=gt.")) return [];
        if (sendsSinceRead > 0) {
          sendsSinceRead = 0;
          throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", 502);
        }
        return [];
      }
      if (String(path).includes("messaging_mass_message_send")) {
        sendsSinceRead += 1;
        return { sentCount: options.body.leaseIds.length };
      }
      throw new Error(`unexpected provider path ${path}`);
    },
  });
  const preview = await service.preview({}, { audience: BOUND, body: "Planned maintenance tonight." });
  const first = await service.confirm({}, { confirmationId: preview.confirmationId });
  assert.equal(first.state, "partial");
  assert.equal(first.unconfirmedCount, 10);
  assert.equal(first.acceptedCount, 0);
  assert.equal(first.pendingCount, 2);
  const mass = () => calls.filter((call) => String(call.path).includes("messaging_mass_message_send"));
  assert.equal(mass().length, 1);
  const posted = mass()[0].body.leaseIds;
  clock += 10_000;
  const second = await service.confirm({}, { confirmationId: first.continuationConfirmationId });
  assert.equal(mass().length, 2);
  assert.equal(second.unconfirmedCount, 2);
  for (const leaseId of posted) assert.equal(mass()[1].body.leaseIds.includes(leaseId), false);
});

test("dashboard confirm restores the same confirmation when the provider rate limits the mass call", async () => {
  const rows = [{
    licenseId: "license-a",
    licenseAlias: "Alpha",
    leaseId: "lease-a",
    conversationId: "conv-a",
    uloUserId: "ulo-a",
  }];
  let clock = Date.parse("2026-10-15T12:00:00.000Z");
  let sends = 0;
  const { service } = harness({
    identities: [identity("license-a", "Alpha")],
    liveAccepted: true,
    now: () => clock,
    readMassMessageRecipients: async () => rows,
    request: async (path) => {
      if (String(path).includes("messaging_conversations_list")) return [];
      if (String(path).includes("messaging_mass_message_send")) {
        sends += 1;
        throw new ProviderError("PROVIDER_HTTP_429", 429);
      }
      throw new Error(`unexpected provider path ${path}`);
    },
  });
  const preview = await service.preview({}, { audience: BOUND, body: "Planned maintenance tonight." });
  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_BROADCAST_RATE_LIMITED", status: 429 });
  assert.equal(sends, 1);
  clock += 10_000;
  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_BROADCAST_RATE_LIMITED", status: 429 });
  assert.equal(sends, 1);
  clock += 50_000;
  await assert.rejects(service.confirm({}, { confirmationId: preview.confirmationId }), { code: "MESSAGING_BROADCAST_RATE_LIMITED", status: 429 });
  assert.equal(sends, 2);
});

test("dashboard confirm counts a conversation that already has the body and omits its lease", async () => {
  const rows = ["license-a", "license-b"].map((id) => ({
    licenseId: id,
    licenseAlias: id,
    leaseId: `lease-${id}`,
    conversationId: `conv-${id}`,
    uloUserId: `ulo-${id}`,
  }));
  const text = "Planned maintenance tonight.";
  const calls = [];
  const { service } = harness({
    identities: rows.map((row) => identity(row.licenseId, row.licenseId)),
    liveAccepted: true,
    now: () => Date.parse("2026-10-15T12:00:00.000Z"),
    readMassMessageRecipients: async () => rows,
    request: async (path, options) => {
      calls.push({ path, body: options.body });
      if (String(path).includes("messaging_conversations_list")) {
        if (String(path).includes("&id=gt.")) return [];
        return rows.map((row) => ({
          id: row.conversationId,
          licenseId: row.licenseId,
          lastMessageBody: row.licenseId === "license-a" || calls.some((call) => String(call.path).includes("messaging_mass_message_send")) ? text : "older",
          lastMessageAt: "2026-10-15T12:00:00.000Z",
        }));
      }
      if (String(path).includes("messaging_mass_message_send")) return { sentCount: options.body.leaseIds.length };
      throw new Error(`unexpected provider path ${path}`);
    },
  });
  const preview = await service.preview({}, { audience: BOUND, body: text });
  const result = await service.confirm({}, { confirmationId: preview.confirmationId });
  const mass = calls.filter((call) => String(call.path).includes("messaging_mass_message_send"));
  assert.deepEqual(mass[0].body.leaseIds, ["lease-license-b"]);
  assert.equal(result.state, "verified");
  assert.equal(result.acceptedCount, 2);
  assert.equal(result.failedCount, 0);
});

test("audienceBundleForSession does not read cookies from context", async () => {
  const identities = [identity("lic-1", "alpha")];
  const eligibility = { "lic-1": [eligible("ulo-1")] };
  const { service } = harness({
    identities,
    eligibility,
    sessions: { requireSession: async () => { throw new ProviderError("SIGN_IN_REQUIRED", 401); } },
  });
  const bundle = await service.audienceBundleForSession(session);
  assert.equal(bundle.segments.length, 2);
  assert.equal(bundle.snapshots[0].recipients.length, 1);
});
