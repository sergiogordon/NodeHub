/**
 * D1-backed tenant directory.
 *
 * Contract: see `./contract.mjs`. The application layer keeps its synchronous
 * `tenants`/`bindings`/`subjects`/`billingEvents` Maps; this adapter owns the
 * round trip to D1:
 *
 *   hydrate()  read every tenant row group once per isolate
 *   persist()  compute the delta against D1 and queue it (no I/O)
 *   flush()    write, and only then accept the delta as durable
 *   loadTenant(accountId)
 *              read one account's row set back when a lookup misses the working
 *              set, so a session written by another isolate is resolvable here
 *
 * Two properties are load-bearing and are why `persist()` and `flush()` are
 * separate:
 *
 *   1. A response is never returned before the write it depends on landed. The
 *      request boundary awaits `flush()` after the handler, so a recycled
 *      isolate cannot confirm a sign-in whose account row D1 does not hold.
 *   2. A failed write is never reported as success. The accepted baseline only
 *      advances after the statements land, so a failure leaves the affected
 *      rows dirty and a later flush retries them.
 *
 * Nothing here is encrypted, and nothing needs to be. A tenant record holds a
 * verified Unetwork subject, a wallet address, a plan, member identities and one
 * usage counter; no provider secret reaches this table group. The Worker Secret
 * (`storageKey`) is therefore accepted for wiring symmetry with
 * `createD1WalletSessionStore` and deliberately unused, and no key material is
 * derived. Only the session adapter has anything to encrypt.
 *
 * Identity is the one rule the database has to enforce, because two isolates can
 * provision the same subject at the same moment. `accounts`, `organizations` and
 * `organization_members` are therefore written with plain INSERT, never with an
 * upsert that would silently rewrite the winner's row: the
 * `accounts_subject_unique` index rejects the losing writer, `flush()` fails
 * that request instead of confirming a binding D1 does not have, and the hydrate
 * memo is dropped so the next request re-reads the winner and converges on one
 * account.
 *
 * The mirror image of that rule is what hydrate refuses to do. A row group this
 * adapter cannot read is left exactly where it is - never rewritten, never
 * deleted - and is excluded from the working set and from the accepted baseline,
 * so a later flush cannot "clean up" data an operator still needs.
 */
import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_PLAN_ID, checkEntitlement, effectivePlanId, getPlanDefinition, planIdForSubscriptionStatus, publicEntitlements, usagePeriod } from "../entitlements.mjs";
import { ACCOUNT_ID, MAX_TENANTS, ORGANIZATION_ID, TenantDirectoryError, normalizeTenantWallet } from "../tenant-directory.mjs";

const MAX_BILLING_EVENTS = 50_000;
// The application caps one tenant at 100 members, and a monthly counter adds at
// most one row per account per period. Both totals only bound what hydrate is
// willing to load; the per-row checks below are what reject a bad record.
const MAX_MEMBERS_PER_TENANT = 100;
const MAX_USAGE_PERIODS_PER_TENANT = 120;
const MAX_MEMBER_ROWS = MAX_TENANTS * MAX_MEMBERS_PER_TENANT;
const MAX_USAGE_ROWS = MAX_TENANTS * MAX_USAGE_PERIODS_PER_TENANT;
const STATEMENTS_PER_BATCH = 100;
const SUBJECT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const WALLET_ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const BILLING_EVENT_ID = /^[A-Za-z0-9_.:-]{1,255}$/;
const PAYLOAD_HASH = /^[a-f0-9]{64}$/;
const PERIOD = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const MONTHLY_MESSAGE_ASSIST = "monthlyMessageAssist";
// Legacy rows use this type; new webhook rows retain their concrete Stripe event.
const BILLING_EVENT_TYPE = "subscription.updated";

// `accounts` is identity, so it is only ever inserted, or updated in place with
// the subject and wallet repeated in the WHERE clause: no statement here can
// re-point an existing row at a different identity.
const ACCOUNT_INSERT = `INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`;
const ACCOUNT_UPDATE = `UPDATE accounts SET status = ?, plan_id = ?, updated_at = ? WHERE id = ? AND unetwork_subject = ? AND wallet_address = ?`;
const ACCOUNT_DELETE = "DELETE FROM accounts WHERE id = ?";
const ORGANIZATION_INSERT = `INSERT INTO organizations (id, account_id, name, created_at) VALUES (?, ?, ?, ?)`;
const ORGANIZATION_DELETE = "DELETE FROM organizations WHERE id = ?";
const ORGANIZATION_DELETE_BY_ACCOUNT = "DELETE FROM organizations WHERE account_id = ?";
const MEMBER_INSERT = `INSERT INTO organization_members (organization_id, account_id, subject_id, wallet_address, role, created_at) VALUES (?, ?, ?, ?, ?, ?)`;
// The identity columns are the WHERE key, so `role` is the only writable column.
const MEMBER_UPDATE = `UPDATE organization_members SET role = ? WHERE organization_id = ? AND subject_id = ? AND wallet_address = ?`;
const MEMBER_DELETE = "DELETE FROM organization_members WHERE organization_id = ? AND subject_id = ? AND wallet_address = ?";
const MEMBER_DELETE_BY_ACCOUNT = "DELETE FROM organization_members WHERE account_id = ?";
const SUBSCRIPTION_UPSERT = `INSERT INTO subscriptions (account_id, provider, provider_customer_id, provider_subscription_id, plan_id, status, current_period_end, cancel_at_period_end, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET provider = excluded.provider, provider_customer_id = excluded.provider_customer_id, provider_subscription_id = excluded.provider_subscription_id, plan_id = excluded.plan_id, status = excluded.status, current_period_end = excluded.current_period_end, cancel_at_period_end = excluded.cancel_at_period_end, updated_at = excluded.updated_at`;
const LEGACY_SUBSCRIPTION_UPSERT = `INSERT INTO subscriptions (account_id, provider, provider_customer_id, provider_subscription_id, plan_id, status, current_period_end, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(account_id) DO UPDATE SET provider = excluded.provider, provider_customer_id = excluded.provider_customer_id, provider_subscription_id = excluded.provider_subscription_id, plan_id = excluded.plan_id, status = excluded.status, current_period_end = excluded.current_period_end, updated_at = excluded.updated_at`;
const SUBSCRIPTION_DELETE_BY_ACCOUNT = "DELETE FROM subscriptions WHERE account_id = ?";
const USAGE_UPSERT = `INSERT INTO usage_counters (account_id, period, feature, usage_count, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id, period, feature) DO UPDATE SET usage_count = excluded.usage_count, updated_at = excluded.updated_at`;
const USAGE_DELETE_BY_ACCOUNT = "DELETE FROM usage_counters WHERE account_id = ?";
// Replay protection is the primary key, so a duplicate is a plain INSERT the
// database rejects instead of a second application of the same event.
const BILLING_EVENT_INSERT = `INSERT INTO billing_events (event_id, account_id, event_type, payload_hash, processed_at) VALUES (?, ?, ?, ?, ?)`;
const BILLING_EVENT_DELETE = "DELETE FROM billing_events WHERE event_id = ?";
const BILLING_EVENT_DELETE_BY_ACCOUNT = "DELETE FROM billing_events WHERE account_id = ?";

// One row past each bound is read so an overflowing store is detected instead of
// silently truncated, exactly like the session adapter's cap.
const ACCOUNT_SELECT = `SELECT id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at FROM accounts ORDER BY id LIMIT ${MAX_TENANTS + 1}`;
const ORGANIZATION_SELECT = `SELECT id, account_id FROM organizations ORDER BY id LIMIT ${MAX_TENANTS + 1}`;
const MEMBER_SELECT = `SELECT organization_id, account_id, subject_id, wallet_address, role FROM organization_members ORDER BY organization_id, subject_id, wallet_address LIMIT ${MAX_MEMBER_ROWS + 1}`;
const SUBSCRIPTION_SELECT = `SELECT account_id, provider, provider_customer_id, provider_subscription_id, plan_id, status, current_period_end, cancel_at_period_end, updated_at FROM subscriptions ORDER BY account_id LIMIT ${MAX_TENANTS + 1}`;
const LEGACY_SUBSCRIPTION_SELECT = `SELECT account_id, provider, provider_customer_id, provider_subscription_id, plan_id, status, current_period_end, 0 AS cancel_at_period_end, updated_at FROM subscriptions ORDER BY account_id LIMIT ${MAX_TENANTS + 1}`;
const USAGE_SELECT = `SELECT account_id, period, feature, usage_count, updated_at FROM usage_counters ORDER BY account_id, period LIMIT ${MAX_USAGE_ROWS + 1}`;
const BILLING_EVENT_SELECT = `SELECT event_id, account_id, event_type, payload_hash, processed_at FROM billing_events ORDER BY event_id LIMIT ${MAX_BILLING_EVENTS + 1}`;
const BILLING_EVENT_FIND = "SELECT event_id, account_id, event_type, payload_hash, processed_at FROM billing_events WHERE event_id = ? LIMIT 1";

