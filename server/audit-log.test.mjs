import { assertPrivatePathSync } from "./private-file.mjs";
/**
 * The audit boundary, and the wiring that feeds it.
 *
 * The unit half proves the rules: which events exist, what a row is allowed to
 * carry, and that a credential cannot survive normalization even when a caller
 * puts it in a field that is otherwise legal.
 *
 * The second half drives the real BFF over a real SQLite database behind the D1
 * API, because the wiring is the part that has to be true end to end: a real
 * signed-in session writes an account and a login row exactly once, a failed
 * exchange writes a failed-login row with no account, a Stripe delivery writes
 * the change and the replay, a refusal writes the denial — and an
 * `audit_events` table that cannot be written changes none of those responses.
 *
 * `node:sqlite` is required for the second half; that half skips itself when the
 * runtime does not provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { createCipheriv, createHmac, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { privateKeyToAccount } from "viem/accounts";
import {
  AUDIT_EVENT_TYPES,
  AUDIT_METADATA_FIELDS,
  MAX_METADATA_BYTES,
  createAuditLog,
  normalizeAuditEvent,
} from "./audit-log.mjs";
import { createBffRequestHandler } from "./bff.mjs";
import { runNodeHandler } from "./runtime/http-bridge.mjs";
import { MAX_EVENTS, createAuditStore, createEncryptedFileAuditStore } from "./storage/audit-store.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const ACCOUNT_A = `acct_${"2".repeat(32)}`;
const ACCOUNT_B = `acct_${"3".repeat(32)}`;
const ORIGIN = "http://localhost:5173";
const STORAGE_KEY = "9d".repeat(32);
const WEBHOOK_SECRET = "whsec_audit_boundary_test";
const TEST_STRIPE_KEY = "sk_test_audit_boundary";
const TEST_OPERATOR_PRICE = "price_auditoperator";
const TEST_PRO_PRICE = "price_auditpro";
// Every migration, in order: the BFF builds every durable adapter for this
// deployment shape, so a fixture that stops at `0001` is missing a table the
// request path now reads and fails on `no such table: fleet_scan_jobs`.
const MIGRATION = readMigrationSql();
const SUBJECT = "audit-subject-one";
const MESSAGE_ASSIST_ROUTE = "/api/licenses/messaging/assist/draft";

// Credential-shaped values, assembled rather than written literally so the
// repository's own secret scanners do not have to reason about a fixture.
const JWT = `eyJ${"d".repeat(20)}.${"e".repeat(24)}.${"f".repeat(20)}`;
// A `eyJ`-prefixed triple that is short enough to pass the code-shape check, so
// the case below fails only because it is a credential.
const SHORT_JWT = `eyJ${"a".repeat(10)}.${"b".repeat(10)}.${"c".repeat(10)}`;
const SIGNATURE = `0x${"ab".repeat(65)}`;
const WALLET = `0x${"cd".repeat(20)}`;
const HMAC_KEY = "7f".repeat(32);
const SIWE = `unitynodes.io wants you to sign in with your Ethereum account:\n${WALLET}\n\nSign in to NodeHub.`;

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./storage/d1-sqlite-shim.mjs"));
} catch (error) {
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

function spyStore({ onRecord = null } = {}) {
  const calls = [];
  return {
    calls,
    record(event) {
      calls.push(event);
      if (onRecord) onRecord(event);
    },
  };
}

describe("audit boundary", () => {
  it("audits exactly the documented events and nothing else", () => {
    // The deployment's complete event list, in its stable order.
    assert.deepEqual(AUDIT_EVENT_TYPES, [
      "account_created",
      "account_settings_saved",
      "login_success",
      "login_failed",
      "session_refreshed",
      "session_refresh_failed",
      "logout",
      "subscription_changed",
      "fleet_scan_started",
      "fleet_scan_completed",
      "agent_session_started",
      "agent_action_prepared",
      "agent_action_decided",
      "agent_action_finished",
      "agent_lease_review",
      "agent_lease_batch",
      "agent_lease_revoke",
      "message_assist_used",
      "ai_run_denied",
      "message_scan_started",
      "message_scan_discovered",
      "message_scan_completed",
      "billing_event_processed",
      "billing_webhook_rejected",
      "billing_action",
      "authorization_denied",
      "license_pass_published",
      "license_pass_widget_credentials_updated",
      "license_pass_pool_updated",
      "license_pass_ready_limit_updated",
      "license_pass_generation_refused",
      "license_pass_generation_completed",
      "license_pass_claimed",
      "license_pass_revoked",
      "lease_revoke_verified",
      "ulo_reply_poll_started",
      "ulo_reply_poll_completed",
      "ulo_reply_poll_skipped",
      "ulo_reply_message_skipped",
      "ulo_reply_draft_queued",
      "ulo_reply_manual_compose_queued",
      "ulo_reply_resolve_completed",
      "ulo_reply_draft_approved",
      "ulo_reply_draft_rejected",
      "ulo_reply_send_verified",
      "ulo_reply_send_failed",
      "grok_broadcast_draft_created",
      "grok_broadcast_send_progress",
      "grok_broadcast_send_completed",
      "grok_broadcast_mass_audience_verified",
      "grok_broadcast_mass_audience_mismatch",
      "grok_lease_extended",
    ]);
    // A name nobody writes is still refused, so the list above is a boundary and
    // not just a description.
    for (const foreign of ["session_revoked", "fleet_scan_queued", "session_refresh_rejected"]) {
      assert.equal(AUDIT_EVENT_TYPES.includes(foreign), false);
    }
    // Every event's metadata is a short list of named fields, which is the whole
    // reason a caller cannot add a field of its own later.
    for (const [eventType, fields] of Object.entries(AUDIT_METADATA_FIELDS)) {
      assert.ok(fields.length > 0 && fields.length <= 3, `${eventType} has ${fields.length} fields`);
      assert.equal(new Set(fields).size, fields.length);
    }
  });

  it("refuses an unknown event type instead of storing it", () => {
    const store = spyStore();
    const log = createAuditLog({ store, report: () => {} });
    log.record({ eventType: "session_revoked", accountId: null, metadata: { reason: "SIGN_OUT" } });
    log.record({ eventType: "login-failed", accountId: null, metadata: {} });
    log.record({});
    assert.deepEqual(store.calls, []);
    assert.deepEqual(log.stats(), { recorded: 0, refused: 3, failed: 0, droppedFields: 0 });
  });

  it("keeps only the fields its event type allows", () => {
    const reported = [];
    const store = spyStore();
    const log = createAuditLog({ store, report: event => reported.push(event) });
    const metadata = { chainId: 8453, origin: "http://localhost:5173", planId: "pilot", accessToken: JWT, message: SIWE, walletAddress: WALLET };
    log.record({ eventType: "login_success", accountId: ACCOUNT_A, metadata });

    assert.equal(store.calls.length, 1);
    assert.deepEqual(store.calls[0], {
      eventType: "login_success",
      accountId: ACCOUNT_A,
      metadata: { chainId: 8453, origin: "http://localhost:5173", planId: "pilot" },
    });
    assert.deepEqual(log.stats(), { recorded: 1, refused: 0, failed: 0, droppedFields: 3 });
    assert.deepEqual(reported, [{ event: "audit_fields_dropped", eventType: "login_success", droppedFields: 3 }]);
    // The distinction the column is for: what was dropped is counted and named,
    // never stored and never echoed.
    assert.equal(JSON.stringify(reported).includes(JWT), false);
    assert.equal(JSON.stringify(store.calls).includes(SIWE), false);
    assert.equal(JSON.stringify(store.calls).includes(WALLET), false);

    // The record is a copy: a caller mutating its own object afterwards cannot
    // change what the trail holds.
    metadata.chainId = 1;
    assert.equal(store.calls[0].metadata.chainId, 8453);
  });

  it("refuses a credential-shaped value even in an allowlisted field", () => {
    const cases = [
      ["login_failed", { reason: SIGNATURE }],
      ["login_failed", { reason: JWT }],
      ["login_failed", { reason: WALLET }],
      ["authorization_denied", { capability: "account.read", reason: SIWE }],
      ["login_success", { origin: `${ORIGIN}/?token=${JWT}` }],
      ["billing_event_processed", { eventId: HMAC_KEY, state: "applied" }],
      ["billing_webhook_rejected", { reason: SIGNATURE }],
      ["billing_action", { action: "checkout", state: JWT }],
      ["message_assist_used", { route: "draft", quantity: -1 }],
      ["message_assist_used", { route: "draft", quantity: 1.5 }],
      ["login_success", { chainId: 0 }],
      ["logout", { upstreamRevoked: "yes" }],
      // The three events this change adds are refused on the same terms: a raw
      // key in a status, a JWT in a status, a wallet or a token in the origin.
      ["fleet_scan_started", { status: HMAC_KEY }],
      ["fleet_scan_completed", { status: SHORT_JWT, durationMs: 1200 }],
      ["fleet_scan_completed", { status: "succeeded", durationMs: SIGNATURE }],
      ["session_refreshed", { origin: WALLET }],
      ["session_refreshed", { origin: `${ORIGIN}/?token=${JWT}` }],
    ];
    for (const [eventType, metadata] of cases) {
      const normalized = normalizeAuditEvent({ eventType, accountId: null, metadata });
      assert.equal(normalized.droppedFields > 0, true, `${JSON.stringify(metadata)} must be refused`);
      assert.equal(
        [SIGNATURE, JWT, SHORT_JWT, WALLET, HMAC_KEY].some(secret => JSON.stringify(normalized.metadata).includes(secret)),
        false,
      );
    }
    // The legitimate neighbours of those values are still accepted, so the guard
    // is a shape check rather than a blanket ban on short strings.
    assert.deepEqual(
      normalizeAuditEvent({ eventType: "message_assist_used", accountId: null, metadata: { route: "batch", quantity: 0 } }).metadata,
      { route: "batch", quantity: 0 },
    );
    assert.deepEqual(
      normalizeAuditEvent({ eventType: "logout", accountId: null, metadata: { upstreamRevoked: false } }).metadata,
      { upstreamRevoked: false },
    );
    assert.deepEqual(
      normalizeAuditEvent({ eventType: "session_refreshed", accountId: null, metadata: { origin: ORIGIN } }).metadata,
      { origin: ORIGIN },
    );
    assert.deepEqual(
      normalizeAuditEvent({ eventType: "session_refresh_failed", accountId: null, metadata: { origin: ORIGIN, errorCode: "PROVIDER_HTTP_400", body: "secret" } }).metadata,
      { origin: ORIGIN, errorCode: "PROVIDER_HTTP_400" },
    );
    assert.deepEqual(
      normalizeAuditEvent({ eventType: "fleet_scan_completed", accountId: null, metadata: { status: "failed", durationMs: 120_000 } }).metadata,
      { status: "failed", durationMs: 120_000 },
    );
    assert.deepEqual(
      normalizeAuditEvent({ eventType: "fleet_scan_started", accountId: null, metadata: { status: "running" } }).metadata,
      { status: "running" },
    );
    // An elapsed time that cannot be a scan is dropped rather than stored: the
    // bound is a day, and the two neighbours are the empty and the impossible
    // value.
    for (const durationMs of [86_400_001, -1, 1.5, "1200", null]) {
      assert.deepEqual(
        normalizeAuditEvent({ eventType: "fleet_scan_completed", accountId: null, metadata: { status: "succeeded", durationMs } }).metadata,
        { status: "succeeded" },
        `${JSON.stringify(durationMs)} must not be recorded as a duration`,
      );
    }
  });

  it("refuses an oversized metadata object instead of inspecting it", () => {
    const store = spyStore();
    const log = createAuditLog({ store, report: () => {} });
    const metadata = {};
    for (let index = 0; index < 33; index += 1) metadata[`field${index}`] = index;
    log.record({ eventType: "login_failed", accountId: null, metadata });
    assert.deepEqual(store.calls, []);
    assert.equal(log.stats().refused, 1);

    // A single over-long value is dropped at the field, not accepted and
    // truncated: half an error code is not an error code.
    assert.deepEqual(normalizeAuditEvent({ eventType: "billing_event_processed", accountId: null, metadata: { eventId: "e".repeat(4096) } }).metadata, {});
    assert.deepEqual(normalizeAuditEvent({ eventType: "billing_webhook_rejected", accountId: null, metadata: { reason: "BILLING_SIGNATURE_INVALID", rawBody: "payload" } }).metadata, { reason: "BILLING_SIGNATURE_INVALID" });
    assert.deepEqual(normalizeAuditEvent({ eventType: "billing_action", accountId: ACCOUNT_A, metadata: { action: "checkout", state: "failed", reason: "BILLING_REQUEST_INVALID", signature: SIGNATURE } }).metadata, { action: "checkout", state: "failed", reason: "BILLING_REQUEST_INVALID" });

    // And the column bound holds by construction: the longest value each field
    // kind accepts, in every event, still encodes far inside `MAX_METADATA_BYTES`.
    // Deliberately not hex-only: a 64-character hex string is refused as a key
    // shape, which is the behaviour the case above relies on.
    const longest = { eventId: "z".repeat(255), reason: "R".repeat(64), errorCode: "G".repeat(64), action: "x".repeat(64), planId: "p".repeat(32), status: "s".repeat(64), state: "q".repeat(64), route: "r".repeat(64), purpose: "u".repeat(64), capability: "y".repeat(64), conversationId: `conv-${"a".repeat(200)}`, correlationId: `corr_${"c".repeat(200)}`, origin: `https://${"o".repeat(180)}.example`, chainId: 8453, quantity: 1_000_000, durationMonths: 1_000_000, durationMs: 86_400_000, upstreamRevoked: true };
    for (const eventType of AUDIT_EVENT_TYPES) {
      const metadata = Object.fromEntries(AUDIT_METADATA_FIELDS[eventType].map(field => [field, longest[field]]));
      const normalized = normalizeAuditEvent({ eventType, accountId: ACCOUNT_A, metadata });
      assert.ok(JSON.stringify(normalized.metadata).length < MAX_METADATA_BYTES, `${eventType} must fit the column bound`);
      assert.equal(normalized.droppedFields, 0, `${eventType} must accept the longest legal value of every field it declares`);
    }
  });

  it("only ever names a real account, and never promotes a wrong string into the column", () => {
    const store = spyStore();
    const log = createAuditLog({ store, report: () => {} });
    log.record({ eventType: "logout", accountId: null, metadata: {} });
    log.record({ eventType: "login_failed", metadata: { reason: "SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID" } });
    log.record({ eventType: "logout", accountId: WALLET, metadata: {} });
    log.record({ eventType: "logout", accountId: "acct_too-short", metadata: {} });
    log.record({ eventType: "logout", accountId: ACCOUNT_B, metadata: {} });

    assert.deepEqual(store.calls.map(call => call.accountId), [null, null, null, null, ACCOUNT_B]);
    assert.deepEqual(log.stats(), { recorded: 5, refused: 0, failed: 0, droppedFields: 2 });
  });

  it("swallows a write failure and reports it without the metadata", () => {
    const reported = [];
    const store = spyStore({ onRecord: () => { throw Object.assign(new Error("AUDIT_STORE_CAPACITY_EXCEEDED"), { code: "AUDIT_STORE_CAPACITY_EXCEEDED" }); } });
    const log = createAuditLog({ store, report: event => reported.push(event) });

    assert.doesNotThrow(() => log.record({ eventType: "login_failed", accountId: null, metadata: { reason: "WALLET_SIGNATURE_INVALID" } }));
    assert.deepEqual(log.stats(), { recorded: 0, refused: 0, failed: 1, droppedFields: 0 });
    assert.deepEqual(reported, [{ event: "audit_write_failed", eventType: "login_failed", code: "AUDIT_STORE_CAPACITY_EXCEEDED" }]);

    // A store that is not a store is a construction error, not a silent no-op:
    // a boundary that could be built around nothing would report every event as
    // recorded while writing none of them.
    assert.throws(() => createAuditLog({}), /AUDIT_LOG_STORE_INVALID/);
    assert.throws(() => createAuditLog({ store: {} }), /AUDIT_LOG_STORE_INVALID/);
    assert.throws(() => createAuditLog({ store: spyStore(), report: 5 }), /AUDIT_LOG_REPORT_INVALID/);
  });

  it("cannot be made to throw by a hostile input object", () => {
    const log = createAuditLog({ store: spyStore(), report: () => {} });
    const hostile = { eventType: "login_failed", accountId: null, get metadata() { throw new Error("BOOM"); } };
    assert.doesNotThrow(() => log.record(hostile));
    assert.doesNotThrow(() => log.record({ eventType: "login_failed", accountId: null, metadata: { get reason() { throw new Error("BOOM"); } } }));
    assert.doesNotThrow(() => log.record({ eventType: "login_failed", accountId: null, metadata: Object.assign(Object.create(null), { reason: "SIGN_IN_REQUIRED" }) }));
    assert.equal(log.stats().recorded, 1, "only the well-formed event reached the store");
  });
});

describe("the Node profile's audit store", () => {
  let directory;
  const key = Buffer.from(HMAC_KEY, "hex");

  beforeEach(() => { directory = mkdtempSync(join(tmpdir(), "nodehub-audit-")); });
  afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

  /** An encrypted envelope this adapter did not write. */
  function seal(filePath, encryptionKey, events) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", encryptionKey, iv);
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ version: 1, events }), "utf8"), cipher.final()]);
    writeFileSync(filePath, JSON.stringify({ version: 1, iv: iv.toString("base64"), authTag: cipher.getAuthTag().toString("base64"), ciphertext: ciphertext.toString("base64") }), { mode: 0o600 });
  }

  it("keeps the in-memory trail append-only and bounded, with no lifecycle to await", () => {
    const store = createAuditStore();
    // Neither lifecycle call exists: the write already completed synchronously,
    // so the storage registry has nothing to hydrate or flush for this adapter.
    assert.equal("hydrate" in store, false);
    assert.equal("flush" in store, false);
    store.record({ eventType: "logout", accountId: null, metadata: { upstreamRevoked: true } });
    assert.equal(store.events.length, 1);
    assert.equal(Object.isFrozen(store), true);

    // The bound fails loudly at the cap rather than evicting the oldest rows: a
    // trail that silently forgets its first events is worse than one that says
    // it is full, and the boundary counts the refusal.
    const full = createAuditStore({ events: Array.from({ length: MAX_EVENTS }, (_, index) => ({
      id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      accountId: null,
      eventType: "logout",
      metadata: { upstreamRevoked: true },
      createdAt: "2026-01-01T00:00:00.000Z",
    })) });
    assert.throws(() => full.record({ eventType: "logout", accountId: null, metadata: {} }), /AUDIT_STORE_CAPACITY_EXCEEDED/);
    assert.equal(full.events.length, MAX_EVENTS);
  });

  it("writes an encrypted file that a second adapter reads back, and rejects a foreign one", () => {
    const filePath = join(directory, "audit.enc");
    const store = createEncryptedFileAuditStore({ filePath, encryptionKey: key, now: () => Date.parse("2026-05-02T10:00:00.000Z") });
    store.record({ eventType: "login_failed", accountId: null, metadata: { reason: "WALLET_SIGNATURE_MISMATCH" } });
    store.record({ eventType: "account_created", accountId: ACCOUNT_A, metadata: { planId: "pilot" } });

    // The file is an envelope, not a log: neither the event type nor the reason
    // is readable without the key.
    assertPrivatePathSync(filePath);
    const raw = readFileSync(filePath, "utf8");
    for (const plaintext of ["login_failed", "WALLET_SIGNATURE_MISMATCH", ACCOUNT_A]) {
      assert.equal(raw.includes(plaintext), false, `the file must not contain ${plaintext}`);
    }

    const reopened = createEncryptedFileAuditStore({ filePath, encryptionKey: key });
    assert.deepEqual(reopened.events.map(event => event.eventType), ["login_failed", "account_created"]);
    assert.deepEqual(reopened.events[0].metadata, { reason: "WALLET_SIGNATURE_MISMATCH" });
    assert.equal(reopened.events[0].createdAt, "2026-05-02T10:00:00.000Z");

    // A different key, and a record whose metadata carries a field the rules
    // would drop, are both refused as a whole file: a partly-believed trail is
    // not a trail.
    const other = join(directory, "other.enc");
    writeFileSync(other, raw, { mode: 0o600 });
    assert.throws(() => createEncryptedFileAuditStore({ filePath: other, encryptionKey: Buffer.from("a1".repeat(32), "hex") }), /AUDIT_STORE_INVALID/);
    const tampered = join(directory, "tampered.enc");
    seal(tampered, key, [{ id: "00000000-0000-4000-8000-000000000001", accountId: null, eventType: "login_failed", metadata: { reason: "SIGN_IN_REQUIRED", accessToken: JWT }, createdAt: "2026-05-02T10:00:00.000Z" }]);
    assert.throws(() => createEncryptedFileAuditStore({ filePath: tampered, encryptionKey: key }), /AUDIT_STORE_INVALID/);
    assert.throws(() => createEncryptedFileAuditStore({ filePath: "relative.enc", encryptionKey: key }), /AUDIT_STORE_PATH_INVALID/);
    assert.throws(() => createEncryptedFileAuditStore({ filePath: join(directory, "x.enc"), encryptionKey: Buffer.alloc(8) }), /AUDIT_STORE_KEY_INVALID/);
  });
});

