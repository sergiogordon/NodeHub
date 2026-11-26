/**
 * End-to-end proof that the Cloudflare storage path is real, using a real SQLite
 * engine behind the D1 API instead of a hand-written fake.
 *
 * What this covers:
 *   - every committed migration (`migrations/*.sql`, in filename order) applies
 *     to a real SQLite engine, so
 *     the tables, CHECK constraints and unique indexes the D1 adapters write
 *     against are the ones the database actually parses;
 *   - the full sign-in flow through the real BFF creates durable account,
 *     organization, membership, subscription, usage and session rows;
 *   - provider tokens are never stored in the clear and the session cookie stays
 *     opaque;
 *   - a fresh set of adapters (a new isolate) over the same database and the
 *     same Worker Secret still authenticates the existing cookie;
 *   - a second identity gets its own tenant and cannot resolve as the first;
 *   - observed earning history round-trips through the same real database;
 *   - `0003_account_foreign_keys.sql` is a rebuild that keeps every row and
 *     column value and leaves the account reference a database fact in
 *     `sessions`, `earning_history` and `audit_events`, while a NULL
 *     `account_id` stays legal.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../bff.mjs";
import { runNodeHandler } from "../runtime/http-bridge.mjs";
import { createD1EarningLicenseSnapshotStore } from "./d1-earning-history-store.mjs";
import { createD1WalletSessionStore } from "./d1-session-store.mjs";
import { createD1TenantDirectory } from "./d1-tenant-store.mjs";
import { readMigrationSql, readMigrations } from "./migration-fixtures.mjs";

// Every committed migration, in order: the schema the BFF's whole durable store
// set needs, including the `fleet_scan_jobs` table the fleet-scan adapter reads.
const MIGRATION = readMigrationSql();
const ORIGIN = "http://localhost:5173";
const STORAGE_KEY = "7c".repeat(32);

let createSqliteD1 = null;
let sqliteUnavailable = false;
try {
  ({ createSqliteD1 } = await import("./d1-sqlite-shim.mjs"));
} catch (error) {
  // Only a genuinely missing `node:sqlite` builtin may skip this suite. A
  // syntax error, a broken relative specifier, or anything else wrong inside
  // the shim has to fail loudly instead of turning the whole integration suite
  // into a silent no-op. The shim's only `node:` import is `node:sqlite`, so
  // both the resolver's error code and the module named in its message are
  // checked (verified against this runtime: code `ERR_UNKNOWN_BUILTIN_MODULE`,
  // message "No such built-in module: node:sqlite").
  const missingSqlite = error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" && /node:sqlite\b/.test(String(error?.message));
  if (!missingSqlite) throw error;
  sqliteUnavailable = true;
}

const firstAccount = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);
const secondAccount = privateKeyToAccount(`0x${randomBytes(32).toString("hex")}`);

function upstreamFor(accountAddress, subject) {
  return async (url) => {
    const parsed = new URL(url);
    const identity = `web3:ethereum:${accountAddress.toLowerCase()}`;
    if (parsed.searchParams.get("grant_type")) {
      return Response.json({ access_token: `access-${subject}`, refresh_token: `refresh-${subject}`, expires_in: 3600, token_type: "bearer", user: { id: subject } });
    }
    if (parsed.pathname.endsWith("/user")) {
      return Response.json({ id: subject, identities: [{ id: identity, provider: "web3", user_id: subject, identity_data: { sub: identity } }], user: { id: subject } });
    }
    throw new Error(`unexpected upstream call: ${url}`);
  };
}

async function call(handler, pathname, { method = "GET", headers = {}, body } = {}) {
  return runNodeHandler(handler, new Request(`${ORIGIN}${pathname}`, { method, headers, body }));
}

async function signIn(handler, account, origin = ORIGIN) {
  const challengeResponse = await call(handler, "/api/auth/challenge", {
    method: "POST",
    headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ address: account.address, chainId: 8453 }),
  });
  assert.equal(challengeResponse.status, 200);
  const challenge = await challengeResponse.json();
  const verified = await call(handler, "/api/auth/verify", {
    method: "POST",
    headers: { origin, "content-type": "application/json", cookie: challengeResponse.headers.getSetCookie()[0].split(";")[0] },
    body: JSON.stringify({ message: challenge.message, signature: await account.signMessage({ message: challenge.message }) }),
  });
  return verified;
}

describe("D1 storage against real SQLite", { skip: sqliteUnavailable ? "node:sqlite unavailable" : false }, () => {
  let directory;
  let db;
  let schemaDb;
  let handler;
  let sessionCookie;
  let accountRow;

  const env = () => ({
    NODE_ENV: "development",
    BFF_MODE: "live",
    UNETWORK_ALLOWED_ORIGINS: ORIGIN,
    NODEHUB_STORAGE_KEY: STORAGE_KEY,
    DB: db,
  });

  before(async () => {
    if (sqliteUnavailable) return;
    directory = mkdtempSync(join(tmpdir(), "nodehub-sqlite-"));
    db = createSqliteD1({ filePath: join(directory, "nodehub.sqlite") });
    db.exec(MIGRATION);
    handler = createBffRequestHandler({ env: env(), upstreamFetch: upstreamFor(firstAccount.address, "subject-one") });
  });

  after(() => {
    // Closed here as well as in the test body so a failing assertion in the
    // schema test cannot leak the handle and make the directory removal below
    // fail. `DatabaseSync.close()` is not idempotent, so the test drops its own
    // reference when it closes the handle itself.
    schemaDb?.close?.();
    db?.close?.();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  it("applies the committed migration to a real database", async () => {
    // A separate database, because this test deliberately writes rows the
    // tenant adapter would (correctly) refuse to load.
    schemaDb = createSqliteD1({ filePath: join(directory, "schema.sqlite") });
    schemaDb.exec(MIGRATION);
    const tables = await schemaDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all();
    const names = tables.results.map((row) => row.name).filter((name) => !name.startsWith("sqlite_"));
    assert.deepEqual(names, [
      "accounts",
      "agent_actions",
      "agent_conversations",
      "agent_lease_attempts",
      "agent_lease_batches",
      "agent_lease_review_items",
      "agent_lease_reviews",
      "agent_settings",
      "agent_usage",
      "agent_usage_reports", "ai_run_reservations", "audit_events", "auth_challenges", "auth_login_attempts", "auth_session_activity", "automation_hmac_replays", "automation_preferences", "automation_runs",
      "automation_work_items", "billing_events", "cm_autonomy_settings", "cm_briefs", "cm_campaign_recipients", "cm_campaigns", "cm_drafts", "cm_tickets", "cm_ulo_notes", "cm_webhooks", "community_delivery_reservations", "community_jobs", "community_model_reservations", "community_records",
      "dashboard_layouts", "early_match_audience_rows", "early_match_license_rows", "early_match_snapshots", "earning_history", "fleet_scan_jobs", "grok_broadcast_audience_cache", "grok_broadcast_audience_members", "grok_broadcast_audience_scans", "grok_broadcast_drafts", "grok_broadcast_recipients",
      "grok_bulk_stale_report_items", "grok_bulk_stale_report_runs", "grok_lease_extend_requests", "grok_stale_revoke_attempts", "grok_stale_revoke_batches", "integration_tokens", "lease_extension_actions", "license_index_build_leases",
      "license_index_records",
      "license_index_state", "license_pass_admin_reissue_terms", "license_pass_admin_terms_previews", "license_pass_admin_write_pacing", "license_pass_allocations", "license_pass_bulk_item_audit", "license_pass_bulk_item_keys", "license_pass_configs", "license_pass_definitions", "license_pass_inventory_snapshots", "license_pass_jobs", "license_pass_operator_leads", "license_pass_operator_revoke_audit", "license_pass_operator_revoke_keys",
      "license_pass_pool", "license_pass_ready_admission", "license_pass_ready_create_cooldown", "license_pass_ready_jobs", "license_pass_ready_leases", "license_pass_ready_operations", "license_pass_reconcile_scheduler", "license_pass_reservations", "license_pass_revocations", "license_pass_wallet_pool_facts", "luna_guide_budget", "luna_guide_files", "luna_guide_jobs", "luna_guide_pages", "luna_guide_sections", "luna_knowledge", "luna_ocr_reservations", "message_scan_items", "message_scan_runs", "messaging_outbox", "organization_members",
      "organizations", "reward_review_cases", "reward_review_draft_cases", "reward_review_draft_evidence",
      "reward_review_drafts", "reward_review_evidence", "reward_review_run_licenses", "session_refresh_control", "sessions", "stripe_billing_reconciliation_locks", "stripe_checkout_reservations", "subscriptions", "support_ai_settings", "support_drafts",
      "support_policy_entries", "support_reply_examples", "support_runs", "support_thread_contexts",
      "ulo_reply_cursor", "ulo_reply_queue", "ulo_reply_seen",
      "usage_counters",
    ]);
    const poolIndexes = (await schemaDb.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND name LIKE 'license_pass_pool_%' ORDER BY name").all()).results;
    assert.ok(poolIndexes.some((row) => row.name === "license_pass_pool_allocatable" && /WHERE state = 'available' AND lease_state = 'not_leased'/.test(row.sql)));
    const allocationSql = (await schemaDb.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'license_pass_allocations'").first()).sql;
    assert.match(allocationSql, /FOREIGN KEY \(tenant_id, reservation_id\)\s+REFERENCES license_pass_reservations \(tenant_id, reservation_id\)/);
    assert.match(allocationSql, /license_pass_allocations_reason_pair/);

    const insertAccount = (id, subject, wallet) => schemaDb
      .prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'active', 'pilot', ?, ?)")
      .bind(id, subject, wallet, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z")
      .run();

    // One verified subject owns exactly one account: enforced by the database.
    await insertAccount(`acct_${"a".repeat(32)}`, "duplicate-subject", `0x${"b".repeat(40)}`);
    await assert.rejects(
      async () => { await insertAccount(`acct_${"c".repeat(32)}`, "duplicate-subject", `0x${"d".repeat(40)}`); },
      /UNIQUE/i,
    );
    // Wallet canonicalisation is a real CHECK constraint, not a convention.
    await assert.rejects(
      async () => { await insertAccount(`acct_${"e".repeat(32)}`, "case-subject", `0x${"F".repeat(40)}`); },
      /CHECK|constraint/i,
    );
    schemaDb.close();
    schemaDb = null;
  });

  it("repairs completed scans whose provider coverage was unavailable", async () => {
    const repairDb = createSqliteD1();
    try {
      const migrations = readMigrations();
      const repair = migrations.find(item => item.name === "0014_correct_incomplete_message_scans.sql");
      assert.ok(repair);
      repairDb.exec(migrations.filter(item => item.name < repair.name).map(item => item.sql).join("\n"));
      const at = "2026-09-23T12:00:00.000Z";
      const tenantId = "acct_" + "a".repeat(32);
      await repairDb.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'pilot', ?, ?)")
        .bind(tenantId, "subject-test", "0x" + "a".repeat(40), at, at).run();
      await repairDb.prepare("INSERT INTO message_scan_runs (tenant_id, run_id, started_by, started_at, completed_at, updated_at, state, mode, coverage_state, coverage_reason) VALUES (?, 'scan-test', 'subject-test', ?, ?, ?, 'completed', 'scheduled', 'unavailable', 'PROVIDER_RESPONSE_TOO_LARGE')")
        .bind(tenantId, at, at, at).run();
      await repairDb.prepare("INSERT INTO automation_runs (tenant_id, run_id, kind, schedule_key, state, started_by, source_run_id, started_at, updated_at, finished_at) VALUES (?, 'run-test', 'message_triage', 'manual:test', 'completed', 'subject-test', 'scan-test', ?, ?, ?)")
        .bind(tenantId, at, at, at).run();
      await repairDb.prepare("INSERT INTO automation_work_items (work_id, tenant_id, run_id, kind, state, available_at, created_at, updated_at) VALUES ('work-test', ?, 'run-test', 'message_triage', 'completed', ?, ?, ?)")
        .bind(tenantId, at, at, at).run();
      repairDb.exec(repair.sql);
      assert.equal((await repairDb.prepare("SELECT state FROM message_scan_runs WHERE run_id = 'scan-test'").first()).state, "failed");
      assert.equal((await repairDb.prepare("SELECT state FROM automation_runs WHERE run_id = 'run-test'").first()).state, "failed");
      assert.equal((await repairDb.prepare("SELECT state FROM automation_work_items WHERE work_id = 'work-test'").first()).state, "failed");
    } finally { repairDb.close(); }
  });

  it("persists account, organization, usage and encrypted session rows on sign-in", async () => {
    const verified = await signIn(handler, firstAccount);
    assert.equal(verified.status, 200, await verified.clone().text());
    sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];

    accountRow = await db.prepare("SELECT id, wallet_address, plan_id, status FROM accounts WHERE unetwork_subject = ?").bind("subject-one").first();
    assert.ok(accountRow, "the account row must be in the database, not only in isolate memory");
    assert.equal(accountRow.wallet_address, firstAccount.address.toLowerCase());
    assert.equal(accountRow.plan_id, "free");
    assert.equal(accountRow.status, "active");

    const organization = await db.prepare("SELECT id FROM organizations WHERE account_id = ?").bind(accountRow.id).first();
    assert.ok(organization, "the organization row must be durable");
    const member = await db.prepare("SELECT subject_id, role FROM organization_members WHERE account_id = ?").bind(accountRow.id).first();
    assert.equal(member.subject_id, "subject-one");
    assert.equal(member.role, "owner");
    // No usage row exists yet, by design: a counter row is written when the
    // counter becomes positive, and a missing row reads back as zero.
    assert.equal((await db.prepare("SELECT count(*) AS n FROM usage_counters WHERE account_id = ?").bind(accountRow.id).first()).n, 0);
    const subscription = await db.prepare("SELECT plan_id, status FROM subscriptions WHERE account_id = ?").bind(accountRow.id).first();
    assert.equal(subscription.plan_id, "free");
    assert.equal(subscription.status, "not_configured");

    const session = await db.prepare("SELECT account_id, organization_id, encrypted_access_token, encrypted_refresh_token FROM sessions").first();
    assert.equal(session.account_id, accountRow.id);
    assert.equal(session.organization_id, organization.id);
    assert.match(session.encrypted_access_token, /^v1\./);
    assert.match(session.encrypted_refresh_token, /^v1\./);
    assert.ok(!session.encrypted_access_token.includes("access-subject-one"));
    assert.ok(!session.encrypted_refresh_token.includes("refresh-subject-one"));
    assert.ok(!sessionCookie.includes("access-subject-one"));

    // The consumed challenge was deleted, and the deletion was flushed before
    // the 200 reached the client.
    assert.equal((await db.prepare("SELECT count(*) AS n FROM auth_challenges").first()).n, 0);
  });

  it("still authenticates the same cookie after the adapters are rebuilt", async () => {
    // New adapters over the same database and Worker Secret: the post-redeploy
    // case, where nothing may depend on isolate memory.
    const rebuilt = createBffRequestHandler({ env: env(), upstreamFetch: upstreamFor(firstAccount.address, "subject-one") });
    const session = await call(rebuilt, "/api/session", { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal(session.status, 200);
    const data = (await session.json()).data;
    assert.equal(data.authenticated, true);
    assert.equal(data.accountId, accountRow.id);
    assert.equal(data.planId, "free");
    assert.deepEqual(data.entitlements.capabilities, ["account.read", "message.assist"]);
  });

  it("resolves a live encrypted provider session by tenant without selecting an expired bearer", async () => {
    const sessions = createD1WalletSessionStore({ db, storageKey: STORAGE_KEY });
    await sessions.hydrate();
    const loaded = await sessions.loadSessionByTenant(accountRow.id);
    assert.ok(loaded);
    assert.equal(loaded.session.tenantId, accountRow.id);
    assert.equal(loaded.session.accessToken, "access-subject-one");
    assert.equal(loaded.session.refreshToken, "refresh-subject-one");

    // A newer row with an already-expired access token must not shadow the
    // still-live provider session. The lookup is account-scoped and bounded,
    // while the raw database values remain ciphertext.
    const expired = {
      ...loaded.session,
      accessToken: "expired-access",
      refreshToken: "expired-refresh",
      accessExpires: 1,
      expires: Date.now() + 60 * 60 * 1000,
      refreshing: null,
    };
    sessions.sessions.set("z".repeat(43), expired);
    sessions.persist();
    await sessions.flush();
    const selected = await sessions.loadSessionByTenant(accountRow.id);
    assert.ok(selected);
    assert.equal(selected.session.accessToken, "access-subject-one");
    assert.notEqual(selected.id, "z".repeat(43));
    const stored = await db.prepare("SELECT encrypted_access_token, encrypted_refresh_token FROM sessions WHERE id = ?").bind("z".repeat(43)).first();
    assert.match(stored.encrypted_access_token, /^v1\./);
    assert.equal(stored.encrypted_access_token.includes("expired-access"), false);
  });

  it("loads a tenant session whose access token expired but refresh is still valid", async () => {
    const sessions = createD1WalletSessionStore({ db, storageKey: STORAGE_KEY });
    await sessions.hydrate();
    const loaded = await sessions.loadSessionByTenant(accountRow.id);
    assert.ok(loaded);
    const staleAccess = {
      ...loaded.session,
      accessToken: "stale-access-only",
      accessExpires: Date.now() - 60_000,
      refreshing: null,
    };
    sessions.sessions.set(loaded.id, staleAccess);
    sessions.persist();
    await sessions.flush();
    const reloaded = await sessions.loadSessionByTenant(accountRow.id);
    assert.ok(reloaded);
    assert.equal(reloaded.id, loaded.id);
    assert.equal(reloaded.session.accessToken, "stale-access-only");
    assert.ok(reloaded.session.accessExpires < Date.now());
    assert.equal(reloaded.session.refreshToken, loaded.session.refreshToken);
  });

  it("keeps a second identity in its own tenant", async () => {
    const other = createBffRequestHandler({ env: env(), upstreamFetch: upstreamFor(secondAccount.address, "subject-two") });
    const verified = await signIn(other, secondAccount);
    assert.equal(verified.status, 200, await verified.clone().text());
    const secondCookie = verified.headers.getSetCookie()[0].split(";")[0];

    const accounts = await db.prepare("SELECT id, unetwork_subject FROM accounts WHERE unetwork_subject IN ('subject-one','subject-two') ORDER BY unetwork_subject").all();
    assert.equal(accounts.results.length, 2);
    assert.equal(accounts.results[1].unetwork_subject, "subject-two");
    assert.notEqual(accounts.results[1].id, accountRow.id);

    const secondSession = await call(other, "/api/session", { headers: { origin: ORIGIN, cookie: secondCookie } });
    const secondData = (await secondSession.json()).data;
    assert.notEqual(secondData.accountId, accountRow.id);
    assert.equal(secondData.walletAddress, secondAccount.address);
  });

  it("records metered usage durably and reports it back through the product", async () => {
    // The counter is written by the tenant directory, not by a hand-written
    // fake, so this exercises the real `usage_counters` statement and its
    // composite key.
    const directory = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
    await directory.hydrate();
    const organization = await db.prepare("SELECT id FROM organizations WHERE account_id = ?").bind(accountRow.id).first();
    directory.consume(
      { tenantId: accountRow.id, organizationId: organization.id, subjectId: "subject-one", walletAddress: firstAccount.address },
      "monthlyMessageAssist",
      2,
    );
    await directory.flush();

    const usage = await db.prepare("SELECT period, feature, usage_count FROM usage_counters WHERE account_id = ?").bind(accountRow.id).first();
    assert.equal(usage.feature, "monthlyMessageAssist");
    assert.equal(usage.usage_count, 2);
    assert.match(usage.period, /^\d{4}-\d{2}$/);

    // A rebuilt runtime reads the metered value back from the database.
    const rebuilt = createBffRequestHandler({ env: env(), upstreamFetch: upstreamFor(firstAccount.address, "subject-one") });
    const session = await call(rebuilt, "/api/session", { headers: { origin: ORIGIN, cookie: sessionCookie } });
    assert.equal((await session.json()).data.entitlements.usage.monthlyMessageAssist, 2);
  });

  it("fails only the request that lost a provisioning race, and converges on the winner", async () => {
    // Two isolates provision the same subject at once. The loser must fail
    // cleanly and — the part that is easy to get wrong — must not leave the
    // rejected delta queued, because then every later flush in that isolate
    // would re-send the same rejected write and fail the same way.
    const loserWallet = `0x${"ab".repeat(20)}`;
    const stale = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
    await stale.hydrate(); // sees no `race-subject` yet
    const sizeBefore = stale.size();

    const winner = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
    await winner.hydrate();
    const winnerTenant = winner.provisionForIdentity({ subjectId: "race-subject", walletAddress: loserWallet });
    await winner.flush();

    const loserTenant = stale.provisionForIdentity({ subjectId: "race-subject", walletAddress: `0x${"cd".repeat(20)}` });
    await assert.rejects(async () => { await stale.flush(); }, { code: "TENANT_DIRECTORY_BINDING_CONFLICT" });

    // The phantom tenant is gone from the losing isolate's working set...
    assert.equal(stale.size(), sizeBefore);
    assert.throws(() => stale.getTenant(loserTenant.accountId), { code: "TENANT_NOT_FOUND" });
    // ...and the next flush is clean instead of re-sending the rejected write.
    await stale.flush();

    assert.equal((await db.prepare("SELECT count(*) AS n FROM accounts WHERE unetwork_subject = ?").bind("race-subject").first()).n, 1);

    // A re-hydrate converges on the winner: the identity reports the durable
    // account, never the loser's id.
    await stale.hydrate();
    const converged = stale.provisionForIdentity({ subjectId: "race-subject", walletAddress: loserWallet });
    assert.equal(converged.accountId, winnerTenant.accountId);
    assert.notEqual(converged.accountId, loserTenant.accountId);
  });

  it("still lands a queued write when a later mutation cannot be encoded", async () => {
    // A mutation that cannot be turned into a statement must fail its own
    // request, but it must not discard a delta an earlier request in the same
    // isolate already queued: that write is valid and has to land. The public
    // API validates before it mutates, so an un-encodable record is injected
    // directly through the exposed working set, which is the only way to reach
    // this path.
    const store = createD1TenantDirectory({ db, storageKey: STORAGE_KEY });
    await store.hydrate();
    const queued = store.provisionForIdentity({ subjectId: "queued-write", walletAddress: `0x${"31".repeat(20)}` });
    store.tenants.get(queued.accountId).plan = "no-such-plan";
    // `persist()` is where the caller's own mutation fails: raising here lets
    // the public mutators' `transaction()` restore the working set, and it
    // keeps the failure attributable to this request instead of to whichever
    // request happens to flush next.
    assert.throws(() => store.persist(), /TENANT_DIRECTORY_STORAGE_INVALID/);

    // The delta an earlier request queued is still intact, so the next flush
    // lands it rather than stranding it behind the encoding failure.
    await store.flush();
    const landed = await db.prepare("SELECT count(*) AS n FROM accounts WHERE unetwork_subject = ?").bind("queued-write").first();
    assert.equal(landed.n, 1);
  });

  it("round-trips observed earning history through the same database", async () => {
    const clock = () => Date.parse("2026-03-10T12:00:00.000Z");
    const session = { subjectId: "subject-one", walletAddress: firstAccount.address };
    const store = createD1EarningLicenseSnapshotStore({ db, storageKey: STORAGE_KEY, now: clock });
    store.record(session, { coverage: "complete", fetchedAt: "2026-03-09T12:00:00.000Z", totalLicenses: 11, last24h: 3, last7Days: 9, last30Days: 40 });
    store.record(session, { coverage: "complete", fetchedAt: "2026-03-10T12:00:00.000Z", totalLicenses: 12, last24h: 4, last7Days: 10, last30Days: 41 });
    await store.flush();

    const rows = await db.prepare("SELECT unetwork_subject, wallet_address, observed_date, total_licenses, last_24h, last_7d, last_30d FROM earning_history ORDER BY observed_date").all();
    assert.deepEqual(rows.results.map((row) => row.observed_date), ["2026-03-09", "2026-03-10"]);
    assert.equal(rows.results[0].wallet_address, firstAccount.address.toLowerCase());
    assert.equal(rows.results[1].total_licenses, 12);
    assert.equal(rows.results[1].last_24h, 4);

    // A fresh adapter reads the observations back, and a day with no
    // observation stays absent rather than becoming a zero.
    const rebuilt = createD1EarningLicenseSnapshotStore({ db, storageKey: STORAGE_KEY, now: clock });
    await rebuilt.hydrate();
    const read = rebuilt.read(session, 30);
    assert.deepEqual(read.map((row) => row.date), ["2026-03-09", "2026-03-10"]);
    assert.deepEqual(read.map((row) => row.last24h), [3, 4]);
    assert.equal(read.some((row) => row.date === "2026-03-08"), false);
  });

  it("makes a non-NULL account reference a database fact and keeps NULL legal", async () => {
    // A database of its own, so this case's deliberate rows (an orphan attempt, a
    // cascade delete) cannot change what any earlier case counted.
    const guard = createSqliteD1({ filePath: join(directory, "guard.sqlite") });
    try {
      guard.exec(MIGRATION);
      const boundAccount = `acct_${"7".repeat(32)}`;
      const unknownAccount = `acct_${"9".repeat(32)}`;
      const wallet = `0x${"ab".repeat(20)}`;
      const stamp = "2026-04-01T00:00:00.000Z";
      await guard.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'active', 'pilot', ?, ?)")
        .bind(boundAccount, "fk-subject", wallet, stamp, stamp)
        .run();

      const insertSession = (id, accountRef) => guard.prepare(`INSERT INTO sessions (id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at, created_at, updated_at)
        VALUES (?, ?, NULL, 'fk-subject', ?, 8453, ?, 1, 'v1.AAAA.BBBB', 'v1.AAAA.BBBB', 1, 1, ?, ?)`)
        .bind(id, accountRef, wallet, ORIGIN, stamp, stamp)
        .run();

      // The id is well formed (`acct_` plus 32 characters), so the reference is
      // the only thing that can reject the row.
      await assert.rejects(async () => { await insertSession("s".repeat(43), unknownAccount); }, /FOREIGN KEY/i);
      // A session written before the tenant was bound is still a legal row.
      await insertSession("t".repeat(43), null);
      assert.equal((await guard.prepare("SELECT account_id FROM sessions WHERE id = ?").bind("t".repeat(43)).first()).account_id, null);

      const insertObservation = (accountRef, observedDate) => guard.prepare(`INSERT INTO earning_history (account_id, unetwork_subject, wallet_address, observed_at, observed_date, total_licenses, last_24h, last_7d, last_30d, created_at, updated_at)
        VALUES (?, 'fk-subject', ?, ?, ?, 1, 1, 1, 1, ?, ?)`)
        .bind(accountRef, wallet, stamp, observedDate, stamp, stamp)
        .run();

      await assert.rejects(async () => { await insertObservation(unknownAccount, "2026-04-01"); }, /FOREIGN KEY/i);
      await insertObservation(null, "2026-04-02");
      assert.equal((await guard.prepare("SELECT account_id FROM earning_history WHERE observed_date = ?").bind("2026-04-02").first()).account_id, null);

      const insertEvent = (id, accountRef, eventType) => guard.prepare(`INSERT INTO audit_events (id, account_id, event_type, metadata, created_at)
        VALUES (?, ?, ?, '{}', ?)`)
        .bind(id, accountRef, eventType, stamp)
        .run();

      // The security trail follows the same rule: a well-formed id that names no
      // account is rejected, and an event written before the subject was bound is
      // still a legal row.
      await assert.rejects(async () => { await insertEvent("v".repeat(43), unknownAccount, "auth.failed"); }, /FOREIGN KEY/i);
      await insertEvent("w".repeat(43), null, "auth.failed");
      assert.equal((await guard.prepare("SELECT account_id FROM audit_events WHERE id = ?").bind("w".repeat(43)).first()).account_id, null);

      // Deleting the account takes its bound rows with it and leaves the unbound
      // ones alone.
      await insertSession("u".repeat(43), boundAccount);
      await insertObservation(boundAccount, "2026-04-03");
      await insertEvent("x".repeat(43), boundAccount, "auth.verified");
      assert.equal((await guard.prepare("SELECT count(*) AS n FROM sessions WHERE account_id = ?").bind(boundAccount).first()).n, 1);
      await guard.prepare("DELETE FROM accounts WHERE id = ?").bind(boundAccount).run();
      assert.equal((await guard.prepare("SELECT count(*) AS n FROM sessions WHERE account_id = ?").bind(boundAccount).first()).n, 0);
      assert.equal((await guard.prepare("SELECT count(*) AS n FROM earning_history WHERE account_id = ?").bind(boundAccount).first()).n, 0);
      assert.equal((await guard.prepare("SELECT count(*) AS n FROM audit_events WHERE account_id = ?").bind(boundAccount).first()).n, 0);
      assert.equal((await guard.prepare("SELECT count(*) AS n FROM sessions WHERE account_id IS NULL").first()).n, 1);
      assert.equal((await guard.prepare("SELECT count(*) AS n FROM audit_events WHERE account_id IS NULL").first()).n, 1);
    } finally {
      guard.close();
    }
  });

  it("applies 0003 as a rebuild that keeps every session, observation and audit value", async () => {
    const upgrade = createSqliteD1({ filePath: join(directory, "upgrade.sqlite") });
    try {
      // Built exactly one migration short of the rebuild, so `0003` runs against
      // a database that already holds rows — which is the production upgrade.
      const ordered = readMigrations();
      const rebuildIndex = ordered.findIndex(({ name }) => name.startsWith("0003_"));
      assert.ok(rebuildIndex > 0, "migrations/0003_*.sql must exist and follow the schema it rebuilds");
      upgrade.exec(ordered.slice(0, rebuildIndex).map(({ sql }) => sql).join("\n"));

      const accountId = `acct_${"5".repeat(32)}`;
      const wallet = `0x${"11".repeat(20)}`;
      const stamp = "2026-05-01T00:00:00.000Z";
      await upgrade.prepare("INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'active', 'pilot', ?, ?)")
        .bind(accountId, "upgrade-subject", wallet, stamp, stamp)
        .run();
      const insertSession = (id, accountRef, walletAddress, encrypted) => upgrade.prepare(`INSERT INTO sessions (id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at, created_at, updated_at)
        VALUES (?, ?, NULL, 'upgrade-subject', ?, 8453, ?, 1, ?, ?, 1700000000, 1700000001, ?, ?)`)
        .bind(id, accountRef, walletAddress, ORIGIN, encrypted, `${encrypted}.refresh`, stamp, stamp)
        .run();
      await insertSession("m".repeat(43), accountId, wallet, "v1.BOUND.BOUND");
      await insertSession("n".repeat(43), null, `0x${"22".repeat(20)}`, "v1.UNBOUND.UNBOUND");
      const insertObservation = (accountRef, observedDate, total) => upgrade.prepare(`INSERT INTO earning_history (account_id, unetwork_subject, wallet_address, observed_at, observed_date, total_licenses, last_24h, last_7d, last_30d, created_at, updated_at)
        VALUES (?, 'upgrade-subject', ?, ?, ?, ?, 2, 3, 4, ?, ?)`)
        .bind(accountRef, wallet, stamp, observedDate, total, stamp, stamp)
        .run();
      await insertObservation(accountId, "2026-05-01", 10);
      await insertObservation(null, "2026-05-02", 11);

      const insertEvent = (id, accountRef, eventType, metadata) => upgrade.prepare("INSERT INTO audit_events (id, account_id, event_type, metadata, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(id, accountRef, eventType, metadata, stamp)
        .run();
      await insertEvent("audit-bound", accountId, "auth.verified", '{"wallet":"0x11","attempt":1}');
      await insertEvent("audit-unbound", null, "auth.failed", "{}");

      const sessionColumns = "id, account_id, organization_id, unetwork_subject, wallet_address, chain_id, origin, key_version, encrypted_access_token, encrypted_refresh_token, access_expires_at, expires_at, created_at, updated_at";
      const observationColumns = "account_id, unetwork_subject, wallet_address, observed_at, observed_date, total_licenses, last_24h, last_7d, last_30d, created_at, updated_at";
      const eventColumns = "id, account_id, event_type, metadata, created_at";
      const sessionsBefore = (await upgrade.prepare(`SELECT ${sessionColumns} FROM sessions ORDER BY id`).all()).results;
      const observationsBefore = (await upgrade.prepare(`SELECT ${observationColumns} FROM earning_history ORDER BY observed_date`).all()).results;
      const eventsBefore = (await upgrade.prepare(`SELECT ${eventColumns} FROM audit_events ORDER BY id`).all()).results;
      assert.equal(sessionsBefore.length, 2);
      assert.equal(observationsBefore.length, 2);
      assert.equal(eventsBefore.length, 2);

      upgrade.exec(ordered[rebuildIndex].sql);

      const sessionsAfter = (await upgrade.prepare(`SELECT ${sessionColumns} FROM sessions ORDER BY id`).all()).results;
      const observationsAfter = (await upgrade.prepare(`SELECT ${observationColumns} FROM earning_history ORDER BY observed_date`).all()).results;
      const eventsAfter = (await upgrade.prepare(`SELECT ${eventColumns} FROM audit_events ORDER BY id`).all()).results;
      assert.deepEqual(sessionsAfter, sessionsBefore);
      assert.deepEqual(observationsAfter, observationsBefore);
      assert.deepEqual(eventsAfter, eventsBefore);

      // The rebuild finished: no scratch table survives it, and the indexes the
      // dropped tables took with them are back.
      const tableNames = (await upgrade.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).results
        .map((row) => row.name)
        .filter((name) => !name.startsWith("sqlite_"));
      assert.deepEqual(tableNames, [
        "accounts", "audit_events", "auth_challenges", "billing_events",
        "earning_history", "fleet_scan_jobs", "organization_members",
        "organizations", "sessions", "subscriptions", "usage_counters",
      ]);
      const indexNames = (await upgrade.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all()).results.map((row) => row.name);
      for (const name of ["sessions_expiry", "sessions_account", "earning_history_account", "audit_events_account", "audit_events_type"]) {
        assert.ok(indexNames.includes(name), `${name} must be recreated by the rebuild`);
      }

      // And the reference is in the schema, which is the whole point of the file.
      const sessionsSql = (await upgrade.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").first()).sql;
      const observationsSql = (await upgrade.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'earning_history'").first()).sql;
      const eventsSql = (await upgrade.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'").first()).sql;
      assert.match(sessionsSql, /account_id\s+TEXT REFERENCES accounts \(id\) ON DELETE CASCADE/);
      assert.match(observationsSql, /account_id\s+TEXT REFERENCES accounts \(id\) ON DELETE CASCADE/);
      assert.match(eventsSql, /account_id\s+TEXT REFERENCES accounts \(id\) ON DELETE CASCADE/);
    } finally {
      upgrade.close();
    }
  });
});

it("frozen full-source BFF reads the real pre0016 schema and refuses all pass writes", { skip: sqliteUnavailable }, async () => {
  const db = createSqliteD1();
  try {
    db.exec(readMigrations().filter(row => !row.name.startsWith("0016_") && !row.name.startsWith("0025_") && !row.name.startsWith("0040_") && !row.name.startsWith("0049_") && !row.name.startsWith("0051_") && !row.name.startsWith("0052_") && !row.name.startsWith("0053_") && !row.name.startsWith("0056_") && !row.name.startsWith("0059_license_pass_reconcile_scheduler") && !row.name.startsWith("0060_") && !row.name.startsWith("0065_")).map(row => row.sql).join("\n"));
    const handler = createBffRequestHandler({ env: { NODE_ENV: "development", BFF_MODE: "live", UNETWORK_ALLOWED_ORIGINS: ORIGIN, NODEHUB_STORAGE_KEY: STORAGE_KEY, NODEHUB_LICENSE_PASS_WRITES_FROZEN: "1", DB: db }, upstreamFetch: upstreamFor(firstAccount.address, "freeze-schema-fixture") });
    const signed = await signIn(handler, firstAccount); assert.equal(signed.status, 200);
    const cookie = signed.headers.getSetCookie()[0].split(";")[0];
    for (const path of ["/api/license-pass/config", "/api/license-pass/passes", "/api/license-pass/activity"]) {
      const response = await call(handler, path, { headers: { cookie, origin: ORIGIN } });
      assert.equal(response.status, 200, path + ": " + await response.text());
    }
    for (const path of ["/api/license-pass/activate", "/api/public/license-pass/claim", "/api/public/license-pass/request"]) {
      const response = await call(handler, path, { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: "{}" });
      assert.equal(response.status, 503, path); assert.equal((await response.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
    }
    const legacyPublish = await call(handler, "/api/license-pass/config", { method: "POST", headers: { cookie, origin: ORIGIN, "content-type": "application/json" }, body: JSON.stringify({ action: "publish", name: "Frozen legacy" }) });
    assert.equal(legacyPublish.status, 503); assert.equal((await legacyPublish.json()).error.code, "LICENSE_PASS_WRITES_FROZEN");
    assert.equal((await db.prepare("SELECT name FROM sqlite_master WHERE name='license_pass_definitions'").all()).results.length, 0);
  } finally { db.close(); }
});