// The read-through counterparts of the wide selects above: one account's whole
// row set, reached by the columns the schema indexes it on. Each reads one row
// past its own bound so an overflowing row set is detected rather than silently
// truncated, exactly like the full hydrate does.
const LOADED_ACCOUNT_SELECT = "SELECT id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at FROM accounts WHERE id = ? LIMIT 1";
const LOADED_ORGANIZATION_SELECT = "SELECT id, account_id FROM organizations WHERE account_id = ? LIMIT 2";
const LOADED_MEMBER_SELECT = `SELECT organization_id, account_id, subject_id, wallet_address, role FROM organization_members WHERE account_id = ? ORDER BY organization_id, subject_id, wallet_address LIMIT ${MAX_MEMBERS_PER_TENANT + 1}`;
const LOADED_SUBSCRIPTION_SELECT = "SELECT account_id, provider, provider_customer_id, provider_subscription_id, plan_id, status, current_period_end, cancel_at_period_end, updated_at FROM subscriptions WHERE account_id = ? LIMIT 2";
const LEGACY_LOADED_SUBSCRIPTION_SELECT = "SELECT account_id, provider, provider_customer_id, provider_subscription_id, plan_id, status, current_period_end, 0 AS cancel_at_period_end, updated_at FROM subscriptions WHERE account_id = ? LIMIT 2";
const LOADED_USAGE_SELECT = `SELECT account_id, period, feature, usage_count, updated_at FROM usage_counters WHERE account_id = ? ORDER BY period LIMIT ${MAX_USAGE_PERIODS_PER_TENANT + 1}`;
const LOADED_BILLING_EVENT_SELECT = `SELECT event_id, account_id, event_type, payload_hash, processed_at FROM billing_events WHERE account_id = ? ORDER BY event_id LIMIT ${MAX_BILLING_EVENTS + 1}`;

/** A row that will not map to the application's shape, scoped to its row group. */
class RowUnreadable extends Error {}

function invalid() {
  return new Error("TENANT_DIRECTORY_STORAGE_INVALID");
}

function nowIso(now) {
  const timestamp = typeof now === "function" ? now() : now;
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) throw new TenantDirectoryError("TENANT_TIME_INVALID", 500);
  return date.toISOString();
}

function clone(value) {
  return structuredClone(value);
}

function bindingKey(subjectId, walletAddress) {
  return `${subjectId}:${walletAddress}`;
}

function memberKey(row) {
  return `${row.organizationId}|${row.subjectId}|${row.walletAddress}`;
}

function usageKey(row) {
  return `${row.accountId}|${row.period}|${row.feature}`;
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw invalid();
  return result.results;
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function isNullableText(value, max) {
  return value === null || value === undefined || (typeof value === "string" && value.length > 0 && value.length <= max);
}

function nullableText(value, max) {
  if (!isNullableText(value, max)) throw invalid();
  return value ?? null;
}

/**
 * The same bound as `nullableText`, but for a value that came from a verified
 * webhook payload rather than from this adapter's own state. A caller-supplied
 * field that cannot be encoded is a client error, not a storage fault: the
 * billing boundary only turns a `TenantDirectoryError` into a real status, so
 * anything else it catches becomes an unmapped 500.
 */
function billingText(value, max) {
  if (!isNullableText(value, max)) throw new TenantDirectoryError("BILLING_EVENT_INVALID", 400);
  return value ?? null;
}

/**
 * The application's tenant record, normalised the way the file adapter
 * normalises it. This is the one place a record is checked before it becomes
 * rows, so a record that cannot be encoded fails the request instead of writing
 * a partial change.
 */
function tenantRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  if (typeof value.accountId !== "string" || !ACCOUNT_ID.test(value.accountId)) throw invalid();
  if (typeof value.organizationId !== "string" || !ORGANIZATION_ID.test(value.organizationId)) throw invalid();
  if (typeof value.owner?.subjectId !== "string" || !SUBJECT_ID.test(value.owner.subjectId)) throw invalid();
  const ownerWallet = normalizeTenantWallet(value.owner.walletAddress);
  if (typeof value.plan !== "string" || !getPlanDefinition(value.plan)) throw invalid();
  if (!["active", "suspended"].includes(value.status)) throw invalid();
  if (!value.subscription || typeof value.subscription !== "object" || Array.isArray(value.subscription)) throw invalid();
  if (!Array.isArray(value.members) || value.members.length < 1 || value.members.length > MAX_MEMBERS_PER_TENANT) throw invalid();
  if (value.members.some(member => !["owner", "admin"].includes(member?.role))) throw invalid();
  if (!value.usage || typeof value.usage !== "object" || typeof value.usage.period !== "string" || !PERIOD.test(value.usage.period)) throw invalid();
  if (!Number.isSafeInteger(value.usage.monthlyMessageAssist) || value.usage.monthlyMessageAssist < 0) throw invalid();
  if (typeof value.createdAt !== "string" || !value.createdAt) throw invalid();
  const members = value.members.map(member => {
    if (typeof member?.subjectId !== "string" || !SUBJECT_ID.test(member.subjectId)) throw invalid();
    return { subjectId: member.subjectId, walletAddress: normalizeTenantWallet(member.walletAddress), role: member.role === "admin" ? "admin" : "owner" };
  });
  // The owner's own membership is what `resolveSession` matches against; a record
  // without it could never resolve a session, so it is a storage error here.
  if (!members.some(member => member.subjectId === value.owner.subjectId && member.walletAddress === ownerWallet && member.role === "owner")) throw invalid();
  const updatedAt = typeof value.updatedAt === "string" && value.updatedAt ? value.updatedAt : value.createdAt;
  return {
    accountId: value.accountId,
    organizationId: value.organizationId,
    status: value.status === "suspended" ? "suspended" : "active",
    plan: value.plan,
    subscription: {
      provider: nullableText(value.subscription.provider, 512),
      status: typeof value.subscription.status === "string" && value.subscription.status ? value.subscription.status : "unknown",
      customerId: nullableText(value.subscription.customerId, 512),
      subscriptionId: nullableText(value.subscription.subscriptionId, 512),
      currentPeriodEnd: nullableText(value.subscription.currentPeriodEnd, 512),
      cancelAtPeriodEnd: value.subscription.cancelAtPeriodEnd === true,
      updatedAt: typeof value.subscription.updatedAt === "string" && value.subscription.updatedAt ? value.subscription.updatedAt : updatedAt,
    },
    owner: { subjectId: value.owner.subjectId, walletAddress: ownerWallet },
    members,
    usage: { period: value.usage.period, monthlyMessageAssist: value.usage.monthlyMessageAssist },
    createdAt: value.createdAt,
    updatedAt,
  };
}

