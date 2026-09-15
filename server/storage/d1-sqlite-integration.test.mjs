/**
 * End-to-end proof that the Cloudflare storage path is real, using a real SQLite
 * engine behind the D1 API instead of a hand-written fake.
 *
 * What this covers:
 *   - the committed migrations (`migrations/0001_init.sql` and
 *     `migrations/0002_fleet_scan_jobs.sql`) apply to a real SQLite engine, so
 *     the tables, CHECK constraints and unique indexes the D1 adapters write
 *     against are the ones the database actually parses;
 *   - the full sign-in flow through the real BFF creates durable account,
 *     organization, membership, subscription, usage and session rows;
 *   - provider tokens are never stored in the clear and the session cookie stays
 *     opaque;
 *   - a fresh set of adapters (a new isolate) over the same database and the
 *     same Worker Secret still authenticates the existing cookie;
 *   - a second identity gets its own tenant and cannot resolve as the first;
 *   - observed earning history round-trips through the same real database.
 *
 * `node:sqlite` is required; the suite skips itself when the runtime does not
 * provide it rather than failing for an unrelated reason.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { randomBytes } from "node:crypto";
import { privateKeyToAccount } from "viem/accounts";
import { createBffRequestHandler } from "../bff.mjs";
import { runNodeHandler } from "../runtime/http-bridge.mjs";
import { createD1EarningLicenseSnapshotStore } from "./d1-earning-history-store.mjs";
import { createD1TenantDirectory } from "./d1-tenant-store.mjs";

// Both committed migrations, in order: the schema the BFF's whole durable store
// set needs, including the `fleet_scan_jobs` table the fleet-scan adapter reads.
const MIGRATION = [
  readFileSync(new URL("../../migrations/0001_init.sql", import.meta.url), "utf8"),
  readFileSync(new URL("../../migrations/0002_fleet_scan_jobs.sql", import.meta.url), "utf8"),
].join("\n");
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
      "accounts", "audit_events", "auth_challenges", "billing_events",
      "earning_history", "fleet_scan_jobs", "organization_members",
      "organizations", "sessions", "subscriptions", "usage_counters",
    ]);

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

  it("persists account, organization, usage and encrypted session rows on sign-in", async () => {
    const verified = await signIn(handler, firstAccount);
    assert.equal(verified.status, 200, await verified.clone().text());
    sessionCookie = verified.headers.getSetCookie()[0].split(";")[0];

    accountRow = await db.prepare("SELECT id, wallet_address, plan_id, status FROM accounts WHERE unetwork_subject = ?").bind("subject-one").first();
    assert.ok(accountRow, "the account row must be in the database, not only in isolate memory");
    assert.equal(accountRow.wallet_address, firstAccount.address.toLowerCase());
    assert.equal(accountRow.plan_id, "pilot");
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
    assert.equal(subscription.plan_id, "pilot");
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
    assert.equal(data.planId, "pilot");
    assert.deepEqual(data.entitlements.capabilities, ["account.read", "message.assist"]);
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
});