describe("audit wiring end to end", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  const account = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);

  let db;
  let handler;
  let currentStripeSubscription = null;

  function upstream() {
    return async (url) => {
      const parsed = new URL(url);
      const identity = `web3:ethereum:${account.address.toLowerCase()}`;
      if (parsed.searchParams.get("grant_type")) {
        return Response.json({ access_token: `access-${SUBJECT}`, refresh_token: `refresh-${SUBJECT}`, expires_in: 3600, token_type: "bearer", user: { id: SUBJECT } });
      }
      if (parsed.pathname.endsWith("/user")) {
        return Response.json({ id: SUBJECT, identities: [{ id: identity, provider: "web3", user_id: SUBJECT, identity_data: { sub: identity } }], user: { id: SUBJECT } });
      }
      throw new Error(`unexpected upstream call: ${url}`);
    };
  }

  function envFor(database = db) {
    return {
      NODE_ENV: "development",
      BFF_MODE: "live",
      UNETWORK_ALLOWED_ORIGINS: ORIGIN,
      NODEHUB_STORAGE_KEY: STORAGE_KEY,
      STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
      STRIPE_BILLING_MODE: "test",
      STRIPE_SECRET_KEY: TEST_STRIPE_KEY,
      STRIPE_PRICE_OPERATOR: TEST_OPERATOR_PRICE,
      STRIPE_PRICE_PRO: TEST_PRO_PRICE,
      DB: database,
    };
  }

  async function billingStripeFetch(url, init) {
    assert.equal(init.headers.authorization, `Bearer ${TEST_STRIPE_KEY}`);
    assert.equal(new URL(url).pathname, "/v1/subscriptions/sub_audit");
    if (!currentStripeSubscription) throw new Error("missing test subscription state");
    return Response.json(currentStripeSubscription);
  }

  function build(database = db) {
    return createBffRequestHandler({
      env: envFor(database),
      upstreamFetch: upstream(),
      stripeFetch: billingStripeFetch,
    });
  }

  // A sign-in that hands out a token expiring in one second, so the very next
  // authorized read enters the refresh path instead of an hour from now. The
  // rotation can be answered normally (the control) or refused (the negative
  // case), and the refusal is what a provider returns for a spent refresh token.
  function rotatingUpstream({ refreshRefused = false, identityFor = () => true } = {}) {
    return async (url) => {
      const parsed = new URL(url);
      const identity = `web3:ethereum:${account.address.toLowerCase()}`;
      if (parsed.searchParams.get("grant_type") === "refresh_token") {
        if (refreshRefused) return Response.json({ error: "invalid_grant" });
        return Response.json({ access_token: `access-rotated-${SUBJECT}`, refresh_token: `refresh-rotated-${SUBJECT}`, expires_in: 3600, token_type: "bearer", user: { id: SUBJECT } });
      }
      if (parsed.searchParams.get("grant_type")) {
        return Response.json({ access_token: `access-${SUBJECT}`, refresh_token: `refresh-${SUBJECT}`, expires_in: 1, token_type: "bearer", user: { id: SUBJECT } });
      }
      if (parsed.pathname.endsWith("/user")) {
        if (!identityFor()) return Response.json({ id: SUBJECT, identities: [], user: { id: SUBJECT } });
        return Response.json({ id: SUBJECT, identities: [{ id: identity, provider: "web3", user_id: SUBJECT, identity_data: { sub: identity } }], user: { id: SUBJECT } });
      }
      throw new Error(`unexpected upstream call: ${url}`);
    };
  }

  // The fleet-performance route reads two sources: the wallet's membership list
  // and the paged per-license rows. These are the shapes the live-data contracts
  // validate, so the scan under test is the real one.
  const FLEET_ROWS = Object.freeze(["license-1", "license-2", "license-3"].map((licenseId, index) => ({
    licenseId, alias: null, nodeId: `node-${index}`, groups: [], leased: false, bound: true, flagged: false,
    uptime7d: 0.9, ups24hMicros: index, ups7dMicros: index * 2, ups30dMicros: index * 3, upsAllMicros: index * 4, totalCount: 3,
  })));
  const FLEET_MEMBERSHIP = Object.freeze(FLEET_ROWS.map(row => ({ id: row.licenseId, alias: null, isBound: true, isLeased: false, attested: null })));
  const FLEET_ROUTE = "/api/statistics/fleet-performance";

  function upstreamWithFleet({ rows = () => FLEET_ROWS } = {}) {
    const base = upstream();
    return async (url, options) => {
      const parsed = new URL(url);
      if (parsed.searchParams.get("grant_type") || parsed.pathname.endsWith("/user")) return base(url, options);
      if (parsed.pathname.endsWith("licenses_get_all_ids")) return Response.json(FLEET_MEMBERSHIP);
      if (parsed.pathname.endsWith("statistics_license_performance")) {
        // The provider client serializes the built request before it reaches
        // `fetch`, which is what a real endpoint would receive.
        const body = typeof options?.body === "string" ? JSON.parse(options.body) : options?.body ?? {};
        return Response.json(rows().slice(body.pageOffset, body.pageOffset + body.pageLimit));
      }
      throw new Error(`unexpected upstream call: ${url}`);
    };
  }

  function call(target, pathname, { method = "GET", headers = {}, body } = {}) {
    return runNodeHandler(target, new Request(`${ORIGIN}${pathname}`, { method, headers, body }));
  }

  async function signIn(target, signature = null) {
    const challengeResponse = await call(target, "/api/auth/challenge", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ address: account.address, chainId: 8453 }),
    });
    assert.equal(challengeResponse.status, 200);
    const challenge = await challengeResponse.json();
    const verified = await call(target, "/api/auth/verify", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", cookie: challengeResponse.headers.getSetCookie()[0].split(";")[0] },
      body: JSON.stringify({ message: challenge.message, signature: signature ?? await account.signMessage({ message: challenge.message }) }),
    });
    return verified;
  }

  function stripeSignature(body, timestampSeconds = Math.floor(Date.now() / 1000)) {
    const digest = createHmac("sha256", WEBHOOK_SECRET).update(`${timestampSeconds}.${body}`, "utf8").digest("hex");
    return `t=${timestampSeconds},v1=${digest}`;
  }

  function subscriptionBody(eventId, accountId, { status = "active", planId = "operator", customer = "cus_audit" } = {}) {
    return JSON.stringify({
      id: eventId,
      type: "customer.subscription.updated",
      livemode: false,
      data: {
        object: {
          id: "sub_audit",
          customer,
          status,
          current_period_end: 1_900_000_000,
          metadata: { nodehubAccountId: accountId, nodehubPlanId: planId },
          items: { data: [{ quantity: 1, price: { id: planId === "pro" ? TEST_PRO_PRICE : TEST_OPERATOR_PRICE } }] },
        },
      },
    });
  }

  async function deliver(body, target = handler) {
    const object = JSON.parse(body).data.object;
    currentStripeSubscription = { ...object, cancel_at_period_end: object.cancel_at_period_end === true };
    return call(target, "/api/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": stripeSignature(body) },
      body,
    });
  }

  async function auditRows(database = db) {
    const result = await database.prepare("SELECT id, account_id, event_type, metadata, created_at FROM audit_events ORDER BY rowid").all();
    return result.results;
  }

  function countOf(rows, eventType) {
    return rows.filter(row => row.event_type === eventType).length;
  }

  beforeEach(() => {
    db = createSqliteD1({});
    db.exec(MIGRATION);
    handler = build();
  });

  afterEach(() => { db?.close?.(); });

  it("records a real sign-in, the account it created, and never a second account_created", async () => {
    const verified = await signIn(handler);
    assert.equal(verified.status, 200, await verified.clone().text());

    let rows = await auditRows();
    assert.equal(countOf(rows, "account_created"), 1);
    assert.equal(countOf(rows, "login_success"), 1);
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();
    const created = rows.find(row => row.event_type === "account_created");
    assert.equal(created.account_id, accountRow.id);
    assert.deepEqual(JSON.parse(created.metadata), { planId: "free" });
    const login = rows.find(row => row.event_type === "login_success");
    assert.equal(login.account_id, accountRow.id);
    assert.deepEqual(JSON.parse(login.metadata), { chainId: 8453, origin: ORIGIN, planId: "free" });

    // A second sign-in for the same identity, from an isolate that has to read
    // the account back out of D1: the account was reused, so only the login is
    // recorded. A `account_created` here would report a creation that never
    // happened.
    const rebuilt = build();
    const again = await signIn(rebuilt);
    assert.equal(again.status, 200, await again.clone().text());
    rows = await auditRows();
    assert.equal(countOf(rows, "account_created"), 1);
    assert.equal(countOf(rows, "login_success"), 2);

    // Nothing the security boundary treats as a credential is in the trail.
    const serialized = JSON.stringify(rows);
    for (const secret of [account.address, account.address.toLowerCase(), `access-${SUBJECT}`, `refresh-${SUBJECT}`]) {
      assert.equal(serialized.includes(secret), false, `the trail must not contain ${secret.slice(0, 10)}…`);
    }
  });

  it("records a failed exchange against no account, and still answers 400", async () => {
    const verified = await signIn(handler, SIGNATURE);
    assert.equal(verified.status, 400);
    assert.equal((await verified.json()).error.code, "WALLET_SIGNATURE_INVALID");

    const rows = await auditRows();
    assert.equal(countOf(rows, "login_failed"), 1);
    const failed = rows[0];
    assert.equal(failed.event_type, "login_failed");
    assert.equal(failed.account_id, null, "an exchange that never resolved an identity has no account");
    assert.deepEqual(JSON.parse(failed.metadata), { reason: "WALLET_SIGNATURE_INVALID" });
    assert.equal(JSON.stringify(rows).includes(SIGNATURE), false);
    assert.equal(JSON.stringify(rows).includes(account.address), false);
  });

  it("records the billing delivery, the subscription change, and the replayed duplicate", async () => {
    const verified = await signIn(handler);
    assert.equal(verified.status, 200, await verified.clone().text());
    const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();

    const body = subscriptionBody("evt_audit_1", accountRow.id);
    assert.equal((await deliver(body)).status, 200);
    assert.equal((await deliver(body)).status, 200, "a replayed delivery is accepted and acknowledged");

    let rows = await auditRows();
    assert.equal(countOf(rows, "subscription_changed"), 1, "the plan moved once");
    assert.equal(countOf(rows, "billing_event_processed"), 2, "both deliveries are recorded");
    assert.deepEqual(JSON.parse(rows.find(row => row.event_type === "subscription_changed").metadata), {
      eventId: "evt_audit_1",
      planId: "starter",
      status: "active",
    });
    const deliveries = rows.filter(row => row.event_type === "billing_event_processed").map(row => JSON.parse(row.metadata).state);
    assert.deepEqual(deliveries, ["applied", "duplicate"]);
    assert.equal(rows.filter(row => row.event_type === "billing_event_processed")[1].account_id, accountRow.id, "a duplicate delivery remains bound to the account stored for the original event");

    // A past-due paid subscription falls back to Free, so the account remains
    // readable and no subscription-denial audit row is recorded.
    const pastDue = subscriptionBody("evt_audit_2", accountRow.id, { status: "past_due" });
    assert.equal((await deliver(pastDue)).status, 200);
    const read = await call(handler, "/api/session", { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(read.status, 200, await read.clone().text());
    const accountStatus = await read.json();
    assert.equal(accountStatus.data.entitlements.planId, "free");
    assert.equal(accountStatus.data.subscriptionStatus, "past_due");

    rows = await auditRows();
    assert.equal(countOf(rows, "authorization_denied"), 0);
    assert.equal(countOf(rows, "subscription_changed"), 2);
  });

  it("records rejected webhook and billing-action failures without storing request data", async () => {
    const rawBody = subscriptionBody("evt_audit_rejected", `acct_${"r".repeat(32)}`);
    const badSignature = `t=${Math.floor(Date.now() / 1000)},v1=${"ab".repeat(32)}`;
    const rejected = await call(handler, "/api/billing/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "stripe-signature": badSignature },
      body: rawBody,
    });
    assert.equal(rejected.status, 400);

    const verified = await signIn(handler);
    assert.equal(verified.status, 200);
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();
    const failedAction = await call(handler, "/api/billing/checkout", {
      method: "POST",
      headers: {
        origin: ORIGIN,
        cookie: verified.headers.getSetCookie()[0].split(";")[0],
        "content-type": "application/json",
        "idempotency-key": "audit_checkout_failure_12345",
      },
      body: JSON.stringify({ planId: "not-configured" }),
    });
    assert.equal(failedAction.status, 400);

    const rows = await auditRows();
    const webhook = rows.find(row => row.event_type === "billing_webhook_rejected");
    assert.equal(webhook.account_id, null, "an unverified payload never establishes an account scope");
    assert.deepEqual(JSON.parse(webhook.metadata), { reason: "BILLING_SIGNATURE_INVALID" });
    const action = rows.find(row => row.event_type === "billing_action");
    assert.equal(action.account_id, accountRow.id, "the action scope comes only from the authenticated session");
    assert.equal(JSON.parse(action.metadata).action, "checkout");
    assert.equal(JSON.parse(action.metadata).state, "failed");
    assert.match(JSON.parse(action.metadata).reason, /^BILLING_/);
    const serialized = JSON.stringify(rows);
    for (const value of [rawBody, badSignature, "not-configured", "audit_checkout_failure_12345"]) assert.equal(serialized.includes(value), false);
  });

  it("records a metered message-assist request, and the denial when the meter refuses", async () => {
    // The metered route reads the license, its lease and the conversation
    // eligibility upstream, so the stub answers those reads with the shapes the
    // live-data adapter requires. A conversation is deliberately absent: the
    // draft is still metered, it is just reported as a partial source.
    const LICENSE_ID = "owned-license";
    const LEASE_CODE = "lease-code";
    const messagingFetch = async (url) => {
      const parsed = new URL(url);
      const path = parsed.pathname;
      const identity = `web3:ethereum:${account.address.toLowerCase()}`;
      if (parsed.searchParams.get("grant_type")) {
        return Response.json({ access_token: `access-${SUBJECT}`, refresh_token: `refresh-${SUBJECT}`, expires_in: 3600, token_type: "bearer", user: { id: SUBJECT } });
      }
      if (path.endsWith("/user")) {
        return Response.json({ id: SUBJECT, identities: [{ id: identity, provider: "web3", user_id: SUBJECT, identity_data: { sub: identity } }], user: { id: SUBJECT } });
      }
      if (path.endsWith("licenses_get_all_ids")) return Response.json([{ id: LICENSE_ID, alias: "Synthetic license", isBound: true, attested: true, isLeased: true }]);
      if (path.endsWith("licenses_get_licenses")) {
        return Response.json([{
          id: LICENSE_ID,
          alias: "Synthetic license",
          isBound: true,
          isLeased: true,
          flagged: false,
          ownerWalletAddress: account.address,
          leaseId: LEASE_CODE,
          createdAt: "2026-09-01T12:00:00.000Z",
          updatedAt: "2026-09-01T12:00:00.000Z",
          totalCount: 1,
        }]);
      }
      if (path.endsWith("get_lease_id_by_license")) {
        return Response.json({ leaseCode: LEASE_CODE, startAt: "2026-09-01T12:00:00.000Z", endAt: "2027-09-01T12:00:00.000Z", sharePercentage: 45, minUptimePercentage: 60 });
      }
      if (path.endsWith("messaging_conversation_get_for_lease")) return Response.json(null);
      if (path.endsWith("messaging_contact_eligibility_get")) {
        return Response.json([{ isEligible: true, reason: "OK", activeLeaseId: LEASE_CODE, unoUserId: SUBJECT, uloUserId: "ulo-user", unoOptedIn: true, uloOptedIn: true }]);
      }
      throw new Error(`unexpected upstream call: ${url}`);
    };
    const metered = createBffRequestHandler({ env: envFor(), upstreamFetch: messagingFetch, stripeFetch: billingStripeFetch });
    const verified = await signIn(metered);
    assert.equal(verified.status, 200, await verified.clone().text());
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();
    const requestCookie = verified.headers.getSetCookie()[0].split(";")[0];
    const assistRoute = `${MESSAGE_ASSIST_ROUTE}?licenseId=${LICENSE_ID}&page=1`;

    // The pilot plan has no message-assist limit, so the first request is allowed
    // and the metered quantity is what the adapter reported.
    const draft = await call(metered, assistRoute, { headers: { origin: ORIGIN, cookie: requestCookie } });
    assert.equal(draft.status, 200, await draft.clone().text());
    let rows = await auditRows();
    assert.equal(countOf(rows, "message_assist_used"), 1);
    assert.equal(rows.find(row => row.event_type === "message_assist_used").account_id, accountRow.id);
    assert.deepEqual(JSON.parse(rows.find(row => row.event_type === "message_assist_used").metadata), { route: "draft", quantity: 1 });

    // The legacy Operator Stripe Price maps to Starter's 5,000-unit
    // message-assist limit. The plan moves through the webhook, the counter is
    // written where a metered month would have left it, and an isolate that has
    // to read both out of D1 is the one that refuses.
    const operator = subscriptionBody("evt_audit_operator", accountRow.id);
    assert.equal((await deliver(operator, metered)).status, 200);
    const timestamp = new Date().toISOString();
    await db
      .prepare("INSERT INTO usage_counters (account_id, period, feature, usage_count, updated_at) VALUES (?, ?, 'monthlyMessageAssist', ?, ?) ON CONFLICT(account_id, period, feature) DO UPDATE SET usage_count = excluded.usage_count, updated_at = excluded.updated_at")
      .bind(accountRow.id, timestamp.slice(0, 7), 5_000, timestamp)
      .run();
    const cold = createBffRequestHandler({ env: envFor(), upstreamFetch: messagingFetch });
    const refused = await call(cold, assistRoute, { headers: { origin: ORIGIN, cookie: requestCookie } });
    assert.equal(refused.status, 429);
    assert.equal((await refused.json()).error.code, "PLAN_USAGE_LIMIT_REACHED");

    rows = await auditRows();
    const denial = rows.find(row => row.event_type === "authorization_denied");
    assert.equal(denial.account_id, accountRow.id);
    assert.deepEqual(JSON.parse(denial.metadata), { capability: "message.assist", reason: "PLAN_USAGE_LIMIT_REACHED" });
    assert.equal(countOf(rows, "message_assist_used"), 1, "a refused request must not be recorded as metered usage");
  });

  it("records a session rotation against the account it extended, and not one that was refused", async () => {
    const rotating = createBffRequestHandler({ env: envFor(), upstreamFetch: rotatingUpstream() });
    const verified = await signIn(rotating);
    assert.equal(verified.status, 200, await verified.clone().text());
    const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();
    const rotatedBeforeSessionRead = countOf(await auditRows(), "session_refreshed");
    assert.ok(rotatedBeforeSessionRead <= 1, "sign-in is not multiple rotations");
    // The token handed out at sign-in expires in a second. Verify may already
    // rotate it for automation resume via requireTenantSession; otherwise the
    // first /api/session read does — the same path an eight-hour session takes
    // near its end, reached without waiting for it.
    const first = await call(rotating, "/api/session", { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(first.status, 200, await first.clone().text());
    assert.equal((await first.json()).data.authenticated, true);

    const rows = await auditRows();
    const refreshed = rows.filter(row => row.event_type === "session_refreshed");
    assert.equal(refreshed.length, 1);
    assert.equal(refreshed[0].account_id, accountRow.id, "the row names the tenant whose session was extended");
    assert.deepEqual(JSON.parse(refreshed[0].metadata), { origin: ORIGIN });
    // The rotated token and the session handle are not in the trail.
    const serialized = JSON.stringify(refreshed);
    for (const secret of [`access-${SUBJECT}`, `refresh-${SUBJECT}`, `access-rotated-${SUBJECT}`, `refresh-rotated-${SUBJECT}`, sessionCookie, account.address]) {
      assert.equal(serialized.includes(secret), false, `the trail must not contain ${secret.slice(0, 12)}…`);
    }

    // The rotated session lasts an hour, so a second read is not a second
    // rotation: a second row would report work that did not happen.
    const second = await call(rotating, "/api/session", { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(second.status, 200);
    assert.equal(countOf(await auditRows(), "session_refreshed"), 1);

    // A rotation the upstream refuses extends nothing, so it is not recorded as
    // one — and it is not recorded as `login_failed` either, because the wallet
    // did not present a credential. The NodeHub cookie stays so the UI can show
    // Reconnect Unetwork; the trail records session_refresh_failed.
    const refusing = createBffRequestHandler({ env: envFor(), upstreamFetch: rotatingUpstream({ refreshRefused: true }) });
    const refusalSignIn = await signIn(refusing);
    assert.equal(refusalSignIn.status, 200, await refusalSignIn.clone().text());
    const refused = await call(refusing, "/api/session", { headers: { origin: ORIGIN, cookie: refusalSignIn.headers.getSetCookie()[0].split(";")[0] } });
    // Hard refresh refusal now marks needs-reconnect and keeps the NodeHub
    // cookie so the UI can show Reconnect Unetwork instead of a bare 502.
    assert.equal(refused.status, 200, await refused.clone().text());
    const refusedBody = await refused.json();
    assert.equal(refusedBody.data.authenticated, true);
    assert.equal(refusedBody.data.providerSession?.status, "reconnect_required");
    const after = await auditRows();
    assert.equal(countOf(after, "session_refreshed"), 1, "a refused rotation is not an extended session");
    assert.ok(countOf(after, "session_refresh_failed") >= 1, "a refused rotation records session_refresh_failed");
    assert.equal(countOf(after, "login_failed"), 0, "a spent refresh token is not a failed sign-in");
    const failedRows = after.filter(row => row.event_type === "session_refresh_failed");
    for (const row of failedRows) {
      const meta = JSON.parse(row.metadata);
      assert.equal(meta.origin, ORIGIN);
      assert.equal(typeof meta.errorCode, "string");
      assert.equal(meta.errorCode.includes("access-"), false);
      assert.equal(meta.errorCode.includes("refresh-"), false);
    }
  });

  it("records a sign-out against the account it removed, and keeps the reply anonymous", async () => {
    // The shared harness only answers the exchange and `/user`, so this handler
    // adds the revocation the sign-out path actually makes; without it the
    // session is still removed but `upstreamRevoked` is honestly false.
    const signingOut = createBffRequestHandler({
      env: envFor(),
      upstreamFetch: async (url) => {
        if (new URL(url).pathname.endsWith("/logout")) return new Response(null, { status: 204 });
        return upstream()(url);
      },
    });
    const verified = await signIn(signingOut);
    assert.equal(verified.status, 200, await verified.clone().text());
    const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();
    assert.equal(countOf(await auditRows(), "logout"), 0, "signing in is not a sign-out");

    const signedOut = await call(signingOut, "/api/auth/logout", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", cookie: sessionCookie },
      body: JSON.stringify({}),
    });
    assert.equal(signedOut.status, 200, await signedOut.clone().text());

    const logoutRows = (await auditRows()).filter(row => row.event_type === "logout");
    assert.equal(logoutRows.length, 1);
    assert.equal(logoutRows[0].account_id, accountRow.id, "the row names the tenant whose session was removed");
    assert.deepEqual(JSON.parse(logoutRows[0].metadata), { upstreamRevoked: true });

    // The account scopes the trail without leaking back to the browser: the
    // reply is the anonymous sign-out view it has always been, field for field,
    // with the per-request `requestId` the only value that varies.
    const body = await signedOut.json();
    const { requestId, ...reply } = body;
    assert.equal(typeof requestId, "string");
    assert.deepEqual(reply, {
      version: 1,
      ok: true,
      authenticated: false,
      source: "unetwork",
      walletAddress: null,
      chainId: null,
      expiresAt: null,
      providerSession: null,
      upstreamRevoked: true,
    });
    assert.equal("accountId" in body, false);
    assert.equal(JSON.stringify(body).includes(accountRow.id), false);
  });

  it("records an anonymous sign-out against no account, and still answers 200", async () => {
    // No cookie at all, and a cookie that names a handle no session store holds:
    // both sign out nothing, and neither may fail the request or invent an
    // account for the trail.
    const unknownHandle = "u".repeat(43);
    for (const headers of [
      { origin: ORIGIN, "content-type": "application/json" },
      { origin: ORIGIN, "content-type": "application/json", cookie: `nodehub_session=${unknownHandle}` },
    ]) {
      const response = await call(handler, "/api/auth/logout", { method: "POST", headers, body: JSON.stringify({}) });
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json();
      assert.equal(body.authenticated, false);
      assert.equal("accountId" in body, false);
    }

    const logoutRows = (await auditRows()).filter(row => row.event_type === "logout");
    assert.equal(logoutRows.length, 2, "a sign-out with no session is still a sign-out");
    for (const row of logoutRows) assert.equal(row.account_id, null);
  });

  it("records a fleet scan's start and completion against the account, and a failure as a failure", async () => {
    const fleet = createBffRequestHandler({ env: envFor(), upstreamFetch: upstreamWithFleet() });
    const verified = await signIn(fleet);
    assert.equal(verified.status, 200, await verified.clone().text());
    const sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];
    const accountRow = await db.prepare("SELECT id FROM accounts WHERE unetwork_subject = ?").bind(SUBJECT).first();

    const scan = await call(fleet, FLEET_ROUTE, { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(scan.status, 200, await scan.clone().text());
    assert.equal((await scan.json()).data.totalLicenses, 3);
    // The route caches a finished scan for two minutes, so a second read must not
    // file a second pair: these events describe scans, not requests.
    const again = await call(fleet, FLEET_ROUTE, { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(again.status, 200);

    let rows = await auditRows();
    let started = rows.filter(row => row.event_type === "fleet_scan_started");
    let completed = rows.filter(row => row.event_type === "fleet_scan_completed");
    assert.equal(started.length, 1);
    assert.equal(completed.length, 1);
    assert.equal(started[0].account_id, accountRow.id, "the scan is filed against the tenant that ran it");
    assert.equal(completed[0].account_id, accountRow.id);
    assert.deepEqual(JSON.parse(started[0].metadata), { status: "running" });
    const outcome = JSON.parse(completed[0].metadata);
    assert.deepEqual(Object.keys(outcome).sort(), ["durationMs", "status"]);
    assert.equal(outcome.status, "succeeded");
    assert.ok(Number.isSafeInteger(outcome.durationMs) && outcome.durationMs >= 0 && outcome.durationMs <= 86_400_000);
    // The scan's rows, its license identifiers, its wallet and every credential
    // stay out of the trail.
    const serialized = JSON.stringify([started[0], completed[0]]);
    for (const secret of ["license-", "node-", "access-", "refresh-", account.address]) {
      assert.equal(serialized.includes(secret), false, `${secret} must not reach the trail`);
    }

    // A scan that cannot cover the fleet is still a completion, filed as the
    // failure it was: the terminal status, and no upstream message or code.
    const failing = createBffRequestHandler({
      env: envFor(),
      upstreamFetch: upstreamWithFleet({ rows: () => FLEET_ROWS.map(row => ({ ...row, licenseId: "foreign-license" })) }),
    });
    const failed = await call(failing, FLEET_ROUTE, { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error.code, "FLEET_COVERAGE_UNAVAILABLE");

    rows = await auditRows();
    started = rows.filter(row => row.event_type === "fleet_scan_started");
    const failures = rows.filter(row => row.event_type === "fleet_scan_completed" && JSON.parse(row.metadata).status === "failed");
    assert.equal(failures.length, 1);
    assert.equal(failures[0].account_id, accountRow.id);
    assert.deepEqual(Object.keys(JSON.parse(failures[0].metadata)).sort(), ["durationMs", "status"], "a failure carries its status, not a message");
    // The refused scan's start is filed too, which is what makes the pair read as
    // "it ran and it failed" rather than "nothing happened".
    assert.equal(started.length, 2);
  });

  it("writes nothing and changes no fleet-scan response when the audit table is missing", async (t) => {
    const errors = [];
    t.mock.method(console, "error", line => { errors.push(line); });
    const impaired = {
      prepare(sql) {
        if (String(sql).includes("audit_events")) throw new Error("SQLITE_ERROR: no such table: audit_events");
        return db.prepare(sql);
      },
      batch: statements => db.batch(statements),
      exec: sql => db.exec(sql),
    };
    const healthy = createBffRequestHandler({ env: envFor(), upstreamFetch: upstreamWithFleet() });
    const broken = createBffRequestHandler({ env: envFor(impaired), upstreamFetch: upstreamWithFleet() });
    const healthySignIn = await signIn(healthy);
    const brokenSignIn = await signIn(broken);
    assert.equal(healthySignIn.status, 200);
    assert.equal(brokenSignIn.status, 200, "an audit write may never fail the request it describes");

    const healthyScan = await call(healthy, FLEET_ROUTE, { headers: { origin: ORIGIN, cookie: healthySignIn.headers.getSetCookie()[0].split(";")[0] } });
    const brokenScan = await call(broken, FLEET_ROUTE, { headers: { origin: ORIGIN, cookie: brokenSignIn.headers.getSetCookie()[0].split(";")[0] } });
    assert.equal(healthyScan.status, 200, await healthyScan.clone().text());
    assert.equal(brokenScan.status, 200, await brokenScan.clone().text());
    const healthyBody = await healthyScan.text();
    const brokenBody = await brokenScan.text();

    // Byte for byte, once the two things the request itself generates are folded:
    // the correlation id every response carries, and the scan's own start/fetch
    // stamps, which come from the scan and not from the audit write. The profile
    // and the rows are not folded, so a difference anywhere else fails this.
    const fold = text => text.replace(/"requestId":"[^"]*"/, '"requestId":"<id>"').replace(/"\d{4}-\d{2}-\d{2}T[^"]*"/g, '"<ts>"');
    assert.equal(fold(brokenBody), fold(healthyBody));
    assert.equal(JSON.parse(brokenBody).data.rows.length, 3);

    // Only the handler with a working table wrote anything, and the loss is
    // reported rather than confirmed.
    const rows = await auditRows();
    assert.equal(countOf(rows, "fleet_scan_started"), 1);
    assert.equal(countOf(rows, "fleet_scan_completed"), 1);
    const deliveries = errors.map(line => JSON.parse(line)).filter(event => event.event === "audit_delivery_failed");
    assert.ok(deliveries.length >= 1, "the lost delivery is reported");
    assert.deepEqual(Object.keys(deliveries[0]).sort(), ["code", "dropped", "event", "requeued"]);
    assert.equal(JSON.stringify(errors).includes(account.address), false);
    assert.equal(JSON.stringify(errors).includes(SUBJECT), false);
  });

  it("changes no response when the audit table cannot be written at all", async (t) => {
    const errors = [];
    t.mock.method(console, "error", (line) => { errors.push(line); });
    // A database whose only defect is the audit table: every other statement is
    // the real one, so the sign-in itself is unimpaired.
    const broken = {
      prepare(sql) {
        if (String(sql).includes("audit_events")) throw new Error("SQLITE_ERROR: no such table: audit_events");
        return db.prepare(sql);
      },
      batch: statements => db.batch(statements),
      exec: sql => db.exec(sql),
    };
    const target = build(broken);

    const verified = await signIn(target);
    assert.equal(verified.status, 200, "an audit write may never fail the request it describes");
    const sid = verified.headers.getSetCookie()[0].split(";")[0];
    const session = await call(target, "/api/session", { headers: { origin: ORIGIN, cookie: sid } });
    assert.equal(session.status, 200);
    assert.equal((await session.json()).data.authenticated, true);

    const rows = await auditRows();
    assert.deepEqual(rows, [], "nothing was written, and nothing was silently confirmed either");
    const deliveries = errors.map(line => JSON.parse(line)).filter(event => event.event === "audit_delivery_failed");
    assert.ok(deliveries.length >= 1, "the lost delivery is reported");
    assert.deepEqual(Object.keys(deliveries[0]).sort(), ["code", "dropped", "event", "requeued"]);
    assert.equal(JSON.stringify(errors).includes(account.address), false);
    assert.equal(JSON.stringify(errors).includes(SUBJECT), false);
  });
});