/** The compared shape of an `accounts` row. */
function accountRow(record) {
  return {
    id: record.accountId,
    subjectId: record.owner.subjectId,
    walletAddress: record.owner.walletAddress,
    status: record.status,
    planId: record.plan,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/**
 * `organizations.name` and `created_at` are insert-only: the application has no
 * organization name, so the canonical owner wallet is written as a stable,
 * non-secret label and deliberately never read back.
 */
function organizationRow(record) {
  return {
    logical: { id: record.organizationId, accountId: record.accountId },
    insert: { id: record.organizationId, accountId: record.accountId, name: record.owner.walletAddress, createdAt: record.createdAt },
  };
}

function memberRow(record, member) {
  return {
    logical: { organizationId: record.organizationId, accountId: record.accountId, subjectId: member.subjectId, walletAddress: member.walletAddress, role: member.role },
    insert: { organizationId: record.organizationId, accountId: record.accountId, subjectId: member.subjectId, walletAddress: member.walletAddress, role: member.role, createdAt: record.createdAt },
  };
}

function subscriptionRow(record) {
  const subscription = record.subscription;
  return {
    accountId: record.accountId,
    provider: subscription.provider,
    providerCustomerId: subscription.customerId,
    providerSubscriptionId: subscription.subscriptionId,
    planId: record.plan,
    status: subscription.status,
    currentPeriodEnd: subscription.currentPeriodEnd,
    cancelAtPeriodEnd: subscription.cancelAtPeriodEnd === true,
    updatedAt: subscription.updatedAt,
  };
}

/**
 * A usage row exists only for real consumption. The application's zero state is
 * a period and a zero count, which hydrate restores without needing a row;
 * `updated_at` is bookkeeping that is written but never compared.
 */
function usageRow(record) {
  return {
    logical: { accountId: record.accountId, period: record.usage.period, feature: MONTHLY_MESSAGE_ASSIST, usageCount: record.usage.monthlyMessageAssist },
    insert: { accountId: record.accountId, period: record.usage.period, feature: MONTHLY_MESSAGE_ASSIST, usageCount: record.usage.monthlyMessageAssist, updatedAt: record.updatedAt },
  };
}

function billingEventRow(eventId, event) {
  if (typeof eventId !== "string" || !BILLING_EVENT_ID.test(eventId)) throw invalid();
  if (!event || typeof event !== "object" || Array.isArray(event)) throw invalid();
  if (typeof event.accountId !== "string" || !ACCOUNT_ID.test(event.accountId)) throw invalid();
  if (typeof event.digest !== "string" || !PAYLOAD_HASH.test(event.digest)) throw invalid();
  if (typeof event.processedAt !== "string" || !event.processedAt) throw invalid();
  return {
    logical: { eventId, accountId: event.accountId, eventType: event.eventType ?? BILLING_EVENT_TYPE, payloadHash: event.digest, processedAt: event.processedAt },
    insert: { eventId, accountId: event.accountId, eventType: event.eventType ?? BILLING_EVENT_TYPE, payloadHash: event.digest, processedAt: event.processedAt },
  };
}

/** A stored row, or a `RowUnreadable` throw when it cannot mean what it says. */
function storedAccount(row) {
  const id = row?.id;
  if (typeof id !== "string" || !ACCOUNT_ID.test(id)) throw new RowUnreadable();
  const subjectId = row.unetwork_subject;
  if (typeof subjectId !== "string" || !SUBJECT_ID.test(subjectId)) throw new RowUnreadable();
  const walletAddress = row.wallet_address;
  // The schema enforces the canonical spelling; a foreign write that skips it is
  // not silently lowercased into a second identity.
  if (typeof walletAddress !== "string" || !WALLET_ADDRESS.test(walletAddress) || walletAddress !== walletAddress.toLowerCase()) throw new RowUnreadable();
  if (row.status !== "active" && row.status !== "suspended") throw new RowUnreadable();
  if (typeof row.plan_id !== "string" || !getPlanDefinition(row.plan_id)) throw new RowUnreadable();
  if (typeof row.created_at !== "string" || !row.created_at) throw new RowUnreadable();
  if (typeof row.updated_at !== "string" || !row.updated_at) throw new RowUnreadable();
  return { accountId: id, subjectId, walletAddress, status: row.status, planId: row.plan_id, createdAt: row.created_at, updatedAt: row.updated_at };
}

function storedOrganization(row) {
  const id = row?.id;
  const accountId = row?.account_id;
  if (typeof id !== "string" || !ORGANIZATION_ID.test(id)) throw new RowUnreadable();
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new RowUnreadable();
  return { id, accountId };
}

function storedMember(row) {
  const organizationId = row?.organization_id;
  const accountId = row?.account_id;
  const subjectId = row?.subject_id;
  const walletAddress = row?.wallet_address;
  if (typeof organizationId !== "string" || !ORGANIZATION_ID.test(organizationId)) throw new RowUnreadable();
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new RowUnreadable();
  if (typeof subjectId !== "string" || !SUBJECT_ID.test(subjectId)) throw new RowUnreadable();
  if (typeof walletAddress !== "string" || !WALLET_ADDRESS.test(walletAddress) || walletAddress !== walletAddress.toLowerCase()) throw new RowUnreadable();
  if (row.role !== "owner" && row.role !== "admin") throw new RowUnreadable();
  return { organizationId, accountId, subjectId, walletAddress, role: row.role };
}

function storedSubscription(row) {
  const accountId = row?.account_id;
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new RowUnreadable();
  if (typeof row.plan_id !== "string" || !getPlanDefinition(row.plan_id)) throw new RowUnreadable();
  if (typeof row.status !== "string" || !row.status) throw new RowUnreadable();
  if (typeof row.updated_at !== "string" || !row.updated_at) throw new RowUnreadable();
  if (![row.provider, row.provider_customer_id, row.provider_subscription_id, row.current_period_end].every(value => isNullableText(value, 512))) throw new RowUnreadable();
  if (row.cancel_at_period_end !== 0 && row.cancel_at_period_end !== 1) throw new RowUnreadable();
  return {
    accountId,
    provider: row.provider ?? null,
    providerCustomerId: row.provider_customer_id ?? null,
    providerSubscriptionId: row.provider_subscription_id ?? null,
    planId: row.plan_id,
    status: row.status,
    currentPeriodEnd: row.current_period_end ?? null,
    cancelAtPeriodEnd: row.cancel_at_period_end === 1,
    updatedAt: row.updated_at,
  };
}

function storedUsage(row) {
  const accountId = row?.account_id;
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new RowUnreadable();
  if (typeof row.period !== "string" || !PERIOD.test(row.period)) throw new RowUnreadable();
  if (row.feature !== MONTHLY_MESSAGE_ASSIST) throw new RowUnreadable();
  if (!Number.isSafeInteger(row.usage_count) || row.usage_count < 0) throw new RowUnreadable();
  return { accountId, period: row.period, feature: MONTHLY_MESSAGE_ASSIST, usageCount: row.usage_count };
}

function storedBillingEvent(row) {
  const eventId = row?.event_id;
  const accountId = row?.account_id;
  const payloadHash = row?.payload_hash;
  if (typeof eventId !== "string" || !BILLING_EVENT_ID.test(eventId)) throw new RowUnreadable();
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new RowUnreadable();
  const eventType = row.event_type;
  if (typeof eventType !== "string" || !/^(?:customer\.subscription\.(?:created|updated|deleted)|subscription\.updated)$/.test(eventType)) throw new RowUnreadable();
  if (typeof payloadHash !== "string" || !PAYLOAD_HASH.test(payloadHash)) throw new RowUnreadable();
  if (typeof row.processed_at !== "string" || !row.processed_at) throw new RowUnreadable();
  return { eventId, accountId, eventType, payloadHash, processedAt: row.processed_at };
}

/**
 * A constraint rejection is not a transient outage: the database refused to
 * write a row because the identity or the event id it carries already exists.
 */
function isConstraintViolation(error) {
  let current = error;
  for (let depth = 0; current && depth < 8; depth += 1) {
    const message = current instanceof Error ? current.message : String(current);
    if (/UNIQUE constraint failed|FOREIGN KEY constraint failed|CHECK constraint failed|NOT NULL constraint failed|SQLITE_CONSTRAINT/i.test(message)) return true;
    current = current instanceof Error ? current.cause : null;
  }
  return false;
}

export function createD1TenantDirectory({ db, storageKey, now = Date.now, keyVersion = 1 } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("TENANT_DIRECTORY_STORAGE_CONFIG_INVALID");
  if (!Number.isSafeInteger(keyVersion) || keyVersion <= 0) throw new Error("TENANT_DIRECTORY_KEY_VERSION_INVALID");
  // Accepted for wiring symmetry with `createD1WalletSessionStore`, unused by
  // design: no tenant row is a secret, so there is no key to derive.
  void storageKey;

  const tenants = new Map();
  const bindings = new Map();
  const subjects = new Map();
  const billingEvents = new Map();
  const meteredRequests = new Set();
  // What the adapter believes D1 currently holds, per table. Only a completed
  // write advances it, so a failed write leaves the delta queueable.
  let accepted = emptyAccepted();
  // The delta the drain is writing, or the one queued for it. `applied` records
  // how many of its statement groups already landed, so a transient failure
  // resumes instead of re-sending a group D1 has taken.
  let pending = null;
  // A mutation that arrived while a write was suspended, or while `pending` had
  // partly landed. Its statements cannot be derived yet: `accepted` has not
  // advanced past the in-flight batch, so a delta built now would re-emit rows
  // that batch is about to insert. It is rebuilt once that batch completes.
  let dirty = false;
  // The batch a `db.batch()` call is suspended on, and the single drain that owns
  // `pending`. Concurrent requests share the drain rather than racing for it.
  let inFlight = null;
  let draining = false;
  let flushing = null;
  let hydration = null;
  // Rows the last successful hydrate could not read. They are deliberately left
  // in the database rather than deleted or rewritten, so corruption stays
  // investigable.
  let unreadable = { tenants: 0, organizations: 0, members: 0, subscriptions: 0, usage: 0, billingEvents: 0 };
  let subscriptionCancelAtPeriodEndSupported = null;

  function emptyAccepted() {
    return {
      accounts: new Map(),
      organizations: new Map(),
      members: new Map(),
      subscriptions: new Map(),
      usage: new Map(),
      billingEvents: new Map(),
    };
  }

  function resolveTenant(session) {
    if (!session || typeof session !== "object") throw new TenantDirectoryError("TENANT_SESSION_INVALID", 401);
    if (typeof session.tenantId !== "string" || !ACCOUNT_ID.test(session.tenantId)) throw new TenantDirectoryError("TENANT_SESSION_MISSING", 401);
    const tenant = tenants.get(session.tenantId);
    if (!tenant) throw new TenantDirectoryError("TENANT_NOT_FOUND", 401);
    if (typeof session.subjectId !== "string" || !SUBJECT_ID.test(session.subjectId)) throw new TenantDirectoryError("TENANT_SUBJECT_INVALID", 401);
    const walletAddress = normalizeTenantWallet(session.walletAddress);
    const member = tenant.members.find(candidate => candidate.subjectId === session.subjectId && candidate.walletAddress === walletAddress);
    if (!member || tenant.organizationId !== session.organizationId || tenant.status !== "active") throw new TenantDirectoryError("TENANT_SESSION_BINDING_MISMATCH", 401);
    return tenant;
  }

  function provisionForIdentity({ subjectId, walletAddress } = {}) {
    if (typeof subjectId !== "string" || !SUBJECT_ID.test(subjectId)) throw new TenantDirectoryError("TENANT_SUBJECT_INVALID", 401);
    const normalizedWallet = normalizeTenantWallet(walletAddress);
    const key = bindingKey(subjectId, normalizedWallet);
    const existingId = bindings.get(key);
    if (existingId) {
      const existing = tenants.get(existingId);
      if (!existing) throw new TenantDirectoryError("TENANT_DIRECTORY_INDEX_CORRUPT", 500);
      return clone(existing);
    }
    const subjectTenantId = subjects.get(subjectId);
    if (subjectTenantId) {
      const existing = tenants.get(subjectTenantId);
      if (!existing || existing.owner.walletAddress !== normalizedWallet) throw new TenantDirectoryError("TENANT_SUBJECT_WALLET_CONFLICT", 409);
      return clone(existing);
    }
    if (tenants.size >= MAX_TENANTS) throw new TenantDirectoryError("TENANT_CAPACITY", 429);
    const timestamp = nowIso(now);
    const tenant = {
      accountId: `acct_${randomUUID().replaceAll("-", "")}`,
      organizationId: `org_${randomUUID().replaceAll("-", "")}`,
      status: "active",
      plan: DEFAULT_PLAN_ID,
      subscription: {
        provider: null,
        status: "not_configured",
        customerId: null,
        subscriptionId: null,
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        updatedAt: timestamp,
      },
      owner: { subjectId, walletAddress: normalizedWallet },
      members: [{ subjectId, walletAddress: normalizedWallet, role: "owner" }],
      usage: { period: usagePeriod(now), monthlyMessageAssist: 0 },
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    tenants.set(tenant.accountId, tenant);
    bindings.set(key, tenant.accountId);
    subjects.set(subjectId, tenant.accountId);
    persist();
    return clone(tenant);
  }

  function ensureSession(session) {
    if (session?.tenantId) {
      const tenant = resolveTenant(session);
      return { tenant: clone(tenant), tenantId: tenant.accountId, organizationId: tenant.organizationId, changed: false };
    }
    const tenant = provisionForIdentity(session ?? {});
    return { tenant, tenantId: tenant.accountId, organizationId: tenant.organizationId, changed: true };
  }

  function publicSession(session) {
    const tenant = resolveTenant(session);
    const entitlements = publicEntitlements(tenant, now);
    return {
      accountId: tenant.accountId,
      organizationId: tenant.organizationId,
      planId: entitlements.planId,
      subscriptionStatus: tenant.subscription.status,
      entitlements,
    };
  }

  function authorize(session, capability, quantity = 1) {
    const tenant = resolveTenant(session);
    const effectiveTenant = { ...tenant, plan: effectivePlanId(tenant.plan, tenant.subscription.status) };
    const decision = checkEntitlement(effectiveTenant, capability, { quantity, now });
    if (!decision.allowed) throw new TenantDirectoryError(decision.code, decision.code === "PLAN_USAGE_LIMIT_REACHED" ? 429 : 402);
    return decision;
  }

  async function runMetered(session, quantity, work) {
    const id = resolveTenant(session).accountId;
    if (meteredRequests.has(id)) throw new TenantDirectoryError("MESSAGE_ASSIST_IN_PROGRESS", 409);
    meteredRequests.add(id);
    try {
      authorize(session, "message.assist", quantity);
      const { value, consumed } = await work();
      if (!Number.isSafeInteger(consumed) || consumed < 0 || consumed > quantity) throw new TenantDirectoryError("TENANT_USAGE_INVALID", 500);
      // Usage is only consumed once the work reported success.
      if (consumed > 0) transaction(() => consume(session, MONTHLY_MESSAGE_ASSIST, consumed));
      return value;
    } finally { meteredRequests.delete(id); }
  }

  function consume(session, metric, quantity = 1) {
    if (metric !== MONTHLY_MESSAGE_ASSIST || !Number.isSafeInteger(quantity) || quantity < 1) throw new TenantDirectoryError("TENANT_USAGE_INVALID", 400);
    const tenant = resolveTenant(session);
    authorize(session, "message.assist", quantity);
    return withRecordUndo(tenant, () => {
      const period = usagePeriod(now);
      if (tenant.usage.period !== period) tenant.usage = { period, monthlyMessageAssist: 0 };
      tenant.usage.monthlyMessageAssist += quantity;
      tenant.updatedAt = nowIso(now);
      persist();
      return { period, metric, quantity, total: tenant.usage.monthlyMessageAssist };
    });
  }

  function applySubscriptionEvent({ eventId, eventType = BILLING_EVENT_TYPE, accountId: targetAccountId, provider = "stripe", status, planId, customerId = null, subscriptionId = null, currentPeriodEnd = null, cancelAtPeriodEnd = false, signedPayloadHash = null, legacyPayloadHash = null } = {}) {
    if (typeof eventId !== "string" || !BILLING_EVENT_ID.test(eventId)) throw new TenantDirectoryError("BILLING_EVENT_ID_INVALID", 400);
    const digestFor = fields => createHash("sha256").update(JSON.stringify(fields)).digest("hex");
    const stateDigest = digestFor([targetAccountId, provider, status, planId, customerId, subscriptionId, currentPeriodEnd, cancelAtPeriodEnd === true]);
    const legacyStateDigest = digestFor([targetAccountId, provider, status, planId, customerId, subscriptionId, currentPeriodEnd]);
    if ((signedPayloadHash !== null && !PAYLOAD_HASH.test(signedPayloadHash))
      || (legacyPayloadHash !== null && !PAYLOAD_HASH.test(legacyPayloadHash))) throw new TenantDirectoryError("BILLING_EVENT_DIGEST_INVALID", 400);
    const digest = signedPayloadHash ?? stateDigest;
    const previous = billingEvents.get(eventId);
    if (previous) {
      const acceptedDigests = new Set([stateDigest, legacyStateDigest, signedPayloadHash, legacyPayloadHash].filter(Boolean));
      if (previous.accountId !== targetAccountId || (previous.digest && !acceptedDigests.has(previous.digest))) throw new TenantDirectoryError("BILLING_EVENT_CONFLICT", 409);
      return { state: "duplicate", eventId, accountId: previous.accountId };
    }
    if (typeof targetAccountId !== "string" || !ACCOUNT_ID.test(targetAccountId)) throw new TenantDirectoryError("BILLING_TENANT_ID_INVALID", 400);
    const tenant = tenants.get(targetAccountId);
    if (!tenant) throw new TenantDirectoryError("BILLING_TENANT_NOT_FOUND", 404);
    if (typeof planId !== "string" || !getPlanDefinition(planId)) throw new TenantDirectoryError("BILLING_PLAN_INVALID", 400);
    if (typeof eventType !== "string" || !/^(?:customer\.subscription\.(?:created|updated|deleted)|subscription\.updated)$/.test(eventType)) throw new TenantDirectoryError("BILLING_EVENT_TYPE_INVALID", 400);
    if (tenant.subscription.customerId && customerId !== tenant.subscription.customerId) throw new TenantDirectoryError("BILLING_CUSTOMER_MISMATCH", 409);
    if (customerId && [...tenants.values()].some(other => other.accountId !== targetAccountId && other.subscription.customerId === customerId)) throw new TenantDirectoryError("BILLING_CUSTOMER_MISMATCH", 409);
    // Never evict replay protection to make room for new events. A deployment
    // that reaches this needs a retention policy, not a silent eviction.
    if (billingEvents.size >= MAX_BILLING_EVENTS) throw new TenantDirectoryError("BILLING_EVENT_CAPACITY", 503);
    const timestamp = nowIso(now);
    const replaceableSubscriptionStates = new Set(["not_configured", "canceled", "incomplete_expired"]);
    if (tenant.subscription.subscriptionId && subscriptionId !== tenant.subscription.subscriptionId
      && !replaceableSubscriptionStates.has(tenant.subscription.status)) {
      return withRecordUndo(tenant, () => {
        // Keep the replay ledger even when a delayed event belongs to a prior
        // subscription, while preserving the currently linked subscription.
        billingEvents.set(eventId, { accountId: targetAccountId, eventType, processedAt: timestamp, digest });
        persist();
        return { state: "stale", eventId, accountId: targetAccountId, subscriptionId: tenant.subscription.subscriptionId };
      });
    }
    const providerValue = typeof provider === "string" && provider ? provider : null;
    const statusValue = typeof status === "string" && status ? status : "unknown";
    // Validated before anything is mutated, and before `tenantRecord` sees the
    // record: an over-long field is a client error on this request instead of an
    // unencodable record that only fails later as a storage fault.
    billingText(providerValue, 512);
    billingText(statusValue, 512);
    return withRecordUndo(tenant, () => {
      tenant.plan = planIdForSubscriptionStatus(planId, statusValue, tenant.plan);
      tenant.subscription = {
        provider: providerValue,
        status: statusValue,
        customerId: billingText(customerId, 512),
        subscriptionId: billingText(subscriptionId, 512),
        currentPeriodEnd: billingText(currentPeriodEnd, 512),
        cancelAtPeriodEnd: cancelAtPeriodEnd === true,
        updatedAt: timestamp,
      };
      tenant.updatedAt = timestamp;
      // The event row and the subscription change are one delta, and `flush()`
      // writes the subscription first, so a partial failure can never leave a
      // replay looking like `duplicate` for a plan change that never landed.
      billingEvents.set(eventId, { accountId: targetAccountId, eventType, processedAt: timestamp, digest });
      persist();
      return { state: "applied", eventId, accountId: targetAccountId, planId: tenant.plan, subscriptionStatus: tenant.subscription.status };
    });
  }

  function getTenant(targetAccountId) {
    if (typeof targetAccountId !== "string" || !ACCOUNT_ID.test(targetAccountId)) throw new TenantDirectoryError("TENANT_ID_INVALID", 400);
    const tenant = tenants.get(targetAccountId);
    if (!tenant) throw new TenantDirectoryError("TENANT_NOT_FOUND", 404);
    return clone(tenant);
  }

  /**
   * Mutations become visible only when they can be encoded and, later, written.
   *
   * A mutation mutates the working set and the index maps before `persist()`
   * encodes the delta, so an encoding failure would otherwise leave a tenant, a
   * usage increment or a subscription change readable in this isolate that the
   * database will never have. Restoring the snapshot is what keeps "readable"
   * and "durable" the same thing.
   */
  function snapshotIndexes() {
    return {
      tenants: new Map(tenants),
      bindings: new Map(bindings),
      subjects: new Map(subjects),
      billingEvents: new Map(billingEvents),
    };
  }

  function restoreIndexes(snapshot) {
    tenants.clear();
    for (const [key, value] of snapshot.tenants) tenants.set(key, value);
    bindings.clear();
    for (const [key, value] of snapshot.bindings) bindings.set(key, value);
    subjects.clear();
    for (const [key, value] of snapshot.subjects) subjects.set(key, value);
    billingEvents.clear();
    for (const [key, value] of snapshot.billingEvents) billingEvents.set(key, value);
  }

  function transaction(operation) {
    const before = snapshotIndexes();
    try {
      return operation();
    } catch (error) {
      restoreIndexes(before);
      throw error;
    }
  }

  /**
   * Mutate one tenant record and put it back exactly as it was if anything
   * throws.
   *
   * `snapshotIndexes` copies the *references* held by the working-set maps, so
   * restoring them undoes membership but not an in-place edit to a record that is
   * still in the set. Without this, a rejected write left the new plan or the
   * spent usage visible in this isolate while D1 still held the old value — and
   * the plan is what `authorize()` reads.
   */
  function withRecordUndo(tenant, mutate) {
    const before = clone(tenant);
    try {
      return mutate();
    } catch (error) {
      for (const key of Object.keys(tenant)) if (!(key in before)) delete tenant[key];
      Object.assign(tenant, before);
      throw error;
    }
  }

  /**
   * Build the row delta for the current working set against what D1 is believed
   * to hold. Pure: no I/O, so an un-encodable record surfaces through
   * `persist()` and a database failure surfaces through `flush()`.
   */
  function buildDelta() {
    const next = {
      accounts: new Map(accepted.accounts),
      organizations: new Map(accepted.organizations),
      members: new Map(accepted.members),
      subscriptions: new Map(accepted.subscriptions),
      usage: new Map(accepted.usage),
      billingEvents: new Map(accepted.billingEvents),
    };
    const deletions = [];
    const unitsByAccount = new Map();

    // A tenant that left the working set takes its rows with it. Children are
    // deleted before the parent so the foreign keys stay satisfied without
    // depending on cascade behaviour.
    const removed = new Set();
    for (const accountId of accepted.accounts.keys()) if (!tenants.has(accountId)) removed.add(accountId);
    if (removed.size) {
      for (const accountId of removed) {
        deletions.push({ kind: "memberDeleteByAccount", accountId });
        deletions.push({ kind: "usageDeleteByAccount", accountId });
        deletions.push({ kind: "subscriptionDelete", accountId });
        deletions.push({ kind: "organizationDeleteByAccount", accountId });
        deletions.push({ kind: "billingEventDeleteByAccount", accountId });
        deletions.push({ kind: "accountDelete", accountId });
      }
      for (const [key, row] of next.members) if (removed.has(row.accountId)) next.members.delete(key);
      for (const [key, row] of next.organizations) if (removed.has(row.accountId)) next.organizations.delete(key);
      for (const [key, row] of next.usage) if (removed.has(row.accountId)) next.usage.delete(key);
      for (const [key, row] of next.billingEvents) if (removed.has(row.accountId)) next.billingEvents.delete(key);
      for (const accountId of removed) next.subscriptions.delete(accountId);
      for (const accountId of removed) next.accounts.delete(accountId);
    }

    const impliedOrganizations = new Set();
    const impliedMembers = new Set();
    const impliedSubscriptions = new Set();
    const impliedUsage = new Set();
    const impliedBillingEvents = new Set();

    for (const tenant of tenants.values()) {
      const record = tenantRecord(tenant);
      const account = accountRow(record);
      const rows = [];
      const acceptedAccount = next.accounts.get(account.id);
      if (!acceptedAccount) {
        rows.push({ kind: "accountInsert", row: account });
      } else {
        // The database index is the backstop; this states the same rule in memory
        // so a drifted identity fails loudly instead of being rewritten.
        if (acceptedAccount.subjectId !== account.subjectId || acceptedAccount.walletAddress !== account.walletAddress) throw invalid();
        if (JSON.stringify(acceptedAccount) !== JSON.stringify(account)) rows.push({ kind: "accountUpdate", row: account });
      }
      next.accounts.set(account.id, account);

      const organization = organizationRow(record);
      impliedOrganizations.add(organization.logical.id);
      const acceptedOrganization = next.organizations.get(organization.logical.id);
      if (!acceptedOrganization) {
        rows.push({ kind: "organizationInsert", row: organization.insert });
        next.organizations.set(organization.logical.id, organization.logical);
      } else if (acceptedOrganization.accountId !== organization.logical.accountId) {
        throw invalid();
      }

      for (const member of record.members) {
        const row = memberRow(record, member);
        const key = memberKey(row.logical);
        impliedMembers.add(key);
        const acceptedMember = next.members.get(key);
        if (!acceptedMember) {
          rows.push({ kind: "memberInsert", row: row.insert });
          next.members.set(key, row.logical);
        } else if (acceptedMember.accountId !== row.logical.accountId) {
          throw invalid();
        } else if (acceptedMember.role !== row.logical.role) {
          rows.push({ kind: "memberUpdate", row: row.logical });
          next.members.set(key, row.logical);
        }
      }

      const subscription = subscriptionRow(record);
      impliedSubscriptions.add(subscription.accountId);
      const acceptedSubscription = next.subscriptions.get(subscription.accountId);
      if (!acceptedSubscription || JSON.stringify(acceptedSubscription) !== JSON.stringify(subscription)) rows.push({ kind: "subscriptionUpsert", row: subscription });
      next.subscriptions.set(subscription.accountId, subscription);

      if (record.usage.monthlyMessageAssist > 0) {
        const usage = usageRow(record);
        const key = usageKey(usage.logical);
        impliedUsage.add(key);
        const acceptedUsage = next.usage.get(key);
        if (!acceptedUsage || acceptedUsage.usageCount !== usage.logical.usageCount) rows.push({ kind: "usageUpsert", row: usage.insert });
        next.usage.set(key, usage.logical);
      }

      unitsByAccount.set(record.accountId, rows);
    }

    for (const [eventId, event] of billingEvents) {
      const row = billingEventRow(eventId, event);
      // An event cannot outlive its account, and an event whose account did not
      // load is not the application's replay memory.
      if (!tenants.has(row.logical.accountId)) continue;
      impliedBillingEvents.add(eventId);
      // A written billing event is immutable: the row is the replay guard, so the
      // adapter never rewrites one.
      if (next.billingEvents.has(eventId)) continue;
      const accountUnit = unitsByAccount.get(row.logical.accountId) ?? [];
      accountUnit.push({ kind: "billingEventInsert", row: row.insert });
      if (accountUnit.length > STATEMENTS_PER_BATCH) throw invalid();
      unitsByAccount.set(row.logical.accountId, accountUnit);
      next.billingEvents.set(eventId, row.logical);
    }

    for (const [key, row] of next.members) {
      if (impliedMembers.has(key)) continue;
      // Carried as columns rather than a joined key: a subject id may contain any
      // printable character, so re-splitting a composite key would be lossy.
      deletions.push({ kind: "memberDelete", organizationId: row.organizationId, subjectId: row.subjectId, walletAddress: row.walletAddress });
      next.members.delete(key);
    }
    for (const [key] of next.organizations) if (!impliedOrganizations.has(key)) { deletions.push({ kind: "organizationDelete", id: key }); next.organizations.delete(key); }
    for (const key of [...next.subscriptions.keys()]) if (!impliedSubscriptions.has(key)) { deletions.push({ kind: "subscriptionDelete", accountId: key }); next.subscriptions.delete(key); }
    for (const [key, row] of next.usage) {
      if (impliedUsage.has(key)) continue;
      // A counter for a period that has rolled over is history, not a stale
      // record: the application only ever holds the latest period, and deleting
      // the previous one would destroy the only evidence it happened.
      if (tenants.has(row.accountId)) continue;
      deletions.push({ kind: "usageDeleteByAccount", accountId: row.accountId });
      next.usage.delete(key);
    }
    for (const [key] of next.billingEvents) if (!impliedBillingEvents.has(key)) { deletions.push({ kind: "billingEventDelete", eventId: key }); next.billingEvents.delete(key); }

    // Which identities this delta introduces, as opposed to updating ones the
    // database is already known to hold. It is what a rejected write is allowed
    // to remove from the working set: only the phantom rows this delta would
    // have created, never a tenant some earlier batch group already landed.
    const introduced = {
      accounts: [...next.accounts.keys()].filter((accountId) => !accepted.accounts.has(accountId)),
      billingEvents: [...next.billingEvents.keys()].filter((eventId) => !accepted.billingEvents.has(eventId)),
    };
    return { deletions, units: [...unitsByAccount.values()].filter(unit => unit.length > 0), accepted: next, introduced };
  }

  function statementFor(operation) {
    switch (operation.kind) {
      case "accountInsert": {
        const { row } = operation;
        return db.prepare(ACCOUNT_INSERT).bind(row.id, row.subjectId, row.walletAddress, row.status, row.planId, row.createdAt, row.updatedAt);
      }
      case "accountUpdate": {
        const { row } = operation;
        return db.prepare(ACCOUNT_UPDATE).bind(row.status, row.planId, row.updatedAt, row.id, row.subjectId, row.walletAddress);
      }
      case "accountDelete":
        return db.prepare(ACCOUNT_DELETE).bind(operation.accountId);
      case "organizationInsert": {
        const { row } = operation;
        return db.prepare(ORGANIZATION_INSERT).bind(row.id, row.accountId, row.name, row.createdAt);
      }
      case "organizationDelete":
        return db.prepare(ORGANIZATION_DELETE).bind(operation.id);
      case "organizationDeleteByAccount":
        return db.prepare(ORGANIZATION_DELETE_BY_ACCOUNT).bind(operation.accountId);
      case "memberInsert": {
        const { row } = operation;
        return db.prepare(MEMBER_INSERT).bind(row.organizationId, row.accountId, row.subjectId, row.walletAddress, row.role, row.createdAt);
      }
      case "memberUpdate": {
        const { row } = operation;
        return db.prepare(MEMBER_UPDATE).bind(row.role, row.organizationId, row.subjectId, row.walletAddress);
      }
      case "memberDelete": {
        return db.prepare(MEMBER_DELETE).bind(operation.organizationId, operation.subjectId, operation.walletAddress);
      }
      case "memberDeleteByAccount":
        return db.prepare(MEMBER_DELETE_BY_ACCOUNT).bind(operation.accountId);
      case "subscriptionUpsert": {
        const { row } = operation;
        if (subscriptionCancelAtPeriodEndSupported === false) {
          if (row.cancelAtPeriodEnd) throw invalid();
          return db.prepare(LEGACY_SUBSCRIPTION_UPSERT).bind(row.accountId, row.provider, row.providerCustomerId, row.providerSubscriptionId, row.planId, row.status, row.currentPeriodEnd, row.updatedAt);
        }
        return db.prepare(SUBSCRIPTION_UPSERT).bind(row.accountId, row.provider, row.providerCustomerId, row.providerSubscriptionId, row.planId, row.status, row.currentPeriodEnd, row.cancelAtPeriodEnd ? 1 : 0, row.updatedAt);
      }
      case "subscriptionDelete":
        return db.prepare(SUBSCRIPTION_DELETE_BY_ACCOUNT).bind(operation.accountId);
      case "usageUpsert": {
        const { row } = operation;
        return db.prepare(USAGE_UPSERT).bind(row.accountId, row.period, row.feature, row.usageCount, row.updatedAt);
      }
      case "usageDeleteByAccount":
        return db.prepare(USAGE_DELETE_BY_ACCOUNT).bind(operation.accountId);
      case "billingEventInsert": {
        const { row } = operation;
        return db.prepare(BILLING_EVENT_INSERT).bind(row.eventId, row.accountId, row.eventType, row.payloadHash, row.processedAt);
      }
      case "billingEventDelete":
        return db.prepare(BILLING_EVENT_DELETE).bind(operation.eventId);
      case "billingEventDeleteByAccount":
        return db.prepare(BILLING_EVENT_DELETE_BY_ACCOUNT).bind(operation.accountId);
      default:
        throw invalid();
    }
  }

  /**
   * Batch calls, grouped so one tenant's row set is never split. An account row
   * without its organization and owner member is an unreadable tenant, and a
   * re-provision cannot repair it because the unique index rejects the second
   * insert, so the whole row set has to land in one `batch()` call. A billing
   * event is grouped with its subscription update in that same account batch so
   * a replay record can never land without the state change it represents.
   */
  function statementGroups(batch) {
    const groups = [];
    for (const group of chunk(batch.deletions.map(statementFor), STATEMENTS_PER_BATCH)) groups.push(group);
    for (const unit of batch.units) groups.push(unit.map(statementFor));
    return groups;
  }

  function persist() {
    // A record that cannot be encoded is the caller's own mutation failing, so
    // it is raised here, inside the caller's request, and the caller's
    // `transaction` restores the working set. This matches the file adapter,
    // where `persistState` throwing rolls the mutation back.
    //
    // It is deliberately not deferred to `flush()`. `pending` and `flush()` are
    // isolate-wide while a request is not, so an error recorded there would be
    // reported by whichever request happened to flush next — failing a request
    // whose own work was fine, or confirming one whose record never encoded.
    const next = buildDelta();
    // `pending` may only be replaced while none of it has reached D1. Once a
    // group has landed, or a write is suspended on one, the queued object has to
    // keep its `applied` marker and its `accepted` baseline: a delta rebuilt from
    // the un-advanced `accepted` re-emits identity rows as plain INSERTs, and the
    // next drain reads those duplicates as lost provisioning races and drops
    // tenants the database already holds.
    if (inFlight || (pending && (pending.applied ?? 0) > 0)) {
      dirty = true;
      return;
    }
    pending = next;
    dirty = false;
  }

  /**
   * Remove exactly the identities a rejected delta would have introduced.
   *
   * Only the rows *this* delta created are removed, never a tenant some earlier
   * group of the same batch already landed and never a record the database is
   * known to hold with a different value: that one is left for the forced
   * re-hydrate to replace, which is what stops a rejected update from being
   * retried forever. Anything else would take durable tenants out of the working
   * set and turn one lost race into missing accounts for other sessions in this
   * isolate.
   */
  function dropIntroducedRows(introduced) {
    for (const accountId of introduced.accounts) {
      const tenant = tenants.get(accountId);
      if (!tenant || accepted.accounts.has(accountId)) continue;
      tenants.delete(accountId);
      bindings.delete(bindingKey(tenant.owner.subjectId, tenant.owner.walletAddress));
      subjects.delete(tenant.owner.subjectId);
    }
    for (const eventId of introduced.billingEvents) if (!accepted.billingEvents.has(eventId)) billingEvents.delete(eventId);
  }

  /**
   * Drain every delta that exists, including one that a concurrent request
   * queues while this drain is suspended on I/O. `pending` is cleared only after
   * its own write lands, so a failure never discards a newer request's delta and
   * a success never leaves a queued delta behind.
   *
   * One drain runs per isolate at a time; a caller that arrives mid-drain shares
   * its promise rather than racing it for `pending`.
   */
  function flush() {
    if (!draining) {
      // Set before the drain starts so a drain that finishes without awaiting
      // anything still clears the guard instead of leaving `flushing` installed.
      draining = true;
      flushing = drain();
    }
    return flushing;
  }

  async function drain() {
    try {
      while (pending) {
        const batch = pending;
        try {
          // A schema migration may land while this isolate is alive. Recheck the
          // additive cancellation column before choosing the legacy write shape.
          if (subscriptionCancelAtPeriodEndSupported === false) {
            const subscriptionWrite = batch.units.flat().find(operation => operation.kind === "subscriptionUpsert");
            if (subscriptionWrite) await loadSubscriptionRows(subscriptionWrite.row.accountId);
          }
          // `db.batch()` is atomic per call, and a delta can span several calls.
          // Progress is therefore recorded per group: without it, a transient
          // failure after group 1 landed would re-send group 1 on the retry, and
          // its already-written identity row would come back as a constraint
          // violation — reporting a conflict for a race that never happened and
          // dropping a tenant the database holds.
          const groups = statementGroups(batch);
          for (let index = batch.applied ?? 0; index < groups.length; index += 1) {
            // Held for the duration of the write only: a mutation that lands here
            // must not replace a batch whose statement groups are mid-flight.
            inFlight = batch;
            try {
              await db.batch(groups[index]);
            } finally {
              inFlight = null;
            }
            batch.applied = index + 1;
          }
        } catch (error) {
          if (isConstraintViolation(error)) {
            // The database refused a row because its identity or event id already
            // exists, which is what the losing side of a simultaneous provision
            // looks like. This delta can never land, so it is dropped rather than
            // left queued: keeping it would make every later `flush()` in this
            // isolate re-send the same rejected statements and fail the same way,
            // turning one lost race into an isolate-wide outage.
            //
            // The rows this delta introduced are removed from the working set, and
            // the hydrate memo is cleared so the next request rebuilds everything
            // from D1 and converges on the single stored account. Never report
            // success: this request fails with a code of its own.
            pending = null;
            dirty = false;
            dropIntroducedRows(batch.introduced);
            hydration = null;
            const conflict = new TenantDirectoryError("TENANT_DIRECTORY_BINDING_CONFLICT", 409);
            conflict.cause = error;
            throw conflict;
          }
          // Leave the delta queued. A later flush retries it from the group that
          // did not land, and a mutation that arrived meanwhile was held back
          // instead of replacing it, so the retry cannot resend a group D1 already
          // took. The cause is preserved so an operator can tell a transient
          // outage from a rejected write.
          throw new Error("TENANT_DIRECTORY_STORAGE_UNAVAILABLE", { cause: error });
        }
        accepted = batch.accepted;
        // A mutation that arrived while this batch was in flight was held back
        // until `accepted` advanced, so its delta is built from the new baseline
        // and drained by this same loop rather than by the next request.
        if (dirty) {
          dirty = false;
          pending = buildDelta();
        } else if (pending === batch) {
          pending = null;
        }
      }
    } finally {
      draining = false;
    }
  }

  function missingCancelFlagColumn(error) {
    const message = String(error?.message ?? error).toLocaleLowerCase();
    return message.includes("no such column: cancel_at_period_end") || message.includes("unknown column 'cancel_at_period_end'");
  }

  async function loadSubscriptionRows(accountId) {
    const scoped = typeof accountId === "string";
    const currentQuery = scoped ? LOADED_SUBSCRIPTION_SELECT : SUBSCRIPTION_SELECT;
    const legacyQuery = scoped ? LEGACY_LOADED_SUBSCRIPTION_SELECT : LEGACY_SUBSCRIPTION_SELECT;
    try {
      const current = db.prepare(currentQuery);
      const result = await (scoped ? current.bind(accountId).all() : current.all());
      subscriptionCancelAtPeriodEndSupported = true;
      return result;
    } catch (error) {
      if (!missingCancelFlagColumn(error)) throw error;
      // Session reads remain compatible with a schema that predates 0042.
      // The legacy projection defaults the new cancellation detail to false;
      // writes that require persisting a scheduled cancellation still fail
      // closed until the additive migration has been applied.
      subscriptionCancelAtPeriodEndSupported = false;
      const legacy = db.prepare(legacyQuery);
      return scoped ? legacy.bind(accountId).all() : legacy.all();
    }
  }

  async function runHydrate() {
    const period = usagePeriod(now);
    const [accountResult, organizationResult, memberResult, subscriptionResult, usageResult, billingEventResult] = await Promise.all([
      db.prepare(ACCOUNT_SELECT).all(),
      db.prepare(ORGANIZATION_SELECT).all(),
      db.prepare(MEMBER_SELECT).all(),
      loadSubscriptionRows(),
      db.prepare(USAGE_SELECT).all(),
      db.prepare(BILLING_EVENT_SELECT).all(),
    ]);
    const accountRows = rowsOf(accountResult);
    const organizationRows = rowsOf(organizationResult);
    const memberRows = rowsOf(memberResult);
    const subscriptionRows = rowsOf(subscriptionResult);
    const usageRows = rowsOf(usageResult);
    const billingEventRows = rowsOf(billingEventResult);
    if (accountRows.length > MAX_TENANTS
      || organizationRows.length > MAX_TENANTS
      || subscriptionRows.length > MAX_TENANTS
      || memberRows.length > MAX_MEMBER_ROWS
      || usageRows.length > MAX_USAGE_ROWS
      || billingEventRows.length > MAX_BILLING_EVENTS) throw new Error("TENANT_DIRECTORY_STORAGE_CAPACITY_EXCEEDED");

    const { counts, loaded } = mapRowGroups({ accountRows, organizationRows, memberRows, subscriptionRows, usageRows, billingEventRows, period });
    unreadable = counts;

    // A wrong shape for every account is one indistinguishable failure, the same
    // as a malformed envelope on the file adapter. It must fail loudly instead of
    // looking exactly like "NodeHub has no tenants yet".
    if (accountRows.length > 0 && counts.tenants === accountRows.length) throw invalid();

    accepted = publishRowGroups(loaded);
    reportUnreadable(counts);
  }

  /**
   * Turn one set of table rows into working-set structures.
   *
   * Shared by the full hydrate and the single-account read-through, because both
   * have to apply the same row validation, the same cross-row rules (a member
   * belongs to a loaded organization, a billing event to a loaded account) and
   * the same cap. Two mapping paths would be two places for a row to be accepted
   * in one and rejected in the other.
   */
  function mapRowGroups({ accountRows, organizationRows, memberRows, subscriptionRows, usageRows, billingEventRows, period }) {
    const counts = { tenants: 0, organizations: 0, members: 0, subscriptions: 0, usage: 0, billingEvents: 0 };
    // A row that will not map is scoped to its own row group; a bug in this
    // adapter is not, so anything that is not `RowUnreadable` is re-thrown.
    const scoped = (error) => {
      if (error instanceof RowUnreadable) return true;
      throw error;
    };

    // Everything is assembled into fresh structures and published only after the
    // whole read succeeds, so a hydrate that fails leaves no partially loaded
    // working set behind for a retry to build on.
    const accountRecords = new Map();
    for (const row of accountRows) {
      try {
        const record = storedAccount(row);
        accountRecords.set(record.accountId, record);
      } catch (error) { if (scoped(error)) counts.tenants += 1; }
    }

    const organizationsById = new Map();
    const organizationsByAccount = new Map();
    for (const row of organizationRows) {
      try {
        const record = storedOrganization(row);
        if (!accountRecords.has(record.accountId) || organizationsByAccount.has(record.accountId)) { counts.organizations += 1; continue; }
        organizationsById.set(record.id, record);
        organizationsByAccount.set(record.accountId, record);
      } catch (error) { if (scoped(error)) counts.organizations += 1; }
    }

    const membersByOrganization = new Map();
    for (const row of memberRows) {
      try {
        const record = storedMember(row);
        const organization = organizationsById.get(record.organizationId);
        if (!organization || organization.accountId !== record.accountId) { counts.members += 1; continue; }
        const list = membersByOrganization.get(record.organizationId);
        if (list) list.push(record); else membersByOrganization.set(record.organizationId, [record]);
      } catch (error) { if (scoped(error)) counts.members += 1; }
    }

    const subscriptionByAccount = new Map();
    for (const row of subscriptionRows) {
      try {
        const record = storedSubscription(row);
        if (!accountRecords.has(record.accountId) || subscriptionByAccount.has(record.accountId)) { counts.subscriptions += 1; continue; }
        subscriptionByAccount.set(record.accountId, record);
      } catch (error) { if (scoped(error)) counts.subscriptions += 1; }
    }

    const usageByAccount = new Map();
    for (const row of usageRows) {
      // Another feature's counter is not this application's state: it is neither
      // loaded nor validated nor rewritten.
      if (row?.feature !== MONTHLY_MESSAGE_ASSIST) continue;
      try {
        const record = storedUsage(row);
        if (!accountRecords.has(record.accountId)) { counts.usage += 1; continue; }
        const list = usageByAccount.get(record.accountId);
        if (list) list.push(record); else usageByAccount.set(record.accountId, [record]);
      } catch (error) { if (scoped(error)) counts.usage += 1; }
    }

    const latestUsage = (rows) => {
      let latest = null;
      for (const row of rows ?? []) if (!latest || row.period > latest.period) latest = row;
      return latest;
    };

    const loadedBillingEvents = new Map();
    for (const row of billingEventRows) {
      try {
        const record = storedBillingEvent(row);
        if (!accountRecords.has(record.accountId) || loadedBillingEvents.has(record.eventId)) { counts.billingEvents += 1; continue; }
        loadedBillingEvents.set(record.eventId, record);
      } catch (error) { if (scoped(error)) counts.billingEvents += 1; }
    }

    const loadedTenants = new Map();
    const loadedAccounts = new Map();
    const loadedOrganizations = new Map();
    const loadedMembers = new Map();
    const loadedSubscriptions = new Map();
    const loadedUsage = new Map();
    for (const [accountId, account] of accountRecords) {
      try {
        const organization = organizationsByAccount.get(accountId);
        if (!organization) throw new RowUnreadable();
        const members = membersByOrganization.get(organization.id) ?? [];
        const storedSubscriptionRow = subscriptionByAccount.get(accountId) ?? null;
        // A missing billing row is representable state, not corruption: a tenant
        // that never subscribed reads back as the same not-configured default the
        // application provisions it with.
        const subscription = storedSubscriptionRow ? {
          provider: storedSubscriptionRow.provider,
          status: storedSubscriptionRow.status,
          customerId: storedSubscriptionRow.providerCustomerId,
          subscriptionId: storedSubscriptionRow.providerSubscriptionId,
          currentPeriodEnd: storedSubscriptionRow.currentPeriodEnd,
          cancelAtPeriodEnd: storedSubscriptionRow.cancelAtPeriodEnd,
          updatedAt: storedSubscriptionRow.updatedAt,
        } : { provider: null, status: "not_configured", customerId: null, subscriptionId: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, updatedAt: account.updatedAt };
        const storedUsageRow = latestUsage(usageByAccount.get(accountId));
        let record;
        try {
          record = tenantRecord({
            accountId,
            organizationId: organization.id,
            status: account.status,
            plan: account.planId,
            subscription,
            owner: { subjectId: account.subjectId, walletAddress: account.walletAddress },
            members,
            usage: storedUsageRow ? { period: storedUsageRow.period, monthlyMessageAssist: storedUsageRow.usageCount } : { period, monthlyMessageAssist: 0 },
            createdAt: account.createdAt,
            updatedAt: account.updatedAt,
          });
        } catch { throw new RowUnreadable(); }
        loadedTenants.set(accountId, record);
        loadedAccounts.set(accountId, accountRow(record));
        loadedOrganizations.set(organization.id, organization);
        for (const member of members) loadedMembers.set(memberKey(member), member);
        loadedSubscriptions.set(accountId, subscriptionRow(record));
        if (storedUsageRow) loadedUsage.set(usageKey(storedUsageRow), usageRow(record).logical);
      } catch (error) { if (scoped(error)) counts.tenants += 1; }
    }

    return {
      counts,
      loaded: {
        tenants: loadedTenants,
        accounts: loadedAccounts,
        organizations: loadedOrganizations,
        members: loadedMembers,
        subscriptions: loadedSubscriptions,
        usage: loadedUsage,
        billingEvents: loadedBillingEvents,
      },
    };
  }

  /**
   * The accepted baseline for a mapped row set: the rows the isolate may now
   * assume D1 holds.
   *
   * It is what the next `persist()` compares against, so it has to describe
   * exactly those rows: an account row without its organization, or an event
   * whose account did not load, would make the delta either re-insert a row D1
   * already holds or delete one it must keep.
   */
  function acceptedTables(loaded) {
    const acceptedBillingEvents = new Map();
    for (const [eventId, record] of loaded.billingEvents) {
      // An event cannot outlive its account, and an event whose account did not
      // load is not the application's replay memory.
      if (!loaded.tenants.has(record.accountId)) continue;
      acceptedBillingEvents.set(eventId, { eventId, accountId: record.accountId, payloadHash: record.payloadHash, processedAt: record.processedAt });
    }
    return {
      accounts: loaded.accounts,
      organizations: loaded.organizations,
      members: loaded.members,
      subscriptions: loaded.subscriptions,
      usage: loaded.usage,
      billingEvents: acceptedBillingEvents,
    };
  }

  /**
   * Add a mapped row set to the working set without replacing what is already
   * there. A read-through loads one account into an isolate that is already
   * serving others, so this must never behave like the hydrate's full publish.
   */
  function publishLoadedRows(loaded) {
    for (const [accountId, record] of loaded.tenants) {
      tenants.set(accountId, record);
      bindings.set(bindingKey(record.owner.subjectId, record.owner.walletAddress), accountId);
      subjects.set(record.owner.subjectId, accountId);
    }
    for (const [eventId, record] of loaded.billingEvents) {
      if (!loaded.tenants.has(record.accountId)) continue;
      billingEvents.set(eventId, { accountId: record.accountId, eventType: record.eventType, processedAt: record.processedAt, digest: record.payloadHash });
    }
  }

  /** Publish a whole hydrate's row set and return the baseline that matches it. */
  function publishRowGroups(loaded) {
    tenants.clear();
    bindings.clear();
    subjects.clear();
    billingEvents.clear();
    publishLoadedRows(loaded);
    return acceptedTables(loaded);
  }

  /**
   * Record a read-through load as already durable.
   *
   * The rows genuinely exist in D1, so they are not changes this isolate still
   * has to write. Without this, the next `persist()` would build a delta against a
   * baseline that does not know them, and the plain `INSERT` for the account row
   * would come back as a constraint violation — which the drain treats as a lost
   * provisioning race and answers by dropping the tenant the load just produced.
   *
   * A batch already queued needs the same entries: when it lands, its `accepted`
   * maps replace the live baseline, so an entry added only to the latter would be
   * overwritten and the rows would look dirty again.
   */
  function acceptLoadedRows(loaded) {
    const tables = acceptedTables(loaded);
    for (const [table, rows] of Object.entries(tables)) {
      for (const [key, value] of rows) {
        accepted[table].set(key, value);
        pending?.accepted[table]?.set(key, value);
      }
    }
  }

  /**
   * A scoped read failure is not an isolate-wide outage: the unreadable rows are
   * left in the database exactly as they are, and only counts are logged.
   */
  function reportUnreadable(counts) {
    if (counts.tenants > 0 || counts.organizations > 0 || counts.members > 0
      || counts.subscriptions > 0 || counts.usage > 0 || counts.billingEvents > 0) {
      console.error(JSON.stringify({ event: "tenant_storage_rows_unreadable", ...counts }));
    }
  }

  async function hydrate() {
    if (!hydration) {
      const attempt = runHydrate();
      // A rejected memo must not poison the isolate: the next request retries
      // instead of re-throwing a stale transient D1 error forever.
      hydration = attempt.catch((error) => {
        hydration = null;
        throw error;
      });
    }
    return hydration;
  }

  /**
   * Read one account's whole row set back by primary key.
   *
   * This is the same gap the session adapter closes, one level down: a session is
   * written by whichever isolate answers the sign-in and carries the account it
   * was provisioned into, while this isolate — hydrated before that account
   * existed — resolves the session's tenant synchronously through `resolveTenant`,
   * which fails closed with `TENANT_NOT_FOUND` for a tenant it has never seen.
   * Loading the account here is what makes a session written elsewhere usable
   * instead of merely readable.
   *
   * Returns the tenant record, or `null` when D1 holds no such account or its row
   * group cannot be read. A tenant already in the working set is returned
   * untouched: it is newer than the stored rows by definition, and overwriting it
   * would discard state this isolate is already mutating.
   */
  async function loadTenant(targetAccountId) {
    if (typeof targetAccountId !== "string" || !ACCOUNT_ID.test(targetAccountId)) return null;
    const current = tenants.get(targetAccountId);
    if (current) return current;
    const [accountResult, organizationResult, memberResult, subscriptionResult, usageResult, billingEventResult] = await Promise.all([
      db.prepare(LOADED_ACCOUNT_SELECT).bind(targetAccountId).all(),
      db.prepare(LOADED_ORGANIZATION_SELECT).bind(targetAccountId).all(),
      db.prepare(LOADED_MEMBER_SELECT).bind(targetAccountId).all(),
      loadSubscriptionRows(targetAccountId),
      db.prepare(LOADED_USAGE_SELECT).bind(targetAccountId).all(),
      db.prepare(LOADED_BILLING_EVENT_SELECT).bind(targetAccountId).all(),
    ]);
    const accountRows = rowsOf(accountResult);
    const organizationRows = rowsOf(organizationResult);
    const memberRows = rowsOf(memberResult);
    const subscriptionRows = rowsOf(subscriptionResult);
    const usageRows = rowsOf(usageResult);
    const billingEventRows = rowsOf(billingEventResult);
    // Each select reads one row past its own bound, so a row set that outgrows
    // what the application can represent fails exactly the way the full hydrate
    // fails instead of being silently truncated into a smaller account.
    if (accountRows.length > 1
      || organizationRows.length > 1
      || subscriptionRows.length > 1
      || memberRows.length > MAX_MEMBERS_PER_TENANT
      || usageRows.length > MAX_USAGE_PERIODS_PER_TENANT
      || billingEventRows.length > MAX_BILLING_EVENTS) throw new Error("TENANT_DIRECTORY_STORAGE_CAPACITY_EXCEEDED");
    if (accountRows.length === 0) return null;

    const { counts, loaded } = mapRowGroups({
      accountRows,
      organizationRows,
      memberRows,
      subscriptionRows,
      usageRows,
      billingEventRows,
      period: usagePeriod(now),
    });
    // Counted, never thrown, and never published: a row group this read could not
    // map is this account's problem rather than an isolate-wide outage, so the
    // caller fails closed on the `null` instead of every request failing.
    unreadable = {
      tenants: unreadable.tenants + counts.tenants,
      organizations: unreadable.organizations + counts.organizations,
      members: unreadable.members + counts.members,
      subscriptions: unreadable.subscriptions + counts.subscriptions,
      usage: unreadable.usage + counts.usage,
      billingEvents: unreadable.billingEvents + counts.billingEvents,
    };
    reportUnreadable(counts);
    if (!loaded.tenants.has(targetAccountId)) return null;

    // Re-read after the suspension: a concurrent request in this isolate may have
    // provisioned or loaded the same account while these reads were in flight, and
    // that record is the one the isolate is already working with.
    const settled = tenants.get(targetAccountId);
    if (settled) return settled;
    publishLoadedRows(loaded);
    acceptLoadedRows(loaded);
    return tenants.get(targetAccountId) ?? null;
  }

  /**
   * Re-read the billing-owned columns while the durable webhook account lock is
   * held. A warm isolate may have hydrated before another isolate committed a
   * subscription change; applying an event against that old snapshot could
   * restore stale entitlements.
   */
  async function refreshBillingState(targetAccountId) {
    if (typeof targetAccountId !== "string" || !ACCOUNT_ID.test(targetAccountId)) throw new TenantDirectoryError("BILLING_TENANT_ID_INVALID", 400);
    const tenant = tenants.get(targetAccountId);
    if (!tenant) throw new TenantDirectoryError("BILLING_TENANT_NOT_FOUND", 404);
    if (pending || inFlight || dirty) throw new Error("BILLING_STATE_REFRESH_WITH_PENDING_WRITES");
    const [accountResult, subscriptionResult] = await Promise.all([
      db.prepare(LOADED_ACCOUNT_SELECT).bind(targetAccountId).all(),
      loadSubscriptionRows(targetAccountId),
    ]);
    const accountRows = rowsOf(accountResult);
    const subscriptionRows = rowsOf(subscriptionResult);
    if (accountRows.length !== 1 || subscriptionRows.length > 1) throw new Error("BILLING_STATE_REFRESH_INVALID");
    const account = storedAccount(accountRows[0]);
    const stored = subscriptionRows.length ? storedSubscription(subscriptionRows[0]) : null;
    if (account.subjectId !== tenant.owner.subjectId || account.walletAddress !== tenant.owner.walletAddress) throw new Error("BILLING_STATE_REFRESH_IDENTITY_MISMATCH");
    tenant.status = account.status;
    tenant.plan = account.planId;
    tenant.updatedAt = account.updatedAt;
    tenant.subscription = stored ? {
      provider: stored.provider,
      status: stored.status,
      customerId: stored.providerCustomerId,
      subscriptionId: stored.providerSubscriptionId,
      currentPeriodEnd: stored.currentPeriodEnd,
      cancelAtPeriodEnd: stored.cancelAtPeriodEnd,
      updatedAt: stored.updatedAt,
    } : { provider: null, status: "not_configured", customerId: null, subscriptionId: null, currentPeriodEnd: null, cancelAtPeriodEnd: false, updatedAt: account.updatedAt };
    accepted.accounts.set(targetAccountId, accountRow(tenant));
    accepted.subscriptions.set(targetAccountId, subscriptionRow(tenant));
    return structuredClone(tenant);
  }

  async function findBillingEventDurable(eventId) {
    if (typeof eventId !== "string" || !BILLING_EVENT_ID.test(eventId)) throw new TenantDirectoryError("BILLING_EVENT_ID_INVALID", 400);
    const result = await db.prepare(BILLING_EVENT_FIND).bind(eventId).all();
    const rows = rowsOf(result);
    if (rows.length > 1) throw new Error("BILLING_EVENT_LOOKUP_INVALID");
    if (!rows.length) return null;
    const stored = storedBillingEvent(rows[0]);
    return Object.freeze({ eventId: stored.eventId, accountId: stored.accountId, digest: stored.payloadHash });
  }

  return Object.freeze({
    tenants,
    bindings,
    subjects,
    billingEvents,
    persist,
    hydrate,
    flush,
    loadTenant,
    refreshBillingState,
    provisionForIdentity: identity => transaction(() => provisionForIdentity(identity)),
    // A session that already carries a tenant is a pure read; only the
    // provisioning path mutates, so only that path pays for a snapshot.
    ensureSession: session => (session?.tenantId ? ensureSession(session) : transaction(() => ensureSession(session))),
    resolveSession: session => clone(resolveTenant(session)),
    publicSession,
    authorize,
    runMetered,
    consume: (...args) => transaction(() => consume(...args)),
    applySubscriptionEvent: event => transaction(() => applySubscriptionEvent(event)),
    findBillingEvent: eventId => {
      if (typeof eventId !== "string" || !BILLING_EVENT_ID.test(eventId)) throw new TenantDirectoryError("BILLING_EVENT_ID_INVALID", 400);
      const record = billingEvents.get(eventId);
      return record ? Object.freeze({ eventId, accountId: record.accountId, digest: record.digest ?? null }) : null;
    },
    findBillingEventDurable,
    getTenant,
    size: () => tenants.size,
    unreadable: () => ({ ...unreadable }),
  });
}

export { MAX_BILLING_EVENTS, MAX_MEMBERS_PER_TENANT, MAX_TENANTS };
