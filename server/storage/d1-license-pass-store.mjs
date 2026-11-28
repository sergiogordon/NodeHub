/**
 * D1-backed License Pass Widget store.
 *
 * Five tables, one per durable fact the widget remembers: the tenant's widget
 * config and token hash, the configured pool, the reservations a claim creates,
 * the local allocation lifecycle, and the provider-generation job each
 * reservation needs. The first four originate in `migrations/0006_` and
 * `0007_license_pass_operations.sql` adds the allocation/terms sidecar.
 *
 * Await-based, and deliberately not a `hydrate()`/`flush()` adapter
 * ----------------------------------------------------------------
 * Every other durable NodeHub adapter keeps an isolate-local working set and
 * exposes `hydrate()`/`flush()`, because the application layer that calls it is
 * synchronous and the request boundary (`server/bff.mjs`) owns the moment a
 * queued write lands. This store deviates: it keeps no working set, and every
 * method awaits its own statement(s) and returns the value it read, so the
 * calling module - the license-pass routes, which are themselves awaiting every
 * call - cannot return a response before its write landed. There is nothing to
 * hydrate and nothing to flush, so the store is NOT added to
 * `createStorageRegistry`; the routes construct it directly with the `DB`
 * binding.
 *
 * The atomic claim is the reason the deviation is worth it. `claimReservation()`
 * batches the single conditional pool `UPDATE` - the row is chosen inside the
 * same statement that changes it - with the reservation and queued-job inserts.
 * Two simultaneous claims therefore cannot reserve one pool entry, and a
 * process cannot die between the pool write and its durable record. An in-memory
 * working set would have to reintroduce that ordering by hand.
 *
 * Encryption
 * ----------
 * These tables store no plaintext credential except the one protected column.
 * The widget token is stored only as its SHA-256 hex digest (`token_hash`) and
 * the visitor's idempotency key only as its SHA-256 hex digest (`claim_hash`),
 * so a database read cannot be replayed as a claim; there is no provider access
 * token and no device identifier in any row.
 *
 * `lease_code` is a credential, though - it is what a device presents to claim
 * the delegated lease - so it is never stored in the clear. A non-NULL lease
 * code is written as a `sealString` envelope (AES-256-GCM, WebCrypto only, never
 * `node:crypto`, so the same code path runs under workerd and Node) and read back
 * through `openString`. The key is derived once per store from the validated
 * Worker Secret with `deriveStorageKey(rawKey, "license-pass")`, memoized on the
 * instance, so one Secret feeds this purpose and no per-row derivation happens.
 *
 * The additional data is the record identity -
 * `license-pass:lease-code:<tenantId>:<reservationId>`, built by one named
 * helper used by both the seal and the open so the two cannot drift. A
 * ciphertext moved to another reservation, another tenant, or another column
 * therefore fails to decrypt rather than silently becoming that row's value.
 *
 * A `reserved` reservation still stores SQL NULL: there is nothing to encrypt
 * until a verified readback produces a code, and no empty-string envelope is
 * ever written. The store fails closed when it has no key - the factory refuses
 * a malformed one with `LICENSE_PASS_STORAGE_INVALID`, a write that would
 * persist a non-NULL code without a key is refused with the same code rather
 * than falling back to plaintext, and a read that finds an envelope it cannot
 * open raises rather than handing the envelope back as if it were a code.
 *
 * Validation
 * ----------
 * Every string that reaches a bind is checked against the same shape the
 * migration enforces - lengths, the hex-only digest form, the lease-state and
 * state domains, and the fixed-width `toISOString()` stamp - so a malformed
 * caller is reported as `LICENSE_PASS_STORAGE_INVALID` here rather than as a
 * `CHECK` constraint failure from the database after the request was served.
 * The statement constants live at module scope and are prepared per call, so the
 * adapter owns no state of its own.
 */
import { deriveStorageKey, deriveHmacKey, isStorageKeyring, openString, parseStorageKey, sealString } from "./cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";
import { normalizePassPolicy, normalizeWalletInventoryPolicy, validatedPassTerms, normalizedWalletAddress } from "../license-pass-policy.mjs";
import { LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT } from "../license-pass-inventory.mjs";
import { ProviderError } from "../provider-http.mjs";
import { LICENSE_PASS_REVOKE_REASONS, LICENSE_PASS_REVOKED_REASONS } from "../license-pass-revoke.mjs";

const INVALID = "LICENSE_PASS_STORAGE_INVALID";

/** The prior-state read keeps each `IN (...)` list to at most 100 placeholders. */
const MAX_IN_CLAUSE = 100;
/** Keep one tenant's 1,000-license inventory to one indexed lock statement. */
const MAX_LOCKED_LICENSE_IDS_PER_QUERY = 5_000;
/** Leave headroom below D1's documented 2 MB maximum bound-string size. */
const MAX_LOCKED_CANDIDATE_JSON_BYTES = 1_950_000;
/** Keep each D1 batch bounded; every batch member still counts per invocation. */
const MAX_LOCKED_LOOKUP_STATEMENTS = 20;
/** How many expired reservations one sweep settles. */
const SWEEP_LIMIT = 500;
/** The owner's list reads are bounded the way the other adapters bound theirs. */
const MAX_PAGE = 10000;
const DEFAULT_PAGE = 100;

// `acct_...` from the authenticated session, widened only to what the other
// NodeHub tables accept.
const TENANT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const ID = (minimum, maximum) => new RegExp(`^[A-Za-z0-9_.:-]{${minimum},${maximum}}$`);
const ENTRY_ID = ID(8, 64);
const RESERVATION_ID = ID(8, 64);
const JOB_ID = ID(8, 64);
const WIDGET_ID = ID(8, 64);
const LICENSE_ID = /^[^\u0000-\u001F\u007F]{1,128}$/;
const ALIAS = /^[^\u0000-\u001F\u007F]{0,128}$/;
const NAME = /^[^\u0000-\u001F\u007F]{1,80}$/;
const TERMS = /^[^\u0000-\u001F\u007F]{0,2000}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const LEASE_CODE = /^[^\u0000-\u001F\u007F]{1,256}$/;
const REASON = /^[A-Z0-9_]{1,80}$/;
const SUBJECT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const GROUP_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FIXED_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const CONFIG_STATES = new Set(["open", "closed"]);
const POOL_STATES = new Set(["available", "reserved", "assigned", "disabled", "unavailable_already_leased", "quarantined_uncertain_create", "cooldown", "reissuing"]);
const RESERVATION_STATES = new Set(["reserved", "assigned", "expired", "released"]);
const ALLOCATION_STATES = new Set(["reserved", "issued", "failed_safe", "ambiguous", "released"]);
const LEASE_STATES = new Set(["not_leased", "leased", "leased_no_device", "leased_device", "awaiting_claim", "unknown"]);
const JOB_KINDS = new Set(["provider_generation"]);
const JOB_STATUSES = new Set(["queued", "refused", "completed"]);
const ALLOCATION_TRANSITIONS = Object.freeze({
  reserved: new Set(["reserved", "issued", "failed_safe", "ambiguous", "released"]),
  issued: new Set(["issued"]),
  failed_safe: new Set(["failed_safe"]),
  ambiguous: new Set(["ambiguous", "issued", "released"]),
  released: new Set(["released"]),
});

/**
 * The config row, in the order every statement below lists it. `token_hash` and
 * `token_issued_at` are the pair the migration keeps in step, so a config is
 * written with both or with neither.
 */
const CONFIG_COLUMNS = "tenant_id, widget_id, name, terms, state, token_hash, token_issued_at, share_percentage, duration_months, min_uptime_percentage, marketplace_on, created_at, updated_at";
const POOL_COLUMNS_BASE = "widget_id, tenant_id, entry_id, license_id, alias, lease_state, state, reservation_id, reserved_until, added_at, updated_at";
const POOL_COLUMNS = `${POOL_COLUMNS_BASE}, owner_subject_id, owner_wallet_address, selected_group_id`;
const RESERVATION_COLUMNS_BASE = "terms_json, tenant_id, reservation_id, widget_id, entry_id, license_id, alias, claim_hash, state, lease_code, created_at, expires_at, updated_at";
const RESERVATION_COLUMNS = `${RESERVATION_COLUMNS_BASE}, owner_subject_id, owner_wallet_address, selected_group_id, scalable_mode, config_revision, inventory_revision`;
const RESERVATION_INSERT_COLUMNS_BASE = "tenant_id, reservation_id, widget_id, entry_id, license_id, alias, claim_hash, state, lease_code, created_at, expires_at, updated_at";
const RESERVATION_INSERT_COLUMNS = `${RESERVATION_INSERT_COLUMNS_BASE}, owner_subject_id, owner_wallet_address, selected_group_id, scalable_mode, config_revision, inventory_revision`;
const JOB_COLUMNS_BASE = "tenant_id, job_id, reservation_id, kind, status, reason, created_at, updated_at";
const JOB_COLUMNS = `${JOB_COLUMNS_BASE}, owner_subject_id, owner_wallet_address`;
const ALLOCATION_COLUMNS_BASE = "tenant_id, reservation_id, state, reason, lease_start_at, lease_end_at, share_percentage, min_uptime_percentage, created_at, updated_at, reconciled_at";
const ALLOCATION_COLUMNS = `${ALLOCATION_COLUMNS_BASE}, owner_subject_id, owner_wallet_address`;

const CONFIG_SELECT_ONE = `SELECT ${CONFIG_COLUMNS} FROM license_pass_configs WHERE tenant_id = ? LIMIT 1`;
// The widget id is separately unique, which is what the anonymous read is by.
const CONFIG_SELECT_BY_WIDGET = `SELECT ${CONFIG_COLUMNS} FROM license_pass_configs WHERE widget_id = ? LIMIT 1`;
const CONFIG_SELECT_BY_TOKEN = `SELECT ${CONFIG_COLUMNS} FROM license_pass_configs WHERE token_hash = ? LIMIT 1`;
// Every column above is rewritten, so a rotation that clears the token writes
// NULLs rather than leaving the previous hash behind. `tenant_id` is the primary
// key, so one row per tenant is a database fact rather than a convention.
const CONFIG_UPSERT = `INSERT INTO license_pass_configs (${CONFIG_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (tenant_id) DO UPDATE SET
  widget_id = excluded.widget_id,
  name = excluded.name,
  terms = excluded.terms,
  state = excluded.state,
  token_hash = excluded.token_hash,
  token_issued_at = excluded.token_issued_at,
  share_percentage = excluded.share_percentage,
  duration_months = excluded.duration_months,
  min_uptime_percentage = excluded.min_uptime_percentage,
  marketplace_on = excluded.marketplace_on,
  created_at = excluded.created_at,
  updated_at = excluded.updated_at`;

// Oldest first, with `entry_id` as the tiebreak, because that is the order the
// claim statement hands licenses out in.
const POOL_SELECT = `SELECT ${POOL_COLUMNS} FROM license_pass_pool WHERE tenant_id = ? ORDER BY added_at, entry_id LIMIT ?`;
// The prior-state read the add path needs. The stable entry id is selected too,
// because a retry may carry a newly minted id that must not replace the durable
// membership identity.
const POOL_PRIOR_STATES = "SELECT license_id, entry_id, state FROM license_pass_pool WHERE tenant_id = ? AND license_id IN (__LIST__)";
const POOL_COUNT = "SELECT state, COUNT(*) AS count FROM license_pass_pool WHERE tenant_id = ? GROUP BY state";
// Drive both branches from the supplied candidates. CROSS JOIN preserves that
// loop order, and the two license indexes make each candidate an indexed probe
// rather than a tenant-wide scan. The reservation license index is additive in
// migration 0026; allocation state is checked by a correlated primary-key read.
const LOCKED_LICENSE_IDS = `WITH candidates(license_id) AS (
  SELECT value FROM json_each(?)
)
SELECT p.license_id
FROM candidates c
  CROSS JOIN license_pass_pool p INDEXED BY license_pass_pool_license
WHERE p.tenant_id = ? AND p.license_id = c.license_id
  AND p.state IN ('reserved', 'assigned', 'unavailable_already_leased', 'quarantined_uncertain_create', 'cooldown', 'reissuing')
UNION
SELECT r.license_id
FROM candidates c
  CROSS JOIN license_pass_reservations r INDEXED BY license_pass_reservations_license
WHERE r.tenant_id = ? AND r.license_id = c.license_id
  AND EXISTS (
    SELECT 1 FROM license_pass_allocations a
    WHERE a.tenant_id = r.tenant_id AND a.reservation_id = r.reservation_id
      AND a.state IN ('reserved', 'issued', 'ambiguous')
  )
`;

/**
 * The add. The conflict target is the `(tenant_id, license_id)` unique index -
 * "this tenant's pool holds this license once" - so a repeated add refreshes the
 * existing row instead of spending a second claimable copy, and `added_at` is
 * left as the row was first added so the hand-out order stays stable.
 *
 * `WHERE license_pass_pool.state IN ('available', 'disabled')` can only mutate a
 * row that is claimable or out of rotation, which are the two states the input
 * carries. A row that is mid-claim or already assigned is matched by the
 * conflict and then left exactly as it was: it is never resurrected by a
 * repeated add, and its `entry_id` survives, because `excluded.entry_id` is only
 * reached on the refresh and revive paths.
 */
const POOL_UPSERT = `INSERT INTO license_pass_pool (${POOL_COLUMNS.replace("widget_id, ", "")}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (tenant_id, license_id) DO UPDATE SET
  alias = excluded.alias,
  lease_state = excluded.lease_state,
  state = excluded.state,
  reservation_id = NULL,
  reserved_until = NULL,
  updated_at = excluded.updated_at
WHERE license_pass_pool.state IN ('available', 'disabled')`;
const POOL_UPSERT_BASE = `INSERT INTO license_pass_pool (${POOL_COLUMNS_BASE.replace("widget_id, ", "")}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (tenant_id, license_id) DO UPDATE SET
  alias = excluded.alias,
  lease_state = excluded.lease_state,
  state = excluded.state,
  reservation_id = NULL,
  reserved_until = NULL,
  updated_at = excluded.updated_at
WHERE license_pass_pool.state IN ('available', 'disabled')`;
// Only an available entry may leave the pool, and the reservation pair is
// cleared in the same statement so a disabled row cannot keep a stale claim.
const POOL_DISABLE = `UPDATE license_pass_pool
SET state = 'disabled', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND state = 'available'`;

/**
 * THE ATOMIC CLAIM. One statement, no read-then-write: the row is selected and
 * changed by the same `UPDATE`, so a concurrent claim in another isolate either
 * loses the row - the inner `LIMIT 1` then matches nothing and `meta.changes` is
 * 0 - or claims a different one. The subquery carries exactly the eligibility
 * predicate (`state = 'available'` and `lease_state = 'not_leased'`), so a
 * license that was already leased or already bound to a device when it was added
 * is never handed out, and `ORDER BY added_at, entry_id LIMIT 1` keeps the
 * oldest-first order the `license_pass_pool_allocatable` index is shaped for.
 */

const DEFINITION_CLAIM = `UPDATE license_pass_pool SET state = 'reserved', reservation_id = ?, reserved_until = ?, updated_at = ?
WHERE tenant_id = ? AND widget_id = ? AND state = 'available' AND lease_state = 'not_leased'
AND EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.widget_id = ? AND d.tenant_id = ? AND d.state = 'open' AND (d.pass_expires_at IS NULL OR d.pass_expires_at > ?) AND d.revision = ? AND d.token_hash = ? AND d.hard_limit > (SELECT COUNT(*) FROM license_pass_reservations r WHERE r.widget_id = d.widget_id AND r.tenant_id = d.tenant_id))
AND entry_id = (SELECT entry_id FROM license_pass_pool WHERE tenant_id = ? AND widget_id = ? AND state = 'available' AND lease_state = 'not_leased' ORDER BY added_at,entry_id LIMIT 1)`;

// Scalable claims use the current, complete, wallet-scoped inventory snapshot.
// The 1,000 ceiling applies to the selected current inventory, never to the
// lifetime count of reservations. The ready marker is checked in the same
// UPDATE that reserves one row, so a concurrent/partial refresh cannot leak a
// half-built pool to visitors. Callers that omit a published generation keep
// the 30-second snapshot window. Tests and the in-memory profile pass the
// latest published inventory ids. Public D1 issuance does not: paging every
// unleased id out of D1 and binding it back through json_each was several
// seconds on a 5,005-license account. The table claim proves the same
// predicate with a join to the published early-match rows in this database.
const WALLET_DEFINITION_CLAIM = `UPDATE license_pass_pool
 SET state='reserved',reservation_id=?,reserved_until=?,updated_at=?
 WHERE tenant_id=? AND widget_id=? AND state='available' AND lease_state='not_leased'
   AND owner_subject_id=? AND owner_wallet_address=?
   AND entry_id=(
     SELECT p.entry_id FROM license_pass_pool p
     JOIN license_pass_wallet_pool_facts f ON f.tenant_id=p.tenant_id AND f.widget_id=p.widget_id AND f.license_id=p.license_id
     JOIN license_pass_inventory_snapshots s ON s.tenant_id=f.tenant_id AND s.widget_id=f.widget_id AND s.snapshot_id=f.snapshot_id
     JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
     WHERE p.tenant_id=? AND p.widget_id=? AND p.state='available' AND p.lease_state='not_leased'
       AND p.owner_subject_id=? AND p.owner_wallet_address=?
       AND f.owner_subject_id=p.owner_subject_id AND f.owner_wallet_address=p.owner_wallet_address
       AND f.config_revision=d.inventory_revision AND f.snapshot_id=s.snapshot_id
       AND s.owner_subject_id=d.owner_subject_id AND s.owner_wallet_address=d.owner_wallet_address
       AND s.state='ready' AND s.config_revision=d.inventory_revision AND s.refreshed_at>=? AND s.refreshed_at<=?
       AND d.state='open' AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.hard_limit=0
       AND d.owner_subject_id=? AND d.owner_wallet_address=? AND d.revision=? AND d.inventory_revision=? AND d.token_hash=?
       AND (d.pass_expires_at IS NULL OR d.pass_expires_at>?)
     __WALLET_CLAIM_CANDIDATE_TAIL__
   )`;
const WALLET_PUBLISHED_CLAIM = `UPDATE license_pass_pool
 SET state='reserved',reservation_id=?,reserved_until=?,updated_at=?
 WHERE tenant_id=? AND widget_id=? AND state='available' AND lease_state='not_leased'
   AND owner_subject_id=? AND owner_wallet_address=?
   AND entry_id=(
     SELECT p.entry_id FROM license_pass_pool p
     JOIN license_pass_wallet_pool_facts f ON f.tenant_id=p.tenant_id AND f.widget_id=p.widget_id AND f.license_id=p.license_id
     JOIN license_pass_inventory_snapshots s ON s.tenant_id=f.tenant_id AND s.widget_id=f.widget_id AND s.snapshot_id=f.snapshot_id
     JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
     WHERE p.tenant_id=? AND p.widget_id=? AND p.state='available' AND p.lease_state='not_leased'
       AND p.owner_subject_id=? AND p.owner_wallet_address=?
       AND f.owner_subject_id=p.owner_subject_id AND f.owner_wallet_address=p.owner_wallet_address
       AND f.config_revision=d.inventory_revision AND f.snapshot_id=s.snapshot_id
       AND s.owner_subject_id=d.owner_subject_id AND s.owner_wallet_address=d.owner_wallet_address
       AND s.state='ready' AND s.config_revision=d.inventory_revision
       AND p.license_id IN (SELECT value FROM json_each(?))
       AND d.state='open' AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.hard_limit=0
       AND d.owner_subject_id=? AND d.owner_wallet_address=? AND d.revision=? AND d.inventory_revision=? AND d.token_hash=?
       AND (d.pass_expires_at IS NULL OR d.pass_expires_at>?)
     __WALLET_CLAIM_CANDIDATE_TAIL__
   )`;
const WALLET_PUBLISHED_TABLE_CLAIM = `UPDATE license_pass_pool
 SET state='reserved',reservation_id=?,reserved_until=?,updated_at=?
 WHERE tenant_id=? AND widget_id=? AND state='available' AND lease_state='not_leased'
   AND owner_subject_id=? AND owner_wallet_address=?
   AND entry_id=(
     SELECT p.entry_id FROM license_pass_pool p
     JOIN license_pass_wallet_pool_facts f ON f.tenant_id=p.tenant_id AND f.widget_id=p.widget_id AND f.license_id=p.license_id
     JOIN license_pass_inventory_snapshots s ON s.tenant_id=f.tenant_id AND s.widget_id=f.widget_id AND s.snapshot_id=f.snapshot_id
     JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
     WHERE p.tenant_id=? AND p.widget_id=? AND p.state='available' AND p.lease_state='not_leased'
       AND p.owner_subject_id=? AND p.owner_wallet_address=?
       AND f.owner_subject_id=p.owner_subject_id AND f.owner_wallet_address=p.owner_wallet_address
       AND f.config_revision=d.inventory_revision AND f.snapshot_id=s.snapshot_id
       AND s.owner_subject_id=d.owner_subject_id AND s.owner_wallet_address=d.owner_wallet_address
       AND s.state='ready' AND s.config_revision=d.inventory_revision
       AND EXISTS (
         SELECT 1 FROM early_match_license_rows e
         INNER JOIN early_match_snapshots snap
           ON snap.tenant_id=e.tenant_id AND snap.published_generation=e.generation
         WHERE e.tenant_id=p.tenant_id AND e.license_id=p.license_id
           AND e.is_leased=0 AND (e.lease_user_id IS NULL OR e.lease_user_id='')
       )
       AND d.state='open' AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.hard_limit=0
       AND d.owner_subject_id=? AND d.owner_wallet_address=? AND d.revision=? AND d.inventory_revision=? AND d.token_hash=?
       AND (d.pass_expires_at IS NULL OR d.pass_expires_at>?)
     __WALLET_CLAIM_CANDIDATE_TAIL__
   )`;

const WALLET_CLAIM_CANDIDATE_TAIL_LEGACY = `ORDER BY p.added_at,p.entry_id LIMIT 1`;
const WALLET_CLAIM_CANDIDATE_TAIL_PRIORITY = `AND NOT EXISTS (
         SELECT 1 FROM license_pass_ready_create_cooldown cd
         WHERE cd.tenant_id = p.tenant_id AND cd.license_id = p.license_id AND cd.cooldown_until > ?
       )
     ORDER BY (CASE WHEN f.observed_lease_end_at IS NULL THEN 0 WHEN f.observed_lease_end_at <= ? THEN 1 ELSE 2 END), p.added_at, p.entry_id LIMIT 1`;

function renderWalletClaimSql(template, ready, priority, operations = false) {
  const tail = priority ? WALLET_CLAIM_CANDIDATE_TAIL_PRIORITY : WALLET_CLAIM_CANDIDATE_TAIL_LEGACY;
  return guardReadyLeases(template.replace("__WALLET_CLAIM_CANDIDATE_TAIL__", tail), ready, operations);
}

const POOL_CLAIM = `UPDATE license_pass_pool
SET state = 'reserved', reservation_id = ?, reserved_until = ?, updated_at = ?
WHERE tenant_id = ? AND state = 'available' AND lease_state = 'not_leased'
  AND NOT EXISTS (SELECT 1 FROM license_pass_pool held WHERE held.reservation_id = ?)
  AND entry_id = (SELECT entry_id FROM license_pass_pool
    WHERE tenant_id = ? AND state = 'available' AND lease_state = 'not_leased'
      AND NOT EXISTS (SELECT 1 FROM license_pass_pool held WHERE held.reservation_id = ?)
    ORDER BY added_at, entry_id LIMIT 1)`;
// The read-back after a won claim. It keys on the reservation id, which was
// minted for this one claim and is not held by any other row, so exactly the
// claimed row can match: nothing else can hold that id.
const POOL_CLAIM_READBACK = `SELECT entry_id, license_id, alias, lease_state FROM license_pass_pool WHERE tenant_id = ? AND reservation_id = ? LIMIT 1`;
const POOL_RESERVATION_READBACK = "SELECT tenant_id, entry_id, license_id, alias, lease_state, reserved_until, state FROM license_pass_pool WHERE tenant_id = ? AND reservation_id = ? LIMIT 1";
// Both transitions out of `reserved` carry the reservation id as well as the
// entry id, so a stale caller cannot free or assign a row a different
// reservation now holds.
const POOL_RELEASE = `UPDATE license_pass_pool
SET state = 'available', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved'`;
const POOL_ASSIGN = `UPDATE license_pass_pool
SET state = 'assigned', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved'`;
// The reservation transition is guarded by the matching pool row. In a D1
// batch a zero-change statement is not an error, so this predicate keeps a
// stale caller from assigning the reservation while the pool has already been
// expired or retired.
const RESERVATION_ASSIGN = `UPDATE license_pass_reservations
SET state = 'assigned', lease_code = ?, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_pool
  WHERE license_pass_pool.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_pool.entry_id = license_pass_reservations.entry_id
    AND license_pass_pool.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_pool.state = 'reserved'
) AND EXISTS (
  SELECT 1 FROM license_pass_allocations
  WHERE license_pass_allocations.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_allocations.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_allocations.state = 'reserved'
)`;
// The second half of assignment is likewise conditional on the first half's
// state. The two statements run in one transaction, so either both rows settle
// or both remain reserved; an already-assigned reservation can also heal a
// pool row left held by a response-loss recovery.
const POOL_ASSIGN_AFTER_RESERVATION = `UPDATE license_pass_pool
SET state = 'assigned', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.entry_id = license_pass_pool.entry_id
    AND license_pass_reservations.reservation_id = license_pass_pool.reservation_id
    AND license_pass_reservations.state = 'assigned'
)`;
// An ambiguous provider readback retires the pool row and releases the local
// reservation before the owner can reconcile it. Reconciliation is a separate
// compare-and-set: the encrypted code is sealed only when the released pass,
// disabled pool row, and ambiguous allocation still describe the same attempt.
const RESERVATION_RECONCILE = `UPDATE license_pass_reservations
SET state = 'assigned', lease_code = ?, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'released' AND lease_code IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_pool
  WHERE license_pass_pool.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_pool.entry_id = license_pass_reservations.entry_id
    AND license_pass_pool.state = 'disabled'
    AND license_pass_pool.reservation_id IS NULL
) AND EXISTS (
  SELECT 1 FROM license_pass_allocations
  WHERE license_pass_allocations.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_allocations.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_allocations.state = 'ambiguous'
)`;
const POOL_ASSIGN_AFTER_RECONCILIATION = `UPDATE license_pass_pool
SET state = 'assigned', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND state = 'disabled' AND reservation_id IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.entry_id = license_pass_pool.entry_id
    AND license_pass_reservations.reservation_id = ?
    AND license_pass_reservations.state = 'assigned'
)`;
const ALLOCATION_RECONCILE = `UPDATE license_pass_allocations
SET state = 'issued', reason = 'RECONCILED_READBACK_CONFIRMED', lease_start_at = ?, lease_end_at = ?, share_percentage = ?, min_uptime_percentage = ?, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'ambiguous' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p
    ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'assigned'
    AND p.state = 'assigned'
    AND p.reservation_id IS NULL
)`;
// A completed lease read returned no lease. Free the idempotency digest and
// put the license back only while the row is still the in-flight claim or the
// already-retired ambiguous attempt. An issued row matches neither predicate.
const RESERVATION_ABSENT_INFLIGHT = `UPDATE license_pass_reservations
SET claim_hash = ?, state = 'released', updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'reserved' AND lease_code IS NULL
AND EXISTS (
  SELECT 1 FROM license_pass_pool
  WHERE license_pass_pool.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_pool.entry_id = license_pass_reservations.entry_id
    AND license_pass_pool.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_pool.state = 'reserved'
) AND EXISTS (
  SELECT 1 FROM license_pass_allocations
  WHERE license_pass_allocations.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_allocations.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_allocations.state = 'reserved'
)`;
const POOL_RELEASE_AFTER_ABSENCE = `UPDATE license_pass_pool
SET state = 'available', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.reservation_id = ?
    AND license_pass_reservations.state = 'released'
    AND license_pass_reservations.claim_hash = ?
    AND license_pass_reservations.updated_at = ?
)`;
const ALLOCATION_RELEASE_INFLIGHT_ABSENCE = `UPDATE license_pass_allocations
SET state = 'released', reason = ?, lease_start_at = NULL, lease_end_at = NULL, share_percentage = NULL, min_uptime_percentage = NULL, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'released' AND r.claim_hash = ?
    AND p.state = 'available' AND p.reservation_id IS NULL
)`;
const RESERVATION_ABSENT_RETIRED = `UPDATE license_pass_reservations
SET claim_hash = ?, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'released' AND lease_code IS NULL
AND EXISTS (
  SELECT 1 FROM license_pass_pool
  WHERE license_pass_pool.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_pool.entry_id = license_pass_reservations.entry_id
    AND license_pass_pool.state = 'disabled'
    AND license_pass_pool.reservation_id IS NULL
) AND EXISTS (
  SELECT 1 FROM license_pass_allocations
  WHERE license_pass_allocations.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_allocations.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_allocations.state = 'ambiguous'
)`;
const POOL_ENABLE_AFTER_ABSENCE = `UPDATE license_pass_pool
SET state = 'available', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND state = 'disabled' AND reservation_id IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.entry_id = license_pass_pool.entry_id
    AND license_pass_reservations.reservation_id = ?
    AND license_pass_reservations.state = 'released'
    AND license_pass_reservations.lease_code IS NULL
    AND license_pass_reservations.claim_hash = ?
)`;
const ALLOCATION_RELEASE_RETIRED_ABSENCE = `UPDATE license_pass_allocations
SET state = 'released', reason = ?, lease_start_at = NULL, lease_end_at = NULL, share_percentage = NULL, min_uptime_percentage = NULL, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'ambiguous' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'released' AND r.claim_hash = ?
    AND p.state = 'available' AND p.reservation_id IS NULL
)`;
const JOB_REFUSE_AFTER_ABSENCE = `UPDATE license_pass_jobs
SET status = 'refused', reason = ?, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND status = 'queued' AND EXISTS (
  SELECT 1 FROM license_pass_allocations
  WHERE license_pass_allocations.tenant_id = license_pass_jobs.tenant_id
    AND license_pass_allocations.reservation_id = license_pass_jobs.reservation_id
    AND license_pass_allocations.state = 'released'
    AND license_pass_allocations.reason = ?
)`;
const RESERVATION_FOREIGN_ISSUED = `UPDATE license_pass_reservations
SET claim_hash = ?, state = 'released', lease_code = NULL, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'assigned' AND lease_code IS NOT NULL`;
const POOL_FOREIGN_FROM_ASSIGNED = `UPDATE license_pass_pool
SET state = ?, reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND state = 'assigned' AND reservation_id IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.reservation_id = ?
    AND license_pass_reservations.state = 'released'
    AND license_pass_reservations.lease_code IS NULL
    AND license_pass_reservations.claim_hash = ?
)`;
const ALLOCATION_FOREIGN_FROM_ISSUED = `UPDATE license_pass_allocations
SET state = 'released', reason = ?, lease_start_at = NULL, lease_end_at = NULL, share_percentage = NULL, min_uptime_percentage = NULL, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'issued' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'released' AND r.lease_code IS NULL AND r.claim_hash = ?
    AND p.state = ? AND p.reservation_id IS NULL
)`;
const RESERVATION_FOREIGN_RETIRED = `UPDATE license_pass_reservations
SET claim_hash = ?, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'released' AND lease_code IS NULL`;
const POOL_FOREIGN_FROM_DISABLED = `UPDATE license_pass_pool
SET state = ?, reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND state = 'disabled' AND reservation_id IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.entry_id = license_pass_pool.entry_id
    AND license_pass_reservations.reservation_id = ?
    AND license_pass_reservations.state = 'released'
    AND license_pass_reservations.lease_code IS NULL
    AND license_pass_reservations.claim_hash = ?
)`;
const ALLOCATION_FOREIGN_FROM_AMBIGUOUS = `UPDATE license_pass_allocations
SET state = 'released', reason = ?, lease_start_at = NULL, lease_end_at = NULL, share_percentage = NULL, min_uptime_percentage = NULL, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'ambiguous' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'released' AND r.lease_code IS NULL AND r.claim_hash = ?
    AND p.state = ? AND p.reservation_id IS NULL
)`;
const RESERVATION_FOREIGN_INFLIGHT = `UPDATE license_pass_reservations
SET claim_hash = ?, state = 'released', updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'reserved' AND lease_code IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_pool
  WHERE license_pass_pool.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_pool.entry_id = license_pass_reservations.entry_id
    AND license_pass_pool.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_pool.state = 'reserved'
) AND EXISTS (
  SELECT 1 FROM license_pass_allocations
  WHERE license_pass_allocations.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_allocations.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_allocations.state = 'reserved'
)`;
const POOL_FOREIGN_FROM_RESERVED = `UPDATE license_pass_pool
SET state = ?, reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.reservation_id = ?
    AND license_pass_reservations.state = 'released'
    AND license_pass_reservations.lease_code IS NULL
    AND license_pass_reservations.claim_hash = ?
    AND license_pass_reservations.updated_at = ?
)`;
const ALLOCATION_FOREIGN_FROM_RESERVED = `UPDATE license_pass_allocations
SET state = 'released', reason = ?, lease_start_at = NULL, lease_end_at = NULL, share_percentage = NULL, min_uptime_percentage = NULL, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'released' AND r.lease_code IS NULL AND r.claim_hash = ?
    AND p.state = ? AND p.reservation_id IS NULL
)`;
const POOL_FOREIGN_RECLASSIFY = `UPDATE license_pass_pool
SET state = ?, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND state = 'assigned' AND reservation_id IS NULL AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_allocations a ON a.tenant_id = r.tenant_id AND a.reservation_id = r.reservation_id
  WHERE r.tenant_id = license_pass_pool.tenant_id
    AND r.entry_id = license_pass_pool.entry_id
    AND r.reservation_id = ?
    AND r.state = 'released' AND r.lease_code IS NULL AND r.claim_hash = ?
    AND a.state = 'released' AND a.reason = ?
)`;
const POOL_MARK_BOUND = `UPDATE license_pass_pool
SET state = 'unavailable_already_leased', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND widget_id = ? AND state IN ('available', 'disabled') AND reservation_id IS NULL
  AND license_id IN (SELECT value FROM json_each(?))`;
const POOL_MARK_AVAILABLE = `UPDATE license_pass_pool
SET state = 'available', updated_at = ?
WHERE tenant_id = ? AND widget_id = ? AND state = 'unavailable_already_leased' AND reservation_id IS NULL
  AND license_id IN (SELECT value FROM json_each(?))`;
const POOL_ENTRY_READBACK = "SELECT state, reservation_id, reserved_until FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ? LIMIT 1";
// The only transition that takes an entry out of rotation while a reservation
// still holds it. It is used when a provider lease creation came back ambiguous,
// so the license is never handed to a second visitor even though the first
// visitor's pass is closing. It carries the reservation id as well, so a caller
// holding a stale one cannot retire a row a different reservation now holds.
const POOL_RETIRE = `UPDATE license_pass_pool
SET state = 'disabled', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved'`;
// The unlock side of the expiry sweep, scoped by reservation id so it can only
// free the entry that reservation is still holding.
const POOL_UNLOCK = `UPDATE license_pass_pool
SET state = 'available', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved' AND reserved_until = ? AND reserved_until <= ? AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.reservation_id = license_pass_pool.reservation_id
    AND license_pass_reservations.state = 'expired'
    AND license_pass_reservations.expires_at = ?
)`;
// A process can die after the claim update and before the reservation batch. The
// deadline bounds that orphan's hold. Only a genuinely missing reservation row
// is recoverable; terminal rows remain disabled/held because a provider write may
// have committed before the local response was lost.
const POOL_UNLOCK_ORPHANED = `UPDATE license_pass_pool
SET state = 'available', reservation_id = NULL, reserved_until = NULL, updated_at = ?
WHERE state = 'reserved' AND reserved_until <= ?
  AND NOT EXISTS (
    SELECT 1 FROM license_pass_reservations
    WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
      AND license_pass_reservations.reservation_id = license_pass_pool.reservation_id
  )`;
const POOL_RENEW = `UPDATE license_pass_pool
SET reserved_until = ?, updated_at = ?
WHERE reservation_id = ? AND state = 'reserved' AND reserved_until = ? AND reserved_until > ? AND EXISTS (
  SELECT 1 FROM license_pass_reservations
  WHERE license_pass_reservations.tenant_id = license_pass_pool.tenant_id
    AND license_pass_reservations.entry_id = license_pass_pool.entry_id
    AND license_pass_reservations.reservation_id = license_pass_pool.reservation_id
    AND license_pass_reservations.state = 'reserved'
    AND license_pass_reservations.expires_at = ?
    AND license_pass_reservations.expires_at > ?
)`;
// Same confirmation the follow-up reads used to do, kept in the renew batch so
// the fence does not pay two more round trips after the compare-and-set.
const POOL_RENEW_READBACK = `SELECT state, reserved_until FROM license_pass_pool
WHERE reservation_id = ?
  AND tenant_id = (SELECT tenant_id FROM license_pass_reservations WHERE reservation_id = ?)
LIMIT 1`;

const RESERVATION_SELECT_ONE = `SELECT ${RESERVATION_COLUMNS} FROM license_pass_reservations WHERE reservation_id = ? LIMIT 1`;
const RESERVATION_SELECT_BY_TENANT_ID = `SELECT ${RESERVATION_COLUMNS} FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? LIMIT 1`;
const RESERVATION_IDENTITY_BY_ID = "SELECT tenant_id, widget_id FROM license_pass_reservations WHERE reservation_id = ? LIMIT 1";
const RESERVATION_SELECT_BY_PROOF = `SELECT ${RESERVATION_COLUMNS} FROM license_pass_reservations WHERE tenant_id = ? AND widget_id = ? AND reservation_id = ? AND claim_hash = ? LIMIT 1`;
// The tenant behind one reservation id. `updateReservation` is keyed on the id
// alone, but the envelope's additional data is bound to `(tenant, reservation)`,
// so the one thing the caller cannot supply is read from the row itself.
const RESERVATION_SELECT_TENANT_BY_ID = "SELECT tenant_id FROM license_pass_reservations WHERE reservation_id = ? LIMIT 1";
// The replay lookup. `(widget_id, claim_hash)` is the migration's unique index,
// so this is the exact row a repeated claim collided with.
const RESERVATION_SELECT_BY_CLAIM = `SELECT ${RESERVATION_COLUMNS} FROM license_pass_reservations WHERE tenant_id = ? AND widget_id = ? AND claim_hash = ? LIMIT 1`;
const RESERVATION_SELECT_TENANT = `SELECT ${RESERVATION_COLUMNS} FROM license_pass_reservations WHERE tenant_id = ? ORDER BY created_at DESC, reservation_id DESC LIMIT ?`;
// The sweep's candidates. Only a live reservation can expire, so the predicate
// leads with `state`; the bound is deliberate, see `expireReservations()`.
const RESERVATION_SELECT_EXPIRED = "SELECT tenant_id, reservation_id, entry_id, created_at, updated_at, expires_at FROM license_pass_reservations WHERE state = 'reserved' AND expires_at <= ? ORDER BY expires_at, reservation_id LIMIT ?";
const RESERVATION_INSERT = `INSERT INTO license_pass_reservations (${RESERVATION_INSERT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
// Claim plus reservation/job persistence is one D1 batch. The INSERT ... SELECT
// statements derive the chosen entry from the row the conditional claim just
// marked, so a process cannot die between reserving and recording the pass.
const RESERVATION_INSERT_FROM_CLAIM = `INSERT INTO license_pass_reservations (${RESERVATION_INSERT_COLUMNS})
SELECT tenant_id, ?, ?, entry_id, license_id, alias, ?, 'reserved', NULL, ?, ?, ?, NULL, NULL, NULL, 0, NULL, NULL
FROM license_pass_pool
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`;
const RESERVATION_INSERT_FROM_CLAIM_BASE = `INSERT INTO license_pass_reservations (${RESERVATION_INSERT_COLUMNS_BASE})
SELECT tenant_id, ?, ?, entry_id, license_id, alias, ?, 'reserved', NULL, ?, ?, ?
FROM license_pass_pool
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`;
const RESERVATION_INSERT_FROM_WALLET_CLAIM = `INSERT INTO license_pass_reservations (${RESERVATION_INSERT_COLUMNS})
SELECT p.tenant_id, ?, p.widget_id, p.entry_id, p.license_id, p.alias, ?, 'reserved', NULL, ?, ?, ?, p.owner_subject_id, p.owner_wallet_address, p.selected_group_id, 1, d.revision, d.inventory_revision
FROM license_pass_pool p JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
WHERE p.tenant_id=? AND p.widget_id=? AND p.reservation_id=? AND p.state='reserved' AND d.scalable_mode=1 AND d.explicit_opt_in=1`;
const RESERVATION_TERMS_FROM_WALLET_FACTS = `UPDATE license_pass_reservations SET terms_json=(
 SELECT json_patch(
  json_object('sharePercentage', d.share_percentage, 'durationMonths', d.duration_months, 'minUptimePercentage', d.min_uptime_percentage, 'marketplaceOn', json(CASE WHEN d.marketplace_on THEN 'true' ELSE 'false' END)),
  COALESCE((
   SELECT json(json_extract(override.value, '$.leaseTerms'))
   FROM json_each(d.group_overrides_json) AS override
   WHERE json_extract(override.value, '$.groupId') = license_pass_reservations.selected_group_id
  ), json('{}'))
 )
 FROM license_pass_definitions d
 WHERE d.tenant_id = license_pass_reservations.tenant_id AND d.widget_id = license_pass_reservations.widget_id
) WHERE tenant_id=? AND reservation_id=? AND owner_subject_id IS NOT NULL`;
const JOB_INSERT_FROM_CLAIM = `INSERT INTO license_pass_jobs (${JOB_COLUMNS})
SELECT tenant_id, ?, reservation_id, 'provider_generation', 'queued', NULL, ?, ?, owner_subject_id, owner_wallet_address
FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`;
const JOB_INSERT_FROM_CLAIM_BASE = `INSERT INTO license_pass_jobs (${JOB_COLUMNS_BASE})
SELECT tenant_id, ?, reservation_id, 'provider_generation', 'queued', NULL, ?, ?
FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`;
const ALLOCATION_INSERT_FROM_CLAIM = `INSERT INTO license_pass_allocations (${ALLOCATION_COLUMNS})
SELECT tenant_id, reservation_id, 'reserved', NULL, NULL, NULL, NULL, NULL, created_at, updated_at, NULL, owner_subject_id, owner_wallet_address
FROM license_pass_reservations
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`;
const ALLOCATION_INSERT_FROM_CLAIM_BASE = `INSERT INTO license_pass_allocations (${ALLOCATION_COLUMNS_BASE})
SELECT tenant_id, reservation_id, 'reserved', NULL, NULL, NULL, NULL, NULL, created_at, updated_at, NULL
FROM license_pass_reservations
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`;
const RESERVATION_RENEW = `UPDATE license_pass_reservations
SET expires_at = ?, updated_at = ?
WHERE reservation_id = ? AND state = 'reserved' AND expires_at = ? AND expires_at > ? AND EXISTS (
  SELECT 1 FROM license_pass_pool
  WHERE license_pass_pool.tenant_id = license_pass_reservations.tenant_id
    AND license_pass_pool.entry_id = license_pass_reservations.entry_id
    AND license_pass_pool.reservation_id = license_pass_reservations.reservation_id
    AND license_pass_pool.state = 'reserved'
    AND license_pass_pool.reserved_until = ?
    AND license_pass_pool.reserved_until > ?
) RETURNING reservation_id`;
const RESERVATION_EXPIRE = `UPDATE license_pass_reservations
SET state = 'expired', lease_code = NULL, updated_at = ?
WHERE reservation_id = ? AND state = 'reserved' AND expires_at = ? AND expires_at <= ?`;
// Only a `reserved` pass can be settled, so a sweep that expires it first wins:
// this statement then matches nothing and the caller's re-read learns which way
// it went instead of this write resurrecting an expired reservation.
const RESERVATION_SETTLE = `UPDATE license_pass_reservations
SET state = ?, lease_code = ?, updated_at = ?
WHERE reservation_id = ? AND state = 'reserved'`;

const JOB_LIST = `SELECT ${JOB_COLUMNS} FROM license_pass_jobs WHERE tenant_id = ? ORDER BY created_at DESC, job_id DESC LIMIT ?`;
const JOB_INSERT = `INSERT INTO license_pass_jobs (${JOB_COLUMNS_BASE}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const JOB_INSERT_WALLET = `INSERT INTO license_pass_jobs (${JOB_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
// A queued job is settled once and only once, so the guard is the status rather
// than a comparison of the values about to be written.
const JOB_SETTLE = `UPDATE license_pass_jobs
SET status = ?, reason = ?, updated_at = ?
WHERE tenant_id = ? AND job_id = ? AND status = 'queued'`;
const ALLOCATION_SELECT_ONE = `SELECT ${ALLOCATION_COLUMNS} FROM license_pass_allocations WHERE reservation_id = ? LIMIT 1`;
const ALLOCATION_SELECT_TENANT_BY_ID = `SELECT ${ALLOCATION_COLUMNS} FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id = ? LIMIT 1`;
const ALLOCATION_SELECT_TENANT = `SELECT ${ALLOCATION_COLUMNS} FROM license_pass_allocations WHERE tenant_id = ? ORDER BY created_at DESC, reservation_id DESC LIMIT ?`;
const ALLOCATION_INSERT = `INSERT INTO license_pass_allocations (${ALLOCATION_COLUMNS_BASE}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (reservation_id) DO NOTHING`;
const ALLOCATION_INSERT_FROM_RESERVATION = `INSERT INTO license_pass_allocations (${ALLOCATION_COLUMNS})
SELECT tenant_id, reservation_id,
  CASE WHEN state = 'assigned' THEN 'issued' WHEN state IN ('expired', 'released') THEN 'released' ELSE 'reserved' END,
  CASE WHEN state = 'assigned' THEN 'READBACK_CONFIRMED' WHEN state = 'expired' THEN 'RESERVATION_EXPIRED' WHEN state = 'released' THEN 'RESERVATION_RELEASED' ELSE NULL END,
  NULL, NULL, NULL, NULL, created_at, updated_at, NULL, owner_subject_id, owner_wallet_address
FROM license_pass_reservations
WHERE tenant_id = ? AND reservation_id = ?`;
const ALLOCATION_INSERT_FROM_RESERVATION_BASE = `INSERT INTO license_pass_allocations (${ALLOCATION_COLUMNS_BASE})
SELECT tenant_id, reservation_id,
  CASE WHEN state = 'assigned' THEN 'issued' WHEN state IN ('expired', 'released') THEN 'released' ELSE 'reserved' END,
  CASE WHEN state = 'assigned' THEN 'READBACK_CONFIRMED' WHEN state = 'expired' THEN 'RESERVATION_EXPIRED' WHEN state = 'released' THEN 'RESERVATION_RELEASED' ELSE NULL END,
  NULL, NULL, NULL, NULL, created_at, updated_at, NULL
FROM license_pass_reservations
WHERE tenant_id = ? AND reservation_id = ?`;
// A reservation created by an older caller still gets the mandatory allocation
// row before assignment. `DO NOTHING` makes this an idempotent repair, never a
// way to overwrite an operation that has already reached a terminal state.
const ALLOCATION_ENSURE_FROM_RESERVATION = `INSERT INTO license_pass_allocations (${ALLOCATION_COLUMNS})
SELECT tenant_id, reservation_id, 'reserved', NULL, NULL, NULL, NULL, NULL, created_at, updated_at, NULL, owner_subject_id, owner_wallet_address
FROM license_pass_reservations
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'
ON CONFLICT (reservation_id) DO NOTHING`;
const ALLOCATION_ASSIGN_AFTER_RESERVATION = `UPDATE license_pass_allocations
SET state = 'issued', reason = 'READBACK_CONFIRMED', lease_start_at = ?, lease_end_at = ?, share_percentage = ?, min_uptime_percentage = ?, updated_at = ?, reconciled_at = NULL
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (
  SELECT 1 FROM license_pass_reservations r
  JOIN license_pass_pool p
    ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
  WHERE r.tenant_id = license_pass_allocations.tenant_id
    AND r.reservation_id = license_pass_allocations.reservation_id
    AND r.state = 'assigned'
    AND p.state = 'assigned'
    AND p.reservation_id IS NULL
)`;
const ALLOCATION_RELEASE = `UPDATE license_pass_allocations
SET state = 'released', reason = 'RESERVATION_EXPIRED', updated_at = ?, reconciled_at = NULL
WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved' AND EXISTS (SELECT 1 FROM license_pass_reservations r WHERE r.reservation_id = license_pass_allocations.reservation_id AND r.state = 'expired')`;
const ALLOCATION_UPDATE = `UPDATE license_pass_allocations
SET state = ?, reason = ?, lease_start_at = ?, lease_end_at = ?, share_percentage = ?, min_uptime_percentage = ?, updated_at = ?, reconciled_at = ?
WHERE tenant_id = ? AND reservation_id = ? AND state = ?`;

const WALLET_SNAPSHOT_BEGIN = `INSERT INTO license_pass_inventory_snapshots
 (tenant_id,widget_id,snapshot_id,owner_subject_id,owner_wallet_address,config_revision,state,refreshed_at,updated_at)
 SELECT ?,?,?,?,?,?,'syncing',?,? WHERE EXISTS (
  SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id=? AND d.widget_id=? AND d.scalable_mode=1 AND d.explicit_opt_in=1
   AND d.owner_subject_id=? AND d.owner_wallet_address=? AND d.inventory_revision=?
 ) ON CONFLICT(tenant_id,widget_id) DO UPDATE SET snapshot_id=excluded.snapshot_id,
  owner_subject_id=excluded.owner_subject_id,owner_wallet_address=excluded.owner_wallet_address,
  config_revision=excluded.config_revision,state='syncing',refreshed_at=excluded.refreshed_at,updated_at=excluded.updated_at
 WHERE EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id=excluded.tenant_id AND d.widget_id=excluded.widget_id
  AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.owner_subject_id=excluded.owner_subject_id
  AND d.owner_wallet_address=excluded.owner_wallet_address AND d.inventory_revision=excluded.config_revision)`;
const WALLET_FACT_SYNC_BASE = `INSERT INTO license_pass_wallet_pool_facts
 (tenant_id,widget_id,license_id,owner_subject_id,owner_wallet_address,selected_group_id,terms_json,config_revision,snapshot_id,updated_at)
 SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM license_pass_inventory_snapshots s JOIN license_pass_definitions d
  ON d.tenant_id=s.tenant_id AND d.widget_id=s.widget_id WHERE s.tenant_id=? AND s.widget_id=? AND s.snapshot_id=?
   AND s.state='syncing' AND s.owner_subject_id=? AND s.owner_wallet_address=? AND s.config_revision=?
   AND d.inventory_revision=s.config_revision AND d.scalable_mode=1 AND d.explicit_opt_in=1)
  AND NOT EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id=? AND p.widget_id=? AND p.license_id=?
   AND (p.state IN ('reserved','assigned','unavailable_already_leased','reissuing') OR p.reservation_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id
    WHERE r.tenant_id=p.tenant_id AND r.license_id=p.license_id AND a.state IN ('ambiguous','issued'))))
 ON CONFLICT(tenant_id,widget_id,license_id) DO UPDATE SET owner_subject_id=excluded.owner_subject_id,
  owner_wallet_address=excluded.owner_wallet_address,selected_group_id=excluded.selected_group_id,
  terms_json=excluded.terms_json,config_revision=excluded.config_revision,snapshot_id=excluded.snapshot_id,updated_at=excluded.updated_at
 WHERE NOT EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id=excluded.tenant_id AND p.widget_id=excluded.widget_id AND p.license_id=excluded.license_id
  AND (p.state IN ('reserved','assigned','unavailable_already_leased','reissuing') OR p.reservation_id IS NOT NULL OR EXISTS (
   SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id
   WHERE r.tenant_id=p.tenant_id AND r.license_id=p.license_id AND a.state IN ('ambiguous','issued'))))`;
const WALLET_FACT_SYNC_OBSERVED = `INSERT INTO license_pass_wallet_pool_facts
 (tenant_id,widget_id,license_id,owner_subject_id,owner_wallet_address,selected_group_id,terms_json,config_revision,snapshot_id,updated_at,observed_lease_end_at)
 SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM license_pass_inventory_snapshots s JOIN license_pass_definitions d
  ON d.tenant_id=s.tenant_id AND d.widget_id=s.widget_id WHERE s.tenant_id=? AND s.widget_id=? AND s.snapshot_id=?
   AND s.state='syncing' AND s.owner_subject_id=? AND s.owner_wallet_address=? AND s.config_revision=?
   AND d.inventory_revision=s.config_revision AND d.scalable_mode=1 AND d.explicit_opt_in=1)
  AND NOT EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id=? AND p.widget_id=? AND p.license_id=?
   AND (p.state IN ('reserved','assigned','unavailable_already_leased','reissuing') OR p.reservation_id IS NOT NULL OR EXISTS (
    SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id
    WHERE r.tenant_id=p.tenant_id AND r.license_id=p.license_id AND a.state IN ('ambiguous','issued'))))
 ON CONFLICT(tenant_id,widget_id,license_id) DO UPDATE SET owner_subject_id=excluded.owner_subject_id,
  owner_wallet_address=excluded.owner_wallet_address,selected_group_id=excluded.selected_group_id,
  terms_json=excluded.terms_json,config_revision=excluded.config_revision,snapshot_id=excluded.snapshot_id,updated_at=excluded.updated_at,
  observed_lease_end_at=COALESCE(excluded.observed_lease_end_at,license_pass_wallet_pool_facts.observed_lease_end_at)
 WHERE NOT EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id=excluded.tenant_id AND p.widget_id=excluded.widget_id AND p.license_id=excluded.license_id
  AND (p.state IN ('reserved','assigned','unavailable_already_leased','reissuing') OR p.reservation_id IS NOT NULL OR EXISTS (
   SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id
   WHERE r.tenant_id=p.tenant_id AND r.license_id=p.license_id AND a.state IN ('ambiguous','issued'))))`;
const WALLET_POOL_SYNC = `INSERT INTO license_pass_pool
 (${POOL_COLUMNS}) SELECT ?,?,?,?,?, 'not_leased','available',NULL,NULL,?,?,?,?,? WHERE EXISTS (
  SELECT 1 FROM license_pass_inventory_snapshots s JOIN license_pass_wallet_pool_facts f
   ON f.tenant_id=s.tenant_id AND f.widget_id=s.widget_id AND f.snapshot_id=s.snapshot_id
  WHERE s.tenant_id=? AND s.widget_id=? AND s.snapshot_id=? AND s.state='syncing'
   AND f.license_id=? AND f.owner_subject_id=? AND f.owner_wallet_address=? AND f.config_revision=s.config_revision
 ) ON CONFLICT(tenant_id,license_id) DO UPDATE SET alias=excluded.alias,lease_state=excluded.lease_state,
  widget_id=excluded.widget_id,owner_subject_id=excluded.owner_subject_id,owner_wallet_address=excluded.owner_wallet_address,
  selected_group_id=excluded.selected_group_id,state='available',reservation_id=NULL,reserved_until=NULL,updated_at=excluded.updated_at
 WHERE license_pass_pool.state IN ('available','disabled')
  AND NOT EXISTS (SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a
   ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id
   WHERE r.tenant_id=license_pass_pool.tenant_id AND r.license_id=license_pass_pool.license_id AND a.state IN ('ambiguous','issued'))
  AND (license_pass_pool.alias IS NOT excluded.alias OR license_pass_pool.lease_state IS NOT excluded.lease_state
   OR license_pass_pool.widget_id IS NOT excluded.widget_id OR license_pass_pool.owner_subject_id IS NOT excluded.owner_subject_id
   OR license_pass_pool.owner_wallet_address IS NOT excluded.owner_wallet_address OR license_pass_pool.selected_group_id IS NOT excluded.selected_group_id
   OR license_pass_pool.state<>'available' OR license_pass_pool.reservation_id IS NOT NULL OR license_pass_pool.reserved_until IS NOT NULL)`;
const WALLET_DISABLE_STALE = `UPDATE license_pass_pool SET state='disabled',updated_at=?
 WHERE tenant_id=? AND widget_id=? AND state='available'
 AND EXISTS (SELECT 1 FROM license_pass_inventory_snapshots s WHERE s.tenant_id=? AND s.widget_id=? AND s.snapshot_id=? AND s.state='syncing')
 AND NOT EXISTS (SELECT 1 FROM license_pass_wallet_pool_facts f WHERE f.tenant_id=license_pass_pool.tenant_id
  AND f.widget_id=license_pass_pool.widget_id AND f.license_id=license_pass_pool.license_id AND f.snapshot_id=?)`;
function guardReadyLeases(sql, ready, operations = false) {
  if (!ready && !operations) return sql;
  const guard = alias => (ready ? ` AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases rl WHERE rl.tenant_id = ${alias}.tenant_id AND rl.entry_id = ${alias}.entry_id AND rl.state = 'ready')` : "")
    + (operations ? ` AND NOT EXISTS (SELECT 1 FROM license_pass_ready_operations op WHERE op.tenant_id = ${alias}.tenant_id AND op.license_id = ${alias}.license_id AND op.state IN ('reserved','creating','uncertain'))` : "");
  const aliased = guard("p");
  const plain = guard("license_pass_pool");
  // Mark the aliased predicate first. A later unaliased replace would otherwise
  // match the `lease_state` substring inside `p.lease_state` and attach a
  // correlation name the aliased FROM clause does not expose.
  const spaced = "p.__READY_LEASE_PREDICATE_SPACED__";
  const tight = "p.__READY_LEASE_PREDICATE__";
  return sql
    .replaceAll("p.lease_state = 'not_leased'", `${spaced}${aliased}`)
    .replaceAll("p.lease_state='not_leased'", `${tight}${aliased}`)
    .replaceAll("lease_state = 'not_leased'", `lease_state = 'not_leased'${plain}`)
    .replaceAll("lease_state='not_leased'", `lease_state='not_leased'${plain}`)
    .replaceAll(spaced, "p.lease_state = 'not_leased'")
    .replaceAll(tight, "p.lease_state='not_leased'");
}

function poolSyncSql(ready) {
  if (!ready) return WALLET_POOL_SYNC;
  return WALLET_POOL_SYNC.replace(
    "WHERE license_pass_pool.state IN ('available','disabled')",
    "WHERE license_pass_pool.state IN ('available','disabled') AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases rl WHERE rl.tenant_id = license_pass_pool.tenant_id AND rl.entry_id = license_pass_pool.entry_id AND rl.state = 'ready')",
  );
}

function disableStaleSql(ready) {
  if (!ready) return WALLET_DISABLE_STALE;
  return WALLET_DISABLE_STALE.replace(
    "AND state='available'",
    "AND state='available' AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases rl WHERE rl.tenant_id = license_pass_pool.tenant_id AND rl.entry_id = license_pass_pool.entry_id AND rl.state = 'ready')",
  );
}

const WALLET_SNAPSHOT_READY = `UPDATE license_pass_inventory_snapshots SET state='ready',updated_at=?
 WHERE tenant_id=? AND widget_id=? AND snapshot_id=? AND state='syncing'
  AND EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id=license_pass_inventory_snapshots.tenant_id
   AND d.widget_id=license_pass_inventory_snapshots.widget_id AND d.scalable_mode=1 AND d.explicit_opt_in=1
   AND d.owner_subject_id=license_pass_inventory_snapshots.owner_subject_id
   AND d.owner_wallet_address=license_pass_inventory_snapshots.owner_wallet_address
   AND d.inventory_revision=license_pass_inventory_snapshots.config_revision)`;
// A refresh that finds the wallet exactly as the ready snapshot already
// records it keeps that snapshot and only moves its refreshed_at forward. The
// same definition binding as WALLET_SNAPSHOT_BEGIN must still hold, and the
// snapshot must still be the one that was read, so a concurrent refresh or a
// revision change sends the caller down the full sync instead.
const WALLET_SNAPSHOT_REUSE = `UPDATE license_pass_inventory_snapshots SET refreshed_at=?,updated_at=?
 WHERE tenant_id=? AND widget_id=? AND snapshot_id=? AND state='ready'
  AND owner_subject_id=? AND owner_wallet_address=? AND config_revision=?
  AND EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id=license_pass_inventory_snapshots.tenant_id
   AND d.widget_id=license_pass_inventory_snapshots.widget_id AND d.scalable_mode=1 AND d.explicit_opt_in=1
   AND d.owner_subject_id=license_pass_inventory_snapshots.owner_subject_id
   AND d.owner_wallet_address=license_pass_inventory_snapshots.owner_wallet_address
   AND d.inventory_revision=license_pass_inventory_snapshots.config_revision)`;
const WALLET_SNAPSHOT_CURRENT = `SELECT snapshot_id,state,owner_subject_id,owner_wallet_address,config_revision
 FROM license_pass_inventory_snapshots WHERE tenant_id=? AND widget_id=?`;
const WALLET_FACTS_CURRENT = `SELECT license_id,owner_subject_id,owner_wallet_address,selected_group_id,terms_json,config_revision,snapshot_id
 FROM license_pass_wallet_pool_facts WHERE tenant_id=? AND widget_id=?`;
const WALLET_FACTS_CURRENT_OBSERVED = WALLET_FACTS_CURRENT.replace(",snapshot_id\n", ",snapshot_id,observed_lease_end_at\n");
const WALLET_POOL_CURRENT = `SELECT p.license_id,p.alias,p.lease_state,p.state,p.reservation_id,p.reserved_until,
 p.owner_subject_id,p.owner_wallet_address,p.selected_group_id,
 EXISTS (SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id
  WHERE r.tenant_id=p.tenant_id AND r.license_id=p.license_id AND a.state IN ('ambiguous','issued')) AS allocation_locked
 FROM license_pass_pool p WHERE p.tenant_id=? AND p.widget_id=?`;
const WALLET_POOL_CURRENT_READY = WALLET_POOL_CURRENT.replace(" AS allocation_locked\n",
  " AS allocation_locked,\n EXISTS (SELECT 1 FROM license_pass_ready_leases rl WHERE rl.tenant_id=p.tenant_id AND rl.entry_id=p.entry_id AND rl.state='ready') AS ready_locked\n");
// Pool states in which WALLET_FACT_SYNC_* refuses to move a fact onto a new
// snapshot. The full sync leaves such a fact on the old snapshot, so a refresh
// that sees one of these cannot be skipped.
const WALLET_FACT_HELD_STATES = new Set(["reserved", "assigned", "unavailable_already_leased", "reissuing"]);

function invalid() {
  return new Error(INVALID);
}

function assertObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value;
}

function assertPattern(value, pattern) {
  if (typeof value !== "string" || !pattern.test(value)) throw invalid();
  return value;
}

/**
 * The exact fixed-width UTC form `toISOString()` produces. The round trip, not
 * just the shape, is required because the sweep and the lists compare stamps as
 * text.
 */
function stamp(value) {
  assertPattern(value, FIXED_STAMP);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== value) throw invalid();
  return value;
}

function maybeStamp(value) {
  if (value === null || value === undefined) return null;
  return stamp(value);
}

function maybeText(value, pattern) {
  if (value === null || value === undefined) return null;
  return assertPattern(value, pattern);
}

function integer(value, minimum, maximum) {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) throw invalid();
  return value;
}

function assertLimit(value) {
  const limit = value === undefined ? DEFAULT_PAGE : value;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_PAGE) throw invalid();
  return limit;
}

function assertState(value, domain) {
  if (typeof value !== "string" || !domain.has(value)) throw invalid();
  return value;
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function* chunkLockedLicenseIds(candidates) {
  const encoder = new TextEncoder();
  let group = [];
  let jsonBytes = 2; // The opening and closing brackets.
  let candidateCount = 0;
  for (const candidate of candidates) {
    if (++candidateCount > LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT) throw invalid();
    const licenseId = assertPattern(candidate, LICENSE_ID);
    const candidateBytes = encoder.encode(JSON.stringify(licenseId)).byteLength;
    const separatorBytes = group.length ? 1 : 0;
    if (group.length && (group.length >= MAX_LOCKED_LICENSE_IDS_PER_QUERY
      || jsonBytes + separatorBytes + candidateBytes > MAX_LOCKED_CANDIDATE_JSON_BYTES)) {
      yield group;
      group = [];
      jsonBytes = 2;
    }
    const nextBytes = jsonBytes + (group.length ? 1 : 0) + candidateBytes;
    if (nextBytes > MAX_LOCKED_CANDIDATE_JSON_BYTES) throw invalid();
    group.push(licenseId);
    jsonBytes = nextBytes;
    if (group.length === MAX_LOCKED_LICENSE_IDS_PER_QUERY) {
      yield group;
      group = [];
      jsonBytes = 2;
    }
  }
  if (group.length) yield group;
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw invalid();
  return result.results;
}

/** How many rows a write touched. D1 always reports this for `run()`. */
function changesOf(result) {
  const changes = result?.meta?.changes;
  if (!Number.isSafeInteger(changes)) throw invalid();
  return changes;
}

/**
 * The additional data binds one ciphertext to the row and the field it belongs
 * to. The single builder is what keeps the seal and the open on exactly the same
 * bytes: a `lease_code` copied into another reservation, another tenant, or
 * another column produces a different AAD and fails the GCM tag instead of
 * opening as that row's value.
 */
function leaseCodeAad(tenantId, reservationId) {
  return `license-pass:lease-code:${tenantId}:${reservationId}`;
}

function readyLeaseAad(tenantId, entryId) {
  return `license-pass:ready-lease:${tenantId}:${entryId}`;
}

function configRow(row) {
  if (!row || typeof row !== "object") throw invalid();
  return {
    tenantId: assertPattern(row.tenant_id, TENANT_ID),
    widgetId: assertPattern(row.widget_id, WIDGET_ID),
    name: assertPattern(row.name, NAME),
    terms: assertPattern(row.terms, TERMS),
    state: assertState(row.state, CONFIG_STATES),
    tokenHash: maybeText(row.token_hash, HEX_64),
    tokenIssuedAt: maybeStamp(row.token_issued_at),
    sharePercentage: integer(row.share_percentage, 0, 100),
    durationMonths: integer(row.duration_months, 1, 12),
    minUptimePercentage: integer(row.min_uptime_percentage, 0, 100),
    marketplaceOn: row.marketplace_on === 1 || row.marketplace_on === true,
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
  };
}

function ownerBinding(row) {
  const subjectId = row.owner_subject_id ?? null;
  const walletAddress = row.owner_wallet_address ?? null;
  if ((subjectId === null) !== (walletAddress === null)) throw invalid();
  if (subjectId === null) return {};
  const normalized = normalizedWalletAddress(walletAddress);
  if (!SUBJECT_ID.test(subjectId) || !normalized || normalized !== walletAddress) throw invalid();
  return { ownerSubjectId: subjectId, ownerWalletAddress: normalized };
}

function poolRow(row) {
  if (!row || typeof row !== "object") throw invalid();
  return {
    tenantId: assertPattern(row.tenant_id, TENANT_ID),
    entryId: assertPattern(row.entry_id, ENTRY_ID),
    ...(row.widget_id ? { widgetId: assertPattern(row.widget_id, WIDGET_ID) } : {}),
    licenseId: assertPattern(row.license_id, LICENSE_ID),
    alias: maybeText(row.alias, ALIAS),
    leaseState: assertState(row.lease_state, LEASE_STATES),
    state: assertState(row.state, POOL_STATES),
    reservationId: maybeText(row.reservation_id, RESERVATION_ID),
    reservedUntil: maybeStamp(row.reserved_until),
    addedAt: stamp(row.added_at),
    updatedAt: stamp(row.updated_at),
    ...ownerBinding(row),
    ...(row.selected_group_id ? { selectedGroupId: assertPattern(row.selected_group_id, GROUP_ID) } : {}),
  };
}

/**
 * One reservation row, with the lease code opened through `decryptLeaseCode`.
 *
 * `decryptLeaseCode` is the store's own key-bound opener: encryption is
 * asynchronous and only the factory holds the derived key, so the row mapper
 * takes the opener as an argument rather than reaching for module state. A NULL
 * `lease_code` is not decrypted and stays `null` - a `reserved` row legitimately
 * has none - and the column is only ever an envelope when it is not NULL,
 * because the writer refuses to persist a plaintext code.
 */
async function reservationRow(row, decryptLeaseCode) {
  if (!row || typeof row !== "object") throw invalid();
  const tenantId = assertPattern(row.tenant_id, TENANT_ID);
  const reservationId = assertPattern(row.reservation_id, RESERVATION_ID);
  const leaseCode = await decryptLeaseCode(tenantId, reservationId, row.lease_code);
  const state = assertState(row.state, RESERVATION_STATES);
  if ((state === "assigned") !== (leaseCode !== null)) throw invalid();
  const binding = ownerBinding(row);
  const scalableMode = row.scalable_mode === 1 || row.scalable_mode === true;
  const configRevision = row.config_revision == null ? null : integer(row.config_revision, 1, Number.MAX_SAFE_INTEGER);
  const inventoryRevision = row.inventory_revision == null ? null : integer(row.inventory_revision, 1, Number.MAX_SAFE_INTEGER);
  if (scalableMode && (!binding.ownerSubjectId || !binding.ownerWalletAddress || !configRevision || !inventoryRevision)) throw invalid();
  return {
    tenantId,
    reservationId,
    widgetId: assertPattern(row.widget_id, WIDGET_ID),
    entryId: assertPattern(row.entry_id, ENTRY_ID),
    licenseId: assertPattern(row.license_id, LICENSE_ID),
    alias: maybeText(row.alias, ALIAS),
    claimHash: assertPattern(row.claim_hash, HEX_64),
    state,
    leaseCode,
    ...(row.terms_json ? { termsSnapshot: validatedPassTerms(JSON.parse(row.terms_json)) } : {}),
    ...binding,
    ...(row.selected_group_id ? { selectedGroupId: assertPattern(row.selected_group_id, GROUP_ID) } : {}),
    ...(scalableMode ? { scalableMode: true, configRevision, inventoryRevision } : {}),
    createdAt: stamp(row.created_at),
    expiresAt: stamp(row.expires_at),
    updatedAt: stamp(row.updated_at),
  };
}

function jobRow(row) {
  if (!row || typeof row !== "object") throw invalid();
  return {
    tenantId: assertPattern(row.tenant_id, TENANT_ID),
    jobId: assertPattern(row.job_id, JOB_ID),
    reservationId: assertPattern(row.reservation_id, RESERVATION_ID),
    kind: assertState(row.kind, JOB_KINDS),
    status: assertState(row.status, JOB_STATUSES),
    reason: maybeText(row.reason, REASON),
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
    ...ownerBinding(row),
  };
}

function allocationRow(row) {
  if (!row || typeof row !== "object") throw invalid();
  const state = assertState(row.state, ALLOCATION_STATES);
  const reason = maybeText(row.reason, REASON);
  const leaseStartAt = maybeStamp(row.lease_start_at);
  const leaseEndAt = maybeStamp(row.lease_end_at);
  const sharePercentage = row.share_percentage === null || row.share_percentage === undefined ? null : integer(row.share_percentage, 0, 100);
  const minUptimePercentage = row.min_uptime_percentage === null || row.min_uptime_percentage === undefined ? null : integer(row.min_uptime_percentage, 0, 100);
  const reconciledAt = maybeStamp(row.reconciled_at);
  assertAllocationFields(state, reason, leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, reconciledAt);
  return {
    tenantId: assertPattern(row.tenant_id, TENANT_ID),
    reservationId: assertPattern(row.reservation_id, RESERVATION_ID),
    state,
    reason,
    leaseStartAt,
    leaseEndAt,
    sharePercentage,
    minUptimePercentage,
    createdAt: stamp(row.created_at),
    updatedAt: stamp(row.updated_at),
    reconciledAt,
    ...ownerBinding(row),
  };
}

function assertAllocationFields(state, reason, leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, reconciledAt) {
  // The initial reservation deliberately has no provider metadata. Every
  // terminal state carries a bounded reason so an activity row can explain why
  // a pass stopped being live without retaining a provider response body.
  if ((state === "reserved") !== (reason === null)) throw invalid();
  if (state === "reserved" && (leaseStartAt !== null || leaseEndAt !== null || sharePercentage !== null || minUptimePercentage !== null || reconciledAt !== null)) throw invalid();
  return state;
}

function configValues(config) {
  const row = assertObject(config);
  const tokenHash = maybeText(row.tokenHash, HEX_64);
  const tokenIssuedAt = maybeStamp(row.tokenIssuedAt);
  // The migration keeps the pair in step; refusing the mismatch here reports
  // the caller's bug instead of a constraint failure later.
  if ((tokenHash === null) !== (tokenIssuedAt === null)) throw invalid();
  return [
    assertPattern(row.tenantId, TENANT_ID),
    assertPattern(row.widgetId, WIDGET_ID),
    assertPattern(row.name, NAME),
    assertPattern(row.terms, TERMS),
    assertState(row.state, CONFIG_STATES),
    tokenHash,
    tokenIssuedAt,
    integer(row.sharePercentage ?? 50, 0, 100),
    integer(row.durationMonths ?? 2, 1, 12),
    integer(row.minUptimePercentage ?? 30, 0, 100),
    row.marketplaceOn === undefined || row.marketplaceOn === null ? 0 : row.marketplaceOn === true ? 1 : row.marketplaceOn === false ? 0 : (() => { throw invalid(); })(),
    stamp(row.createdAt),
    stamp(row.updatedAt),
  ];
}

function poolValues(entry) {
  const row = assertObject(entry);
  if (row.state !== "available") throw invalid();
  if ((row.reservationId ?? null) !== null || (row.reservedUntil ?? null) !== null) throw invalid();
  const binding = ownerBinding({ owner_subject_id: row.ownerSubjectId ?? null, owner_wallet_address: row.ownerWalletAddress ?? null });
  const groupId = row.selectedGroupId == null ? null : assertPattern(row.selectedGroupId, GROUP_ID);
  return [
    assertPattern(row.tenantId, TENANT_ID),
    assertPattern(row.entryId, ENTRY_ID),
    assertPattern(row.licenseId, LICENSE_ID),
    maybeText(row.alias, ALIAS),
    assertState(row.leaseState, LEASE_STATES),
    "available",
    null,
    null,
    stamp(row.addedAt),
    stamp(row.updatedAt),
    binding.ownerSubjectId ?? null,
    binding.ownerWalletAddress ?? null,
    groupId,
  ];
}

/**
 * The reservation insert's bind values. The lease code is sealed here rather
 * than in the statement's caller so the envelope and the row it belongs to are
 * produced in one place: a caller cannot bind a plaintext credential by
 * accident, and a non-NULL code without a key is refused instead of written in
 * the clear. The column order is the one `RESERVATION_INSERT` lists.
 */
async function reservationValues(reservation, sealLeaseCode) {
  const row = assertObject(reservation);
  const tenantId = assertPattern(row.tenantId, TENANT_ID);
  const reservationId = assertPattern(row.reservationId, RESERVATION_ID);
  const state = assertState(row.state, RESERVATION_STATES);
  const leaseCode = maybeText(row.leaseCode, LEASE_CODE);
  // The migration's pair constraint: a code exists exactly when the pass is
  // assigned, so a `reserved` row cannot present one.
  if ((state === "assigned") !== (leaseCode !== null)) throw invalid();
  const binding = ownerBinding({ owner_subject_id: row.ownerSubjectId ?? null, owner_wallet_address: row.ownerWalletAddress ?? null });
  const groupId = row.selectedGroupId == null ? null : assertPattern(row.selectedGroupId, GROUP_ID);
  const scalableMode = row.scalableMode === true;
  const configRevision = scalableMode ? integer(row.configRevision, 1, Number.MAX_SAFE_INTEGER) : null;
  const inventoryRevision = scalableMode ? integer(row.inventoryRevision, 1, Number.MAX_SAFE_INTEGER) : null;
  if (scalableMode && (!binding.ownerSubjectId || !binding.ownerWalletAddress)) throw invalid();
  return [
    tenantId,
    reservationId,
    assertPattern(row.widgetId, WIDGET_ID),
    assertPattern(row.entryId, ENTRY_ID),
    assertPattern(row.licenseId, LICENSE_ID),
    maybeText(row.alias, ALIAS),
    assertPattern(row.claimHash, HEX_64),
    state,
    leaseCode === null ? null : await sealLeaseCode(tenantId, reservationId, leaseCode),
    stamp(row.createdAt),
    stamp(row.expiresAt),
    stamp(row.updatedAt),
    binding.ownerSubjectId ?? null,
    binding.ownerWalletAddress ?? null,
    groupId,
    scalableMode ? 1 : 0,
    configRevision,
    inventoryRevision,
  ];
}

function jobValues(job) {
  const row = assertObject(job);
  const status = assertState(row.status, JOB_STATUSES);
  const reason = maybeText(row.reason, REASON);
  if ((status === "queued") !== (reason === null)) throw invalid();
  const binding = ownerBinding({ owner_subject_id: row.ownerSubjectId ?? null, owner_wallet_address: row.ownerWalletAddress ?? null });
  return [
    assertPattern(row.tenantId, TENANT_ID),
    assertPattern(row.jobId, JOB_ID),
    assertPattern(row.reservationId, RESERVATION_ID),
    "provider_generation",
    status,
    reason,
    stamp(row.createdAt),
    stamp(row.updatedAt),
    binding.ownerSubjectId ?? null,
    binding.ownerWalletAddress ?? null,
  ];
}

function allocationValues(allocation) {
  const row = assertObject(allocation);
  const state = assertState(row.state, ALLOCATION_STATES);
  const reason = maybeText(row.reason, REASON);
  const start = maybeStamp(row.leaseStartAt);
  const end = maybeStamp(row.leaseEndAt);
  const share = row.sharePercentage === null || row.sharePercentage === undefined ? null : integer(row.sharePercentage, 0, 100);
  const uptime = row.minUptimePercentage === null || row.minUptimePercentage === undefined ? null : integer(row.minUptimePercentage, 0, 100);
  const reconciled = maybeStamp(row.reconciledAt);
  const binding = ownerBinding({ owner_subject_id: row.ownerSubjectId ?? null, owner_wallet_address: row.ownerWalletAddress ?? null });
  assertAllocationFields(state, reason, start, end, share, uptime, reconciled);
  return [
    assertPattern(row.tenantId, TENANT_ID),
    assertPattern(row.reservationId, RESERVATION_ID),
    state,
    reason,
    start,
    end,
    share,
    uptime,
    stamp(row.createdAt),
    stamp(row.updatedAt),
    reconciled,
    binding.ownerSubjectId ?? null,
    binding.ownerWalletAddress ?? null,
  ];
}

function claimValues(reservation, job) {
  const pass = assertObject(reservation);
  const work = assertObject(job);
  const tenantId = assertPattern(pass.tenantId, TENANT_ID);
  const reservationId = assertPattern(pass.reservationId, RESERVATION_ID);
  const widgetId = assertPattern(pass.widgetId, WIDGET_ID);
  const claimHash = assertPattern(pass.claimHash, HEX_64);
  if (pass.state !== "reserved" || pass.leaseCode !== null) throw invalid();
  const createdAt = stamp(pass.createdAt);
  const expiresAt = stamp(pass.expiresAt);
  const updatedAt = stamp(pass.updatedAt);
  if (work.tenantId !== tenantId || work.reservationId !== reservationId || work.status !== "queued" || work.reason !== null) throw invalid();
  const jobId = assertPattern(work.jobId, JOB_ID);
  if (work.licenseId !== undefined) assertPattern(work.licenseId, LICENSE_ID);
  if (stamp(work.createdAt) !== createdAt || stamp(work.updatedAt) !== updatedAt) throw invalid();
  return { tenantId, reservationId, widgetId, claimHash, createdAt, expiresAt, updatedAt, jobId };
}

export function createD1LicensePassStore({ db, storageKey, allowLegacyFrozenReads = false } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw invalid();
  // A frozen release must be readable before 0016. Detect the exact absent
  // additive schema rather than swallowing query errors. Never memoize absence:
  // the same isolate must see 0016 after the scoped migration completes.
  async function legacyFrozenSchema() {
    if (!allowLegacyFrozenReads) return false;
    const definition = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'license_pass_definitions'").first();
    const pool = rowsOf(await db.prepare("PRAGMA table_info(license_pass_pool)").all());
    const reservations = rowsOf(await db.prepare("PRAGMA table_info(license_pass_reservations)").all());
    if (!pool.length || !reservations.length) throw invalid();
    const poolMigrated = pool.some(row => row.name === "widget_id");
    const reservationsMigrated = reservations.some(row => row.name === "terms_json");
    if (definition && poolMigrated && reservationsMigrated) return false;
    if (!definition && !poolMigrated && !reservationsMigrated) return true;
    throw invalid(); // A partial migration is not a legacy schema.
  }
  async function readStatement(sql) {
    const walletSchema = await walletSchemaAvailable();
    if (!walletSchema) {
      sql = sql
        .replaceAll(POOL_COLUMNS, `${POOL_COLUMNS_BASE}, NULL AS owner_subject_id, NULL AS owner_wallet_address, NULL AS selected_group_id`)
        .replaceAll(RESERVATION_COLUMNS, `${RESERVATION_COLUMNS_BASE}, NULL AS owner_subject_id, NULL AS owner_wallet_address, NULL AS selected_group_id, 0 AS scalable_mode, NULL AS config_revision, NULL AS inventory_revision`)
        .replaceAll(JOB_COLUMNS, `${JOB_COLUMNS_BASE}, NULL AS owner_subject_id, NULL AS owner_wallet_address`)
        .replaceAll(ALLOCATION_COLUMNS, `${ALLOCATION_COLUMNS_BASE}, NULL AS owner_subject_id, NULL AS owner_wallet_address`);
    }
    if (await legacyFrozenSchema()) {
      sql = sql.replace("terms_json, ", "NULL AS terms_json, ")
        .replace("FROM license_pass_pool", "FROM (SELECT p.*, c.widget_id FROM license_pass_pool p LEFT JOIN license_pass_configs c ON c.tenant_id = p.tenant_id)");
    }
    return db.prepare(sql);
  }
  // The Worker Secret is validated here and, when present, feeds exactly one
  // purpose-derived key: the `lease_code` column is the only encrypted value in
  // these four tables. A missing key is not an error at construction, because a
  // store that only reads non-credential columns is still usable; it is an error
  // the moment a lease code has to be sealed or opened, which is what keeps a
  // credential from reaching the database in the clear.
  let rawKey = null;
  if (storageKey !== undefined && storageKey !== null) {
    // The Secret string, or the rotation keyring built from it and
    // NODEHUB_STORAGE_KEY_NEXT; nothing else is key material here.
    if (typeof storageKey !== "string" && !isStorageKeyring(storageKey)) throw invalid();
    // `parseStorageKey` is the one validator for the Worker Secret format, and
    // its own code is reported as this store's storage code so a caller can
    // branch on one value for every malformed option this factory refuses.
    try {
      rawKey = parseStorageKey(storageKey);
    } catch {
      throw invalid();
    }
    if (!isStorageKeyring(rawKey) && (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32)) throw invalid();
  }

  // One derivation per instance, memoized as a promise so concurrent first uses
  // share it: the key is a purpose label's worth of HKDF, not per-row work.
  let derivedKeyPromise = null;
  function leaseCodeKey() {
    if (!rawKey) return null;
    if (!derivedKeyPromise) derivedKeyPromise = deriveStorageKey(rawKey, "license-pass");
    return derivedKeyPromise;
  }

  let admissionKey;
  async function consumeReadyAdmission({ tenantId, widgetId, clientKey, nowAt, verifiedDemand = false } = {}) {
    if (!rawKey) throw invalid();
    const tenant = assertPattern(tenantId, TENANT_ID), widget = assertPattern(widgetId, WIDGET_ID);
    if (!Number.isSafeInteger(nowAt) || nowAt < 1 || typeof clientKey !== 'string' || clientKey.length > 256) throw invalid();
    admissionKey ??= deriveHmacKey(rawKey, 'license-pass-ready-admission-v1');
    const hash = async value => {
      const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', await admissionKey, new TextEncoder().encode(value)));
      return [...bytes].map(byte => byte.toString(16).padStart(2, '0')).join('');
    };
    const [client, aggregate] = await Promise.all([hash(`${tenant}:${widget}:${verifiedDemand ? 'relay' : 'visitor'}:${clientKey}`), hash(`${tenant}:${widget}:all`)]);
    const windows = [[client, 10_000, verifiedDemand ? 64 : 2], [client, 60_000, verifiedDemand ? 120 : 6], [aggregate, 60_000, 500]];
    const result = await db.batch([
      db.prepare('DELETE FROM license_pass_ready_admission WHERE expires_at <= ?').bind(nowAt),
      ...windows.map(([subject, duration, maximum]) => {
        const start = Math.floor(nowAt / duration) * duration;
        return db.prepare(`INSERT INTO license_pass_ready_admission (tenant_id,widget_id,subject_hash,window_ms,window_started_at,attempt_count,expires_at)
          VALUES (?,?,?,?,?,1,?) ON CONFLICT (tenant_id,widget_id,subject_hash,window_ms,window_started_at)
          DO UPDATE SET attempt_count=MIN(license_pass_ready_admission.attempt_count+1,?) RETURNING attempt_count`).bind(tenant, widget, subject, duration, start, start + duration, maximum + 1);
      }),
    ]);
    return windows.every(([, , maximum], index) => {
      const count = rowsOf(result[index + 1])[0]?.attempt_count;
      return Number.isSafeInteger(count) && count > 0 && count <= maximum;
    });
  }

  async function consumeReadyProofBudget({ tenantId, widgetId, clientKey, nowAt } = {}) {
    if (!rawKey || !Number.isSafeInteger(nowAt) || nowAt < 1 || typeof clientKey !== 'string' || clientKey.length > 256) throw invalid();
    const tenant = assertPattern(tenantId, TENANT_ID), widget = assertPattern(widgetId, WIDGET_ID);
    admissionKey ??= deriveHmacKey(rawKey, 'license-pass-ready-admission-v1');
    const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', await admissionKey, new TextEncoder().encode(`${tenant}:${widget}:proof-client:${clientKey}`)));
    const hash = [...bytes].map(byte => byte.toString(16).padStart(2,'0')).join('');
    // Unverified traffic can consume only its own network quota. Charge the
    // shared widget admission ceiling separately, after successful proof.
    const windows = [[10_000,64],[60_000,120]];
    const result = await db.batch([
      db.prepare('DELETE FROM license_pass_ready_admission WHERE expires_at<=?').bind(nowAt),
      ...windows.map(([duration,maximum])=>{
        const start = Math.floor(nowAt / duration) * duration;
        return db.prepare(`INSERT INTO license_pass_ready_admission (tenant_id,widget_id,subject_hash,window_ms,window_started_at,attempt_count,expires_at)
          VALUES (?,?,?,?,?,1,?) ON CONFLICT (tenant_id,widget_id,subject_hash,window_ms,window_started_at)
          DO UPDATE SET attempt_count=MIN(license_pass_ready_admission.attempt_count+1,?) RETURNING attempt_count`).bind(tenant,widget,hash,duration,start,start+duration,maximum+1);
      }),
    ]);
    return windows.every(([,maximum],index)=>{
      const count = rowsOf(result[index+1])[0]?.attempt_count;
      return Number.isSafeInteger(count) && count > 0 && count <= maximum;
    });
  }

  /**
   * Open one stored `lease_code`, or return `null` when the column is NULL
   * (a `reserved` reservation has no code yet).
   *
   * Fail closed both ways. With no derived key the envelope cannot be opened, so
   * the read raises this store's storage code rather than handing the envelope
   * back as if it were a code. With a key, a value that will not open - a
   * ciphertext moved to another reservation or tenant, a truncated row, a
   * different Secret - raises `STORAGE_DECRYPT_FAILED` from `openString`, which
   * is deliberately not swallowed: an integrity failure has to be distinguishable
   * from a row that simply has no code.
   */
  async function decryptReservationLeaseCode(tenantId, reservationId, stored) {
    if (stored === null || stored === undefined) return null;
    if (typeof stored !== "string" || stored.length === 0) throw invalid();
    const keyPromise = leaseCodeKey();
    if (!keyPromise) throw invalid();
    const key = await keyPromise;
    return assertPattern(await openString(key, stored, leaseCodeAad(tenantId, reservationId)), LEASE_CODE);
  }

  /**
   * Seal one lease code for its row, under the same additional data the opener
   * uses. Fail closed: with no derived key the credential cannot be protected,
   * so the write raises this store's storage code rather than falling back to
   * plaintext, which is the one outcome the encryption rule does not allow.
   */
  async function encryptReservationLeaseCode(tenantId, reservationId, plaintext) {
    const keyPromise = leaseCodeKey();
    if (!keyPromise) throw invalid();
    const key = await keyPromise;
    return sealString(key, assertPattern(plaintext, LEASE_CODE), leaseCodeAad(tenantId, reservationId));
  }

  /** One row, with its lease code opened, or `null` when nothing matched. */
  async function readOneReservation(row) {
    return row ? reservationRow(row, decryptReservationLeaseCode) : null;
  }

  /** The same mapping for a result set, so every row is opened consistently. */
  async function readManyReservations(result) {
    return Promise.all(rowsOf(result).map((row) => reservationRow(row, decryptReservationLeaseCode)));
  }

  async function selectConfig(statement, value) {
    const row = await db.prepare(statement).bind(value).first();
    return row ? configRow(row) : null;
  }

  // A positive probe is sticky: production columns are only added, and every
  // later read in this isolate was repeating seven PRAGMA round trips before
  // the real statement. A negative probe is not cached, so a migration that
  // lands in the same isolate is still observed.
  let walletSchemaMemo = null;
  async function walletSchemaAvailable() {
    if (walletSchemaMemo) {
      const known = await walletSchemaMemo;
      if (known === true) return true;
    }
    const probe = probeWalletSchema();
    walletSchemaMemo = probe;
    try {
      const known = await probe;
      if (known !== true) walletSchemaMemo = null;
      return known;
    } catch (error) {
      walletSchemaMemo = null;
      throw error;
    }
  }
  async function probeWalletSchema() {
    let definitions; let pool; let reservations; let jobs; let allocations; let snapshots; let facts;
    try {
      [definitions, pool, reservations, jobs, allocations, snapshots, facts] = await Promise.all([
        db.prepare("PRAGMA table_info(license_pass_definitions)").all(),
        db.prepare("PRAGMA table_info(license_pass_pool)").all(),
        db.prepare("PRAGMA table_info(license_pass_reservations)").all(),
        db.prepare("PRAGMA table_info(license_pass_jobs)").all(),
        db.prepare("PRAGMA table_info(license_pass_allocations)").all(),
        db.prepare("PRAGMA table_info(license_pass_inventory_snapshots)").all(),
        db.prepare("PRAGMA table_info(license_pass_wallet_pool_facts)").all(),
      ]);
    } catch (error) {
      // Tiny injected stores used only to assert that a failing batch is
      // propagated may not expose schema introspection. They can exercise the
      // legacy/base statement path; real D1 exposes PRAGMA and all() normally.
      if (/\.all is not a function/.test(String(error?.message))) return false;
      throw error;
    }
    const has = (result, names) => {
      const fields = new Set(rowsOf(result).map(row => row.name));
      return names.every(name => fields.has(name));
    };
    return has(definitions, ["owner_subject_id", "owner_wallet_address", "scalable_mode", "explicit_opt_in", "inventory_limit", "group_overrides_json", "inventory_revision"])
      && has(pool, ["owner_subject_id", "owner_wallet_address", "selected_group_id"])
      && has(reservations, ["owner_subject_id", "owner_wallet_address", "selected_group_id", "scalable_mode", "config_revision", "inventory_revision"])
      && has(jobs, ["owner_subject_id", "owner_wallet_address"])
      && has(allocations, ["owner_subject_id", "owner_wallet_address"])
      && has(snapshots, ["tenant_id", "widget_id", "snapshot_id", "owner_subject_id", "owner_wallet_address", "config_revision", "state", "refreshed_at", "updated_at"])
      && has(facts, ["tenant_id", "widget_id", "license_id", "owner_subject_id", "owner_wallet_address", "selected_group_id", "terms_json", "config_revision", "snapshot_id", "updated_at"]);
  }

  let readySchemaMemo = false;
  async function readyLeaseSchemaAvailable() {
    if (readySchemaMemo === true) return true;
    try {
      const [definitions, table] = await Promise.all([
        db.prepare("PRAGMA table_info(license_pass_definitions)").all(),
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'license_pass_ready_leases'").all(),
      ]);
      const fields = new Set(rowsOf(definitions).map(row => row.name));
      const ready = fields.has("ready_lease_limit") && rowsOf(table).length === 1;
      if (ready) readySchemaMemo = true;
      return ready;
    } catch (error) {
      if (/\.all is not a function/.test(String(error?.message))) return false;
      throw error;
    }
  }

  let readyCreateCooldownMemo = false;
  async function readyCreateCooldownSchemaAvailable() {
    if (readyCreateCooldownMemo === true) return true;
    try {
      const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'license_pass_ready_create_cooldown'").all();
      const ready = rowsOf(table).length === 1;
      if (ready) readyCreateCooldownMemo = true;
      return ready;
    } catch (error) {
      if (/\.all is not a function/.test(String(error?.message))) return false;
      throw error;
    }
  }

  let walletLeaseObservationMemo = false;
  async function walletLeaseObservationSchemaAvailable() {
    if (walletLeaseObservationMemo === true) return true;
    try {
      const facts = await db.prepare("PRAGMA table_info(license_pass_wallet_pool_facts)").all();
      const ready = rowsOf(facts).some(row => row.name === "observed_lease_end_at");
      if (ready) walletLeaseObservationMemo = true;
      return ready;
    } catch (error) {
      if (/\.all is not a function/.test(String(error?.message))) return false;
      throw error;
    }
  }

  async function putReadyCreateCooldown({ tenantId, licenseId, cooldownUntil, reasonCode, updatedAt } = {}) {
    if (!(await readyCreateCooldownSchemaAvailable())) return false;
    const tenant = assertPattern(tenantId, TENANT_ID);
    const license = assertPattern(licenseId, LICENSE_ID);
    const until = stamp(cooldownUntil);
    const at = stamp(updatedAt);
    const reason = assertPattern(reasonCode, /^[A-Z0-9_]{1,80}$/, "LICENSE_PASS_STORAGE_INVALID", 503);
    return changesOf(await db.prepare(`INSERT INTO license_pass_ready_create_cooldown (tenant_id, license_id, cooldown_until, reason_code, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, license_id) DO UPDATE SET cooldown_until = excluded.cooldown_until, reason_code = excluded.reason_code, updated_at = excluded.updated_at`).bind(tenant, license, until, reason, at).run()) === 1;
  }

  async function sealReadyLeaseCode(tenantId, entryId, plaintext) {
    const keyPromise = leaseCodeKey();
    if (!keyPromise) throw invalid();
    return sealString(await keyPromise, assertPattern(plaintext, LEASE_CODE), readyLeaseAad(tenantId, entryId));
  }

  async function openReadyLeaseCode(tenantId, entryId, stored) {
    const keyPromise = leaseCodeKey();
    if (!keyPromise) throw invalid();
    return assertPattern(await openString(await keyPromise, stored, readyLeaseAad(tenantId, entryId)), LEASE_CODE);
  }

  let readyOperationsMemo = false;
  async function readyOperationSchemaAvailable() {
    if (readyOperationsMemo) return true;
    const result = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'license_pass_ready_operations'").all();
    readyOperationsMemo = rowsOf(result).length === 1;
    return readyOperationsMemo;
  }

  async function reserveReadyLeaseOperation({ operationId, tenantId, widgetId, entryId, licenseId, configRevision, terms, createdAt, expiresAt } = {}) {
    if (!await readyOperationSchemaAvailable()) return null;
    const id = assertPattern(operationId, ENTRY_ID), tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID), entry = assertPattern(entryId, ENTRY_ID), license = assertPattern(licenseId, LICENSE_ID);
    const revision = integer(configRevision, 1, Number.MAX_SAFE_INTEGER), at = stamp(createdAt), expires = stamp(expiresAt);
    const snapshot = validatedPassTerms(terms), since = new Date(Date.parse(at) - 60_000).toISOString();
    // The rate token, candidate fence, and ready+in-flight capacity check are
    // one database write. Failed provider attempts consume the same token as
    // successful ones. Pre-upgrade recent stock is counted conservatively.
    const result = await db.prepare(`INSERT INTO license_pass_ready_operations
      (operation_id,tenant_id,widget_id,entry_id,license_id,config_revision,selected_group_id,terms_json,state,reason_code,created_at,expires_at,updated_at)
      SELECT ?,p.tenant_id,p.widget_id,p.entry_id,p.license_id,d.revision,p.selected_group_id,?,'reserved',NULL,?,?,?
      FROM license_pass_pool p JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
      WHERE p.tenant_id=? AND p.widget_id=? AND p.entry_id=? AND p.license_id=? AND p.state='available' AND p.reservation_id IS NULL AND p.lease_state='not_leased'
        AND d.state='open' AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.revision=? AND d.ready_lease_limit>0
        AND p.owner_subject_id=d.owner_subject_id AND p.owner_wallet_address=d.owner_wallet_address
        AND (d.pass_expires_at IS NULL OR d.pass_expires_at>?)
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_operations op WHERE op.tenant_id=p.tenant_id AND op.license_id=p.license_id AND op.state IN ('reserved','creating','uncertain'))
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id=p.tenant_id AND r.license_id=p.license_id AND r.state='ready')
        AND NOT EXISTS (SELECT 1 FROM license_pass_reservations q JOIN license_pass_allocations a ON a.tenant_id=q.tenant_id AND a.reservation_id=q.reservation_id WHERE q.tenant_id=p.tenant_id AND q.license_id=p.license_id AND a.state IN ('reserved','issued','ambiguous'))
        AND (SELECT COUNT(*) FROM license_pass_ready_operations op WHERE op.created_at>=?)
          +(SELECT COUNT(*) FROM license_pass_ready_leases r WHERE r.created_at>=? AND NOT EXISTS (SELECT 1 FROM license_pass_ready_operations op WHERE op.tenant_id=r.tenant_id AND op.license_id=r.license_id AND op.created_at>=?)) < 4
        AND (SELECT COUNT(*) FROM license_pass_ready_leases r JOIN license_pass_pool rp ON rp.tenant_id=r.tenant_id AND rp.entry_id=r.entry_id WHERE r.tenant_id=p.tenant_id AND r.widget_id=p.widget_id AND r.state='ready' AND rp.state='available')
          +(SELECT COUNT(*) FROM license_pass_ready_operations op WHERE op.tenant_id=p.tenant_id AND op.widget_id=p.widget_id AND op.state IN ('reserved','creating','uncertain')) < d.ready_lease_limit
      RETURNING operation_id,selected_group_id`).bind(id, JSON.stringify(snapshot), at, expires, at, tenant, widget, entry, license, revision, at, since, since, since).all();
    return rowsOf(result).length ? { operationId: id, tenantId: tenant, widgetId: widget, entryId: entry, licenseId: license, configRevision: revision, terms: snapshot, state: "reserved", createdAt: at, expiresAt: expires } : null;
  }

  async function beginReadyLeaseCreate({ tenantId, operationId, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_ready_operations SET state='creating',updated_at=?
      WHERE tenant_id=? AND operation_id=? AND state='reserved' AND expires_at>?
        AND EXISTS (SELECT 1 FROM license_pass_pool p JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
          WHERE p.tenant_id=license_pass_ready_operations.tenant_id AND p.widget_id=license_pass_ready_operations.widget_id AND p.entry_id=license_pass_ready_operations.entry_id AND p.state='available' AND p.reservation_id IS NULL
            AND d.state='open' AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.revision=license_pass_ready_operations.config_revision
            AND p.owner_subject_id=d.owner_subject_id AND p.owner_wallet_address=d.owner_wallet_address
            AND (d.pass_expires_at IS NULL OR d.pass_expires_at>?))`).bind(at, assertPattern(tenantId, TENANT_ID), assertPattern(operationId, ENTRY_ID), at, at).run()) === 1;
  }

  let bulkSchemaMemo = false;
  async function bulkReadySchemaAvailable() {
    if (bulkSchemaMemo) return true;
    const fields = rowsOf(await db.prepare('PRAGMA table_info(license_pass_ready_operations)').all()).map(row => row.name);
    bulkSchemaMemo = ['batch_id','batch_size','egress_at','provider_outcome','provider_error_code','response_code_hmac'].every(name => fields.includes(name));
    return bulkSchemaMemo;
  }

  async function tagReadyLeaseBatch({ tenantId, operationId, batchId, batchSize } = {}) {
    if (!await bulkReadySchemaAvailable()) throw new ProviderError('LICENSE_PASS_BULK_SCHEMA_REQUIRED', 503);
    return changesOf(await db.prepare(`UPDATE license_pass_ready_operations SET batch_id=?,batch_size=?,provider_outcome='unknown'
      WHERE tenant_id=? AND operation_id=? AND state='reserved' AND batch_id IS NULL`)
      .bind(assertPattern(batchId, ENTRY_ID), integer(batchSize,1,3), assertPattern(tenantId,TENANT_ID), assertPattern(operationId,ENTRY_ID)).run()) === 1;
  }

  async function beginReadyLeaseBatch({ tenantId, batchId, operationIds, updatedAt } = {}) {
    if (!await bulkReadySchemaAvailable()) throw new ProviderError('LICENSE_PASS_BULK_SCHEMA_REQUIRED', 503);
    if (!Array.isArray(operationIds) || !operationIds.length || operationIds.length > 3 || new Set(operationIds).size !== operationIds.length) throw invalid();
    const ids = JSON.stringify(operationIds.map(id => assertPattern(id,ENTRY_ID)));
    const tenant = assertPattern(tenantId,TENANT_ID), batch = assertPattern(batchId,ENTRY_ID), at = stamp(updatedAt);
    const since = new Date(Date.parse(at)-60_000).toISOString(), expires = new Date(Date.parse(at)+5*60_000).toISOString();
    // Materialize before updating: all members pass their fences, or none
    // transition. The shared creating-row check serializes bulk egress across
    // isolates; per-license reserve still owns capacity and the 4/min budget.
    const result = await db.prepare(`WITH eligible AS MATERIALIZED (
      SELECT op.operation_id FROM license_pass_ready_operations op
      JOIN license_pass_pool p ON p.tenant_id=op.tenant_id AND p.entry_id=op.entry_id AND p.license_id=op.license_id
      JOIN license_pass_definitions d ON d.tenant_id=p.tenant_id AND d.widget_id=p.widget_id
      WHERE op.tenant_id=? AND op.batch_id=? AND op.operation_id IN (SELECT value FROM json_each(?))
        AND op.batch_size=? AND op.state='reserved' AND op.expires_at>?
        AND p.state='available' AND p.reservation_id IS NULL AND p.lease_state='not_leased'
        AND d.state='open' AND d.scalable_mode=1 AND d.explicit_opt_in=1 AND d.revision=op.config_revision
        AND p.owner_subject_id=d.owner_subject_id AND p.owner_wallet_address=d.owner_wallet_address
        AND (d.pass_expires_at IS NULL OR d.pass_expires_at>?)
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_create_cooldown cd WHERE cd.tenant_id=p.tenant_id AND cd.license_id=p.license_id AND cd.cooldown_until>?)
    ), permitted AS MATERIALIZED (
      SELECT operation_id FROM eligible WHERE (SELECT COUNT(*) FROM eligible)=?
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_operations other WHERE other.state='creating' AND other.expires_at>?)
        AND (SELECT COUNT(*) FROM license_pass_ready_operations recent
          WHERE recent.egress_at>=? OR (recent.batch_id IS NULL AND recent.created_at>=?))
          +(SELECT COUNT(*) FROM license_pass_ready_leases r WHERE r.created_at>=?
            AND NOT EXISTS (SELECT 1 FROM license_pass_ready_operations op WHERE op.tenant_id=r.tenant_id AND op.license_id=r.license_id)) + ? <= 4
    ) UPDATE license_pass_ready_operations SET state='creating',egress_at=?,updated_at=?,expires_at=?
      WHERE operation_id IN (SELECT operation_id FROM permitted) RETURNING operation_id`)
      .bind(tenant,batch,ids,operationIds.length,at,at,at,operationIds.length,at,since,since,since,operationIds.length,at,at,expires).all();
    return rowsOf(result).length === operationIds.length;
  }

  let bulkResponseKey;
  async function bulkResponseFingerprint(tenantId, operationId, leaseCode) {
    if (!rawKey) throw invalid();
    bulkResponseKey ??= deriveHmacKey(rawKey,'license-pass-bulk-response-v1');
    const input = JSON.stringify([assertPattern(tenantId,TENANT_ID),assertPattern(operationId,ENTRY_ID),assertPattern(leaseCode,LEASE_CODE)]);
    const bytes = new Uint8Array(await crypto.subtle.sign('HMAC',await bulkResponseKey,new TextEncoder().encode(input)));
    return [...bytes].map(byte => byte.toString(16).padStart(2,'0')).join('');
  }

  async function noteReadyLeaseBatchResult({ tenantId, operationId, outcome, leaseCode = null, reasonCode = null } = {}) {
    if (!await bulkReadySchemaAvailable() || !['success','error','missing','unknown'].includes(outcome)) throw invalid();
    const fingerprint = outcome === 'success' ? await bulkResponseFingerprint(tenantId,operationId,leaseCode) : null;
    return changesOf(await db.prepare(`UPDATE license_pass_ready_operations SET provider_outcome=?,provider_error_code=?,response_code_hmac=?
      WHERE tenant_id=? AND operation_id=? AND batch_id IS NOT NULL AND state='creating' AND response_code_hmac IS NULL`)
      .bind(outcome,maybeText(reasonCode,/^[A-Z0-9_]{1,80}$/),fingerprint,assertPattern(tenantId,TENANT_ID),assertPattern(operationId,ENTRY_ID)).run()) === 1;
  }

  async function matchesReadyLeaseBatchResponse({ operation, leaseCode } = {}) {
    if (operation?.providerOutcome !== 'success' || typeof operation.responseCodeHmac !== 'string') return false;
    return await bulkResponseFingerprint(operation.tenantId,operation.operationId,leaseCode) === operation.responseCodeHmac;
  }

  async function noteReadyLeaseObservation({ tenantId, widgetId, licenseId, configRevision, leaseEndAt, checkedAt } = {}) {
    if (!await readyOperationSchemaAvailable()) return false;
    return changesOf(await db.prepare(`UPDATE license_pass_wallet_pool_facts SET observed_lease_end_at=?,observed_lease_checked_at=?
      WHERE tenant_id=? AND widget_id=? AND license_id=?
        AND EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id=license_pass_wallet_pool_facts.tenant_id AND d.widget_id=license_pass_wallet_pool_facts.widget_id AND d.revision=? AND d.inventory_revision=license_pass_wallet_pool_facts.config_revision)`).bind(maybeStamp(leaseEndAt), stamp(checkedAt), assertPattern(tenantId, TENANT_ID), assertPattern(widgetId, WIDGET_ID), assertPattern(licenseId, LICENSE_ID), integer(configRevision, 1, Number.MAX_SAFE_INTEGER)).run()) === 1;
  }

  async function updateReadyLeaseOperation({ tenantId, operationId, state, reasonCode = null, updatedAt } = {}) {
    if (!["ready", "failed_safe", "rejected", "uncertain"].includes(state)) throw invalid();
    const from = state === "failed_safe" ? "state='reserved'" : state === "rejected" ? "state IN ('reserved','creating')" : "state IN ('creating','uncertain')";
    return changesOf(await db.prepare(`UPDATE license_pass_ready_operations SET state=?,reason_code=?,updated_at=? WHERE tenant_id=? AND operation_id=? AND ${from}`).bind(state, maybeText(reasonCode, /^[A-Z0-9_]{1,80}$/), stamp(updatedAt), assertPattern(tenantId, TENANT_ID), assertPattern(operationId, ENTRY_ID)).run()) === 1;
  }

  async function listReadyLeaseOperations({ tenantId, widgetId, nowAt, limit = 4 } = {}) {
    if (!await readyOperationSchemaAvailable()) return [];
    const tenant = assertPattern(tenantId, TENANT_ID), widget = assertPattern(widgetId, WIDGET_ID), at = stamp(nowAt);
    // Only a reservation that never reached CREATE may be safely released by
    // time. A dispatched/uncertain operation stays excluded until readback.
    await db.prepare("UPDATE license_pass_ready_operations SET state='failed_safe',reason_code='RESERVATION_EXPIRED',updated_at=? WHERE tenant_id=? AND widget_id=? AND state='reserved' AND expires_at<=?").bind(at, tenant, widget, at).run();
    const retryBefore = new Date(Date.parse(at) - 60_000).toISOString();
    const bulk = await bulkReadySchemaAvailable();
    if (bulk) await db.prepare(`UPDATE license_pass_ready_operations SET state='uncertain',reason_code='BULK_RESPONSE_UNRECORDED',updated_at=?
      WHERE tenant_id=? AND widget_id=? AND batch_id IS NOT NULL AND state='creating' AND expires_at<=?
        AND (provider_outcome<>'success' OR response_code_hmac IS NULL)`).bind(at,tenant,widget,at).run();
    // Unrecorded/missing responses need owner investigation, not a permanent
    // loop of provider reads that cannot establish the original response code.
    const knownResponse = bulk ? "AND (batch_id IS NULL OR (provider_outcome='success' AND response_code_hmac IS NOT NULL))" : '';
    const result = await db.prepare(`SELECT * FROM license_pass_ready_operations WHERE tenant_id=? AND widget_id=?
      AND ((state='uncertain' AND updated_at<=?) OR (state='creating' AND expires_at<=?)) ${knownResponse}
      ORDER BY updated_at,operation_id LIMIT ?`).bind(tenant, widget, retryBefore, at, assertLimit(limit)).all();
    return rowsOf(result).map(row => ({ operationId: assertPattern(row.operation_id, ENTRY_ID), tenantId: tenant, widgetId: widget, entryId: assertPattern(row.entry_id, ENTRY_ID), licenseId: assertPattern(row.license_id, LICENSE_ID), configRevision: integer(row.config_revision, 1, Number.MAX_SAFE_INTEGER), selectedGroupId: row.selected_group_id == null ? null : assertPattern(row.selected_group_id, GROUP_ID), terms: validatedPassTerms(JSON.parse(row.terms_json)), state: row.state, reasonCode: maybeText(row.reason_code, /^[A-Z0-9_]{1,80}$/), createdAt:stamp(row.created_at), batchId:row.batch_id ?? null, egressAt:row.egress_at ?? null, providerOutcome:row.provider_outcome ?? null, responseCodeHmac:row.response_code_hmac ?? null, updatedAt: stamp(row.updated_at) }));
  }

  async function claimReadyLeaseRecovery({ tenantId, operationId, expectedUpdatedAt, updatedAt, expiresAt } = {}) {
    const at = stamp(updatedAt), retryBefore = new Date(Date.parse(at) - 60_000).toISOString();
    return changesOf(await db.prepare(`UPDATE license_pass_ready_operations SET state='creating',updated_at=?,expires_at=?
      WHERE tenant_id=? AND operation_id=? AND updated_at=? AND ((state='uncertain' AND updated_at<=?) OR (state='creating' AND expires_at<=?))`).bind(at, stamp(expiresAt), assertPattern(tenantId, TENANT_ID), assertPattern(operationId, ENTRY_ID), stamp(expectedUpdatedAt), retryBefore, at).run()) === 1;
  }

  async function settleReadyOperationFromStock({ tenantId, operationId, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_ready_operations SET state='ready',reason_code=NULL,updated_at=?
      WHERE tenant_id=? AND operation_id=? AND state IN ('creating','uncertain')
        AND EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id=license_pass_ready_operations.tenant_id AND r.entry_id=license_pass_ready_operations.entry_id AND r.state IN ('ready','claimed') AND r.verified_at>=license_pass_ready_operations.created_at AND r.lease_end_at>?)`).bind(at, assertPattern(tenantId, TENANT_ID), assertPattern(operationId, ENTRY_ID), at).run()) === 1;
  }

  async function signalReadyLeaseJob({ tenantId, widgetId, jobId, nowAt } = {}) {
    if (!await readyOperationSchemaAvailable()) return null;
    const at = stamp(nowAt), timestamp = Date.parse(at);
    const result = await db.prepare(`INSERT INTO license_pass_ready_jobs (job_id,tenant_id,widget_id,generation,state,lease_until,updated_at)
      VALUES (?,?,?,1,'queued',?,?) ON CONFLICT (tenant_id,widget_id) DO UPDATE SET
        generation=license_pass_ready_jobs.generation+1,state='queued',lease_until=excluded.lease_until,updated_at=excluded.updated_at
      WHERE license_pass_ready_jobs.state='idle' OR license_pass_ready_jobs.lease_until<=?
      RETURNING job_id,generation`).bind(assertPattern(jobId, ENTRY_ID), assertPattern(tenantId, TENANT_ID), assertPattern(widgetId, WIDGET_ID), timestamp + 5 * 60_000, at, timestamp).all();
    return rowsOf(result)[0] ?? null;
  }

  async function readReadyLeaseJob(jobId) {
    if (!await readyOperationSchemaAvailable()) return null;
    const row = await db.prepare('SELECT * FROM license_pass_ready_jobs WHERE job_id=?').bind(assertPattern(jobId, ENTRY_ID)).first();
    if (!row) return null;
    return { jobId: assertPattern(row.job_id, ENTRY_ID), tenantId: assertPattern(row.tenant_id, TENANT_ID), widgetId: assertPattern(row.widget_id, WIDGET_ID), generation: integer(row.generation, 1, Number.MAX_SAFE_INTEGER), state: row.state, leaseUntil: row.lease_until };
  }

  async function claimReadyLeaseJob({ jobId, generation, nowAt } = {}) {
    const at = stamp(nowAt), timestamp = Date.parse(at);
    return changesOf(await db.prepare(`UPDATE license_pass_ready_jobs SET state='running',lease_until=?,updated_at=?
      WHERE job_id=? AND generation=? AND (state='queued' OR (state='running' AND lease_until<=?))`).bind(timestamp + 5 * 60_000, at, assertPattern(jobId, ENTRY_ID), integer(generation, 1, Number.MAX_SAFE_INTEGER), timestamp).run()) === 1;
  }

  async function completeReadyLeaseJob({ jobId, generation, nowAt, repeat } = {}) {
    const at = stamp(nowAt);
    const rows = rowsOf(await db.prepare(`UPDATE license_pass_ready_jobs SET state=?,generation=generation+1,lease_until=?,updated_at=?
      WHERE job_id=? AND generation=? AND state='running' RETURNING job_id,generation`).bind(repeat ? 'queued' : 'idle', repeat ? Date.parse(at) + 5 * 60_000 : 0, at, assertPattern(jobId, ENTRY_ID), integer(generation, 1, Number.MAX_SAFE_INTEGER)).all());
    return rows[0] ?? null;
  }

  async function handoffReadyLeaseJob({ jobId, generation, nowAt } = {}) {
    const at = stamp(nowAt);
    return changesOf(await db.prepare("UPDATE license_pass_ready_jobs SET lease_until=?, updated_at=? WHERE job_id=? AND generation=? AND state='queued'").bind(Date.parse(at), at, assertPattern(jobId, ENTRY_ID), integer(generation, 1, Number.MAX_SAFE_INTEGER)).run()) === 1;
  }

  let overlapSchema = false;
  async function overlapSchemaAvailable() {
    if (!overlapSchema) {
      const index = await db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'license_pass_definitions_secondary_token'").first();
      overlapSchema = Boolean(index);
    }
    return overlapSchema;
  }

  function definitionRow(row) {
    let groupOverrides;
    try { groupOverrides = row.group_overrides_json === undefined ? [] : JSON.parse(row.group_overrides_json); } catch { throw invalid(); }
    const walletPolicy = normalizeWalletInventoryPolicy({
      scalableMode: row.scalable_mode === 1 || row.scalable_mode === true,
      explicitOptIn: row.explicit_opt_in === 1 || row.explicit_opt_in === true,
      inventoryLimit: row.inventory_limit ?? 1000,
      readyLeaseLimit: row.ready_lease_limit ?? 0,
      groupOverrides,
      ownerSubjectId: row.owner_subject_id ?? null,
      ownerWalletAddress: row.owner_wallet_address ?? null,
    });
    return { ...configRow(row),
      secondaryTokenHash: maybeText(row.secondary_token_hash, HEX_64),
      secondaryTokenIssuedAt: maybeStamp(row.secondary_token_issued_at),
      ...normalizePassPolicy({ hardLimit: row.hard_limit, allowedOrigins: JSON.parse(row.allowed_origins), passExpiresAt: row.pass_expires_at }), ...walletPolicy, inventoryRevision: row.inventory_revision ?? 1, revision: row.revision, legacy: row.legacy === 1 };
  }
  async function listDefinitions(tenantId) {
    assertPattern(tenantId, TENANT_ID);
    if (await legacyFrozenSchema()) return [];
    const result = await db.prepare("SELECT * FROM license_pass_definitions WHERE tenant_id = ? ORDER BY legacy DESC, created_at, widget_id").bind(assertPattern(tenantId, TENANT_ID)).all();
    return rowsOf(result).map(definitionRow);
  }
  async function listOpenScalableWidgetDefinitions() {
    if (!(await walletSchemaAvailable())) return [];
    const result = await db.prepare("SELECT tenant_id, widget_id FROM license_pass_definitions WHERE state = 'open' AND scalable_mode = 1 AND explicit_opt_in = 1 AND hard_limit = 0 ORDER BY tenant_id, widget_id").all();
    return rowsOf(result).map(row => Object.freeze({ tenantId: row.tenant_id, widgetId: row.widget_id }));
  }
  async function writeDefinition(config, expectedRevision = 0, { expectedTokenHash } = {}) {
    const values = configValues(config);
    const tokenFence = expectedTokenHash === undefined ? "" : " AND token_hash IS ?";
    const tokenFenceValues = expectedTokenHash === undefined ? [] : [maybeText(expectedTokenHash, HEX_64)];
    const policy = normalizePassPolicy(config);
    const walletPolicy = normalizeWalletInventoryPolicy(config);
    const inventoryRevision = integer(config.inventoryRevision ?? 1, 1, Number.MAX_SAFE_INTEGER);
    if (walletPolicy.scalableMode && (!walletPolicy.ownerSubjectId || !walletPolicy.ownerWalletAddress)) throw invalid();
    validatedPassTerms(config);
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) throw invalid();
    const walletSchema = await walletSchemaAvailable();
    const readySchema = await readyLeaseSchemaAvailable();
    if (!walletSchema && walletPolicy.scalableMode) throw new Error("LICENSE_PASS_WALLET_SCHEMA_REQUIRED");
    const readyLimit = readySchema ? integer(walletPolicy.readyLeaseLimit ?? 0, 0, 1000) : null;
    const conflicting = config.tokenHash ? await db.prepare("SELECT widget_id FROM license_pass_configs WHERE token_hash = ? AND widget_id <> ?").bind(config.tokenHash, config.widgetId).first() : null;
    if (conflicting) throw invalid();
    if (expectedRevision > 0 && walletPolicy.scalableMode && await readyOperationSchemaAvailable()) {
      const before = await readConfigByWidget(config.widgetId);
      const withoutUpdatedAt = fields => fields.filter((_, index) => CONFIG_COLUMNS.split(', ')[index] !== 'updated_at');
      const { readyLeaseLimit: _limit, ...otherWalletPolicy } = walletPolicy;
      const { readyLeaseLimit: _beforeLimit, ...beforeWalletPolicy } = before ? normalizeWalletInventoryPolicy(before) : {};
      if (before?.tenantId === config.tenantId && before.revision === expectedRevision
        && (expectedTokenHash === undefined || before.tokenHash === expectedTokenHash)
        && JSON.stringify(withoutUpdatedAt(configValues(before))) === JSON.stringify(withoutUpdatedAt(values))
        && JSON.stringify(normalizePassPolicy(before)) === JSON.stringify(policy)
        && JSON.stringify(beforeWalletPolicy) === JSON.stringify(otherWalletPolicy)
        && before.inventoryRevision === inventoryRevision && before.legacy === config.legacy) {
        return writeReadyLeaseLimit({ tenantId:config.tenantId, widgetId:config.widgetId, readyLeaseLimit:readyLimit, expectedRevision, updatedAt:config.updatedAt });
      }
    }
    const fields = "hard_limit, allowed_origins, pass_expires_at, revision, legacy";
    const columns = CONFIG_COLUMNS.split(", ");
    let result;
    if (expectedRevision === 0) {
      const walletFields = walletSchema ? ", owner_subject_id, owner_wallet_address, scalable_mode, explicit_opt_in, inventory_limit, group_overrides_json, inventory_revision" : "";
      const walletValues = walletSchema ? [walletPolicy.ownerSubjectId, walletPolicy.ownerWalletAddress, walletPolicy.scalableMode ? 1 : 0, walletPolicy.explicitOptIn ? 1 : 0, walletPolicy.inventoryLimit, JSON.stringify(walletPolicy.groupOverrides), inventoryRevision] : [];
      const walletPlaceholders = walletSchema ? ", ?, ?, ?, ?, ?, ?, ?" : "";
      const readyFields = readyLimit === null ? "" : ", ready_lease_limit";
      const readyValues = readyLimit === null ? [] : [readyLimit];
      const readyPlaceholders = readyLimit === null ? "" : ", ?";
      result = await db.prepare(`INSERT INTO license_pass_definitions (${CONFIG_COLUMNS}, ${fields}${walletFields}${readyFields}) SELECT ${values.map(() => "?").join(",")}, ?,?,?,1,?${walletPlaceholders}${readyPlaceholders} WHERE (SELECT COUNT(*) FROM license_pass_definitions WHERE tenant_id = ?) < 20`).bind(...values, policy.hardLimit, JSON.stringify(policy.allowedOrigins), policy.passExpiresAt, config.legacy ? 1 : 0, ...walletValues, ...readyValues, config.tenantId).run();
    } else {
      const walletFields = walletSchema ? ", owner_subject_id = ?, owner_wallet_address = ?, scalable_mode = ?, explicit_opt_in = ?, inventory_limit = ?, group_overrides_json = ?, inventory_revision = ?" : "";
      const walletValues = walletSchema ? [walletPolicy.ownerSubjectId, walletPolicy.ownerWalletAddress, walletPolicy.scalableMode ? 1 : 0, walletPolicy.explicitOptIn ? 1 : 0, walletPolicy.inventoryLimit, JSON.stringify(walletPolicy.groupOverrides), inventoryRevision] : [];
      const readyFields = readyLimit === null ? "" : ", ready_lease_limit = ?";
      const readyValues = readyLimit === null ? [] : [readyLimit];
      const immutableOwner = walletSchema ? " AND (owner_subject_id IS NULL OR owner_subject_id = ?) AND (owner_wallet_address IS NULL OR owner_wallet_address = ?)" : "";
      result = await db.prepare(`UPDATE license_pass_definitions SET ${columns.slice(2).map(field => `${field} = ?`).join(",")}, hard_limit = ?, allowed_origins = ?, pass_expires_at = ?, revision = revision + 1${walletFields}${readyFields} WHERE tenant_id = ? AND widget_id = ? AND revision = ?${immutableOwner}${tokenFence}`).bind(...values.slice(2), policy.hardLimit, JSON.stringify(policy.allowedOrigins), policy.passExpiresAt, ...walletValues, ...readyValues, config.tenantId, config.widgetId, expectedRevision, ...(walletSchema ? [walletPolicy.ownerSubjectId, walletPolicy.ownerWalletAddress] : []), ...tokenFenceValues).run();
    }
    return changesOf(result) === 1;
  }

  async function writeWidgetCredentials(previous, next) {
    if (!await overlapSchemaAvailable()) throw new Error("LICENSE_PASS_OVERLAP_SCHEMA_REQUIRED");
    // Credential-only edits leave policy and inventory revisions intact so
    // in-flight reservations can settle. Check both credential slots on write.
    const result = await db.prepare(`UPDATE license_pass_definitions
      SET token_hash = ?, token_issued_at = ?, secondary_token_hash = ?, secondary_token_issued_at = ?, updated_at = ?
      WHERE tenant_id = ? AND widget_id = ? AND revision = ? AND token_hash = ? AND secondary_token_hash IS ?`)
      .bind(assertPattern(next.tokenHash, HEX_64), stamp(next.tokenIssuedAt),
        maybeText(next.secondaryTokenHash, HEX_64), maybeStamp(next.secondaryTokenIssuedAt), stamp(next.updatedAt),
        assertPattern(previous.tenantId, TENANT_ID), assertPattern(previous.widgetId, WIDGET_ID),
        integer(previous.revision, 1, Number.MAX_SAFE_INTEGER), assertPattern(previous.tokenHash, HEX_64),
        maybeText(previous.secondaryTokenHash, HEX_64)).run();
    return changesOf(result) === 1;
  }

  async function writeReadyLeaseLimit({ tenantId, widgetId, readyLeaseLimit, expectedRevision, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID), widget = assertPattern(widgetId, WIDGET_ID);
    const limit = integer(readyLeaseLimit, 0, 50), revision = integer(expectedRevision, 1, Number.MAX_SAFE_INTEGER);
    // This transaction changes only the preparation limit. Advance interrupted
    // stock claims with it, preserving the strict revision fence for all other
    // policy edits, the original claimant, inventory version and owner binding.
    const result = await db.batch([
      db.prepare(`UPDATE license_pass_reservations SET ready_settlement_revision=COALESCE(ready_settlement_revision,config_revision)+1
        WHERE tenant_id=? AND widget_id=? AND state='reserved' AND COALESCE(ready_settlement_revision,config_revision)=?
          AND EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id=license_pass_reservations.tenant_id
            AND r.reservation_id=license_pass_reservations.reservation_id AND r.entry_id=license_pass_reservations.entry_id AND r.state='claimed')
          AND EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id=license_pass_reservations.tenant_id
            AND d.widget_id=license_pass_reservations.widget_id AND d.scalable_mode=1 AND d.revision=?
            AND d.inventory_revision=license_pass_reservations.inventory_revision
            AND d.owner_subject_id=license_pass_reservations.owner_subject_id AND d.owner_wallet_address=license_pass_reservations.owner_wallet_address)`)
        .bind(tenant, widget, revision, revision),
      db.prepare(`UPDATE license_pass_definitions SET ready_lease_limit=?,revision=revision+1,updated_at=?
        WHERE tenant_id=? AND widget_id=? AND scalable_mode=1 AND revision=?`)
        .bind(limit, stamp(updatedAt), tenant, widget, revision),
    ]);
    return changesOf(result[1]) === 1;
  }
  async function countAdmissions(tenantId, widgetId) {
    const row = await db.prepare("SELECT COUNT(*) AS count FROM license_pass_reservations WHERE tenant_id = ? AND widget_id = ?").bind(assertPattern(tenantId, TENANT_ID), assertPattern(widgetId, WIDGET_ID)).first();
    return row.count;
  }
  async function addDefinitionPool(entries) {
    const walletSchema = await walletSchemaAvailable();
    const outcomes = [];
    for (const entry of entries) {
      const values = poolValues(entry);
      const widget = assertPattern(entry.widgetId, WIDGET_ID);
      if (entry.ownerSubjectId && !walletSchema) throw new Error("LICENSE_PASS_WALLET_SCHEMA_REQUIRED");
      const columns = walletSchema ? POOL_COLUMNS : POOL_COLUMNS_BASE;
      const insertValues = walletSchema ? values : values.slice(0, 10);
      await db.prepare(`INSERT INTO license_pass_pool (${columns}) SELECT ?, ${insertValues.map(() => "?").join(",")} WHERE EXISTS (SELECT 1 FROM license_pass_definitions WHERE tenant_id = ? AND widget_id = ?) ON CONFLICT (tenant_id,license_id) DO UPDATE SET alias = excluded.alias, lease_state = excluded.lease_state, widget_id = excluded.widget_id, state = 'available', updated_at = excluded.updated_at WHERE (license_pass_pool.widget_id = excluded.widget_id OR license_pass_pool.widget_id IS NULL) AND license_pass_pool.state IN ('available','disabled') AND NOT EXISTS (SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.reservation_id = r.reservation_id WHERE r.tenant_id = license_pass_pool.tenant_id AND r.license_id = license_pass_pool.license_id AND a.state IN ('ambiguous','issued'))`).bind(widget, ...insertValues, entry.tenantId, widget).run();
      const row = await db.prepare("SELECT entry_id,widget_id,state FROM license_pass_pool WHERE tenant_id = ? AND license_id = ?").bind(entry.tenantId, entry.licenseId).first();
      outcomes.push({ licenseId: entry.licenseId, entryId: row?.entry_id ?? null, outcome: row?.widget_id === widget && row.state === 'available' ? row.entry_id === entry.entryId ? 'inserted' : 'refreshed' : 'conflict' });
    }
    return outcomes;
  }

  async function readConfig(tenantId) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const rows = await listDefinitions(tenant);
    return rows.find(row => row.legacy) ?? rows[0] ?? selectConfig(CONFIG_SELECT_ONE, tenant);
  }

  async function readConfigByWidget(widgetId) {
    const id = assertPattern(widgetId, WIDGET_ID);
    if (await legacyFrozenSchema()) return selectConfig(CONFIG_SELECT_BY_WIDGET, id);
    const row = await db.prepare("SELECT * FROM license_pass_definitions WHERE widget_id = ?").bind(id).first();
    return row ? definitionRow(row) : selectConfig(CONFIG_SELECT_BY_WIDGET, id);
  }

  async function readConfigByTokenHash(tokenHash) {
    const hash = assertPattern(tokenHash, HEX_64);
    if (await legacyFrozenSchema()) return selectConfig(CONFIG_SELECT_BY_TOKEN, hash);
    const row = await db.prepare("SELECT * FROM license_pass_definitions WHERE token_hash = ?").bind(hash).first();
    if (row) return definitionRow(row);
    if (await overlapSchemaAvailable()) {
      const secondary = await db.prepare("SELECT * FROM license_pass_definitions WHERE secondary_token_hash = ?").bind(hash).first();
      if (secondary) return definitionRow(secondary);
    }
    const legacy = await selectConfig(CONFIG_SELECT_BY_TOKEN, hash);
    if (legacy && await db.prepare("SELECT 1 FROM license_pass_definitions WHERE widget_id = ?").bind(legacy.widgetId).first()) return null;
    return legacy;
  }

  async function writeConfig(config) {
    const values = configValues(config);
    await db.prepare(CONFIG_UPSERT).bind(...values).run();
    return undefined;
  }

  async function listPool(tenantId, { limit, widgetId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const result = widgetId ? await (await readStatement(`SELECT ${POOL_COLUMNS} FROM license_pass_pool WHERE tenant_id = ? AND widget_id = ? ORDER BY added_at, entry_id LIMIT ?`)).bind(tenant, assertPattern(widgetId, WIDGET_ID), assertLimit(limit)).all() : await (await readStatement(POOL_SELECT)).bind(tenant, assertLimit(limit)).all();
    return rowsOf(result).map(poolRow);
  }

  async function countPool(tenantId, { widgetId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const result = widgetId ? await (await readStatement("SELECT state, COUNT(*) AS count FROM license_pass_pool WHERE tenant_id = ? AND widget_id = ? GROUP BY state")).bind(tenant, assertPattern(widgetId, WIDGET_ID)).all() : await (await readStatement(POOL_COUNT)).bind(tenant).all();
    // Every absent state is a real zero, because the caller sums these.
    const counts = { available: 0, reserved: 0, assigned: 0, disabled: 0, total: 0 };
    for (const row of rowsOf(result)) {
      const state = assertState(row.state, POOL_STATES);
      const count = row.count;
      if (!Number.isSafeInteger(count) || count < 0) throw invalid();
      counts.total += count;
      if (state === "unavailable_already_leased") {
        if (count > 0) counts[state] = count;
      } else counts[state] = count;
    }
    return counts;
  }

  async function readWalletInventoryStatus({ tenantId, widgetId, ownerSubjectId, ownerWalletAddress, inventoryRevision, nowMs, maxAgeMs = 30_000 } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const owner = ownerBinding({ owner_subject_id: ownerSubjectId, owner_wallet_address: ownerWalletAddress });
    const revision = integer(inventoryRevision, 1, Number.MAX_SAFE_INTEGER);
    if (!owner.ownerSubjectId || !owner.ownerWalletAddress || !Number.isFinite(nowMs) || !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0) return { ready: false, refreshedAt: null };
    if (!await walletSchemaAvailable()) return { ready: false, refreshedAt: null };
    const row = await db.prepare(`SELECT s.state, s.refreshed_at
      FROM license_pass_inventory_snapshots s
      JOIN license_pass_definitions d ON d.tenant_id=s.tenant_id AND d.widget_id=s.widget_id
      WHERE s.tenant_id=? AND s.widget_id=? AND s.owner_subject_id=? AND s.owner_wallet_address=?
        AND s.config_revision=? AND d.owner_subject_id=? AND d.owner_wallet_address=?
        AND d.inventory_revision=? AND d.scalable_mode=1 AND d.explicit_opt_in=1
      LIMIT 1`).bind(tenant, widget, owner.ownerSubjectId, owner.ownerWalletAddress, revision,
      owner.ownerSubjectId, owner.ownerWalletAddress, revision).first();
    const refreshedMs = Date.parse(row?.refreshed_at ?? "");
    const fresh = Number.isFinite(refreshedMs) && nowMs >= refreshedMs && nowMs - refreshedMs <= maxAgeMs;
    return { ready: row?.state === "ready" && fresh, refreshedAt: fresh ? new Date(refreshedMs).toISOString() : null };
  }

  /**
   * Return the durable locks that intersect a provider-eligible candidate set.
   * Each statement expands up to 5,000 validated IDs from one JSON bind and
   * uses candidate-keyed indexes on the pool and reservation tables. Candidate
   * groups and prepared statements are consumed a batch at a time rather than
   * retained for the full snapshot. JSON groups also have an explicit 1.95 MB
   * UTF-8 bound. A 1,000-license target inventory therefore fits in one
   * indexed lookup, while larger candidate sets are chunked and any failed
   * batch rejects the full snapshot.
   * Multiple batches may observe different lock revisions; syncWalletInventory
   * and the atomic claim predicate independently preserve durable locks if one
   * is created while this read is in progress. Passing the full candidate set
   * still lets the selector remove existing locks before applying its ceiling.
   */
  async function listLockedLicenseIds(tenantId, { licenseIds } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    if (!licenseIds || typeof licenseIds === "string" || typeof licenseIds[Symbol.iterator] !== "function"
      || (Array.isArray(licenseIds) && licenseIds.length > LICENSE_PASS_INVENTORY_CANDIDATE_LIMIT)) throw invalid();
    const locked = new Set();
    let statements = [];
    const readBatch = async (statementGroup) => {
      const results = await db.batch(statementGroup);
      if (!Array.isArray(results) || results.length !== statementGroup.length) throw invalid();
      for (const result of results) {
        for (const row of rowsOf(result)) locked.add(assertPattern(row.license_id, LICENSE_ID));
      }
    };
    for (const group of chunkLockedLicenseIds(licenseIds)) {
      statements.push(db.prepare(LOCKED_LICENSE_IDS).bind(JSON.stringify(group), tenant, tenant));
      if (statements.length === MAX_LOCKED_LOOKUP_STATEMENTS) {
        const statementGroup = statements;
        statements = [];
        await readBatch(statementGroup);
      }
    }
    if (statements.length) await readBatch(statements);
    return [...locked].sort();
  }

  // Scheduling exclusions are separate from durable ownership locks. A cooldown
  // cannot consume the inventory ceiling and hide later healthy candidates.
  async function listReadyCreateCooldownLicenseIds(tenantId, { licenseIds, nowAt } = {}) {
    if (!await readyCreateCooldownSchemaAvailable()) return [];
    const tenant = assertPattern(tenantId, TENANT_ID), at = stamp(nowAt);
    const excluded = [];
    for (const group of chunkLockedLicenseIds(licenseIds)) {
      const result = await db.prepare(`SELECT license_id FROM license_pass_ready_create_cooldown
        WHERE tenant_id=? AND cooldown_until>? AND license_id IN (SELECT value FROM json_each(?))`)
        .bind(tenant, at, JSON.stringify(group)).all();
      for (const row of rowsOf(result)) excluded.push(assertPattern(row.license_id, LICENSE_ID));
    }
    return excluded;
  }

  /**
   * The prior state of every entry in one add, read in one pass per 100
   * placeholders. The outcome has to describe what the database did, and only
   * the prior state says whether a row was inserted, refreshed, revived, or left
   * alone: a `batch()` reports no per-statement change count to infer it from.
   */
  async function priorStates(tenant, entries) {
    const prior = new Map();
    for (const group of chunk(entries, MAX_IN_CLAUSE)) {
      const placeholders = group.map(() => "?").join(", ");
      const statement = POOL_PRIOR_STATES.replace("__LIST__", placeholders);
      const result = await db.prepare(statement).bind(tenant, ...group.map((entry) => entry.licenseId)).all();
      for (const row of rowsOf(result)) prior.set(row.license_id, {
        entryId: assertPattern(row.entry_id, ENTRY_ID),
        state: assertState(row.state, POOL_STATES),
      });
    }
    return prior;
  }

  async function addPoolEntries(entries) {
    if (entries?.length && entries[0].widgetId) return addDefinitionPool(entries);
    if (!Array.isArray(entries)) throw invalid();
    if (entries.length === 0) return [];
    const walletSchema = await walletSchemaAvailable();
    if (!walletSchema && entries.some(entry => entry.ownerSubjectId)) throw new Error("LICENSE_PASS_WALLET_SCHEMA_REQUIRED");
    const values = entries.map(poolValues).map(row => walletSchema ? row : row.slice(0, 10));
    const tenant = values[0][0];
    // One tenant per call: the prior-state read and the upsert are tenant-scoped
    // statements, so a mixed batch would attribute one tenant's rows to another.
    for (const row of values) if (row[0] !== tenant) throw invalid();

    const prior = await priorStates(tenant, entries);
    // One batch is one transaction, so a repeated add lands wholly or not at
    // all.
    await db.batch(entries.map((entry, index) => db.prepare(walletSchema ? POOL_UPSERT : POOL_UPSERT_BASE).bind(...values[index])));
    // Model duplicate licenses inside one input batch as the database sees them:
    // the first statement establishes the row and the next one refreshes it.
    // This also reports the durable entry id, which is intentionally preserved
    // when a repeated add supplies a newly minted entry id.
    const simulated = new Map(prior);
    return entries.map((entry, index) => {
      const licenseId = values[index][2];
      const previous = simulated.get(licenseId);
      const outcome = previous === undefined ? "inserted"
        : previous.state === "disabled" ? "revived"
          : previous.state === "available" ? "refreshed"
            : "unchanged";
      const entryId = previous?.entryId ?? values[index][1];
      if (outcome === "inserted" || outcome === "revived" || outcome === "refreshed") {
        simulated.set(licenseId, { entryId, state: "available" });
      }
      return { licenseId, entryId, outcome };
    });
  }

  /**
   * Returns the ready snapshot id when a full sync of `entries` would leave
   * every fact and pool row as it is apart from moving the facts onto a new
   * snapshot id. Returns null whenever the full sync would do anything else:
   * add, change, retire or hold back a row, or find no ready snapshot.
   */
  async function walletInventoryUnchanged({ tenant, widget, owner, revision, entries, readySchema, observedSchema }) {
    const snapshot = await db.prepare(WALLET_SNAPSHOT_CURRENT).bind(tenant, widget).first();
    if (!snapshot || snapshot.state !== "ready" || snapshot.owner_subject_id !== owner.ownerSubjectId
      || snapshot.owner_wallet_address !== owner.ownerWalletAddress || Number(snapshot.config_revision) !== revision) return null;
    const snapshotId = snapshot.snapshot_id;
    const facts = new Map();
    for (const row of rowsOf(await db.prepare(observedSchema ? WALLET_FACTS_CURRENT_OBSERVED : WALLET_FACTS_CURRENT).bind(tenant, widget).all())) {
      if (row.snapshot_id === snapshotId) facts.set(row.license_id, row);
    }
    if (facts.size !== entries.length) return null;
    const pool = new Map();
    for (const row of rowsOf(await db.prepare(readySchema ? WALLET_POOL_CURRENT_READY : WALLET_POOL_CURRENT).bind(tenant, widget).all())) {
      pool.set(row.license_id, row);
    }
    const listed = new Set();
    for (const entry of entries) {
      listed.add(entry.licenseId);
      const fact = facts.get(entry.licenseId);
      if (!fact || fact.owner_subject_id !== owner.ownerSubjectId || fact.owner_wallet_address !== owner.ownerWalletAddress
        || (fact.selected_group_id ?? null) !== entry.selectedGroupId || fact.terms_json !== JSON.stringify(entry.terms)
        || Number(fact.config_revision) !== revision) return null;
      if (observedSchema && entry.observedLeaseEndAt !== null && entry.observedLeaseEndAt !== fact.observed_lease_end_at) return null;
      const row = pool.get(entry.licenseId);
      if (!row) return null;
      const allocationLocked = Boolean(row.allocation_locked);
      if (WALLET_FACT_HELD_STATES.has(row.state) || row.reservation_id != null || allocationLocked) return null;
      const poolSyncApplies = (row.state === "available" || row.state === "disabled") && !(readySchema && row.ready_locked);
      if (poolSyncApplies && (row.state !== "available" || row.lease_state !== "not_leased"
        || row.reserved_until != null || (row.alias ?? null) !== entry.alias
        || row.owner_subject_id !== owner.ownerSubjectId || row.owner_wallet_address !== owner.ownerWalletAddress
        || (row.selected_group_id ?? null) !== entry.selectedGroupId)) return null;
    }
    for (const row of pool.values()) {
      if (row.state === "available" && !listed.has(row.license_id) && !(readySchema && row.ready_locked)) return null;
    }
    return snapshotId;
  }

  async function syncWalletInventory({ tenantId, widgetId, ownerSubjectId, ownerWalletAddress, inventoryRevision, snapshotId, refreshedAt, entries } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const owner = ownerBinding({ owner_subject_id: ownerSubjectId, owner_wallet_address: ownerWalletAddress });
    const revision = integer(inventoryRevision, 1, Number.MAX_SAFE_INTEGER);
    const snapshot = assertPattern(snapshotId, ENTRY_ID);
    const at = stamp(refreshedAt);
    if (!owner.ownerSubjectId || !owner.ownerWalletAddress || !Array.isArray(entries) || entries.length > 1000) throw invalid();
    const walletSchema = await walletSchemaAvailable();
    const readySchema = await readyLeaseSchemaAvailable();
    if (!walletSchema) throw new Error("LICENSE_PASS_WALLET_SCHEMA_REQUIRED");
    const normalizedEntries = entries.map(entry => {
      const row = assertObject(entry);
      const entryId = assertPattern(row.entryId, ENTRY_ID);
      const licenseId = assertPattern(row.licenseId, LICENSE_ID);
      const selectedGroupId = row.selectedGroupId == null ? null : assertPattern(row.selectedGroupId, GROUP_ID);
      if (row.leaseState !== "not_leased") throw invalid();
      const terms = validatedPassTerms(row.termsSnapshot);
      const observedLeaseEndAt = row.observedLeaseEndAt == null ? null : stamp(row.observedLeaseEndAt);
      return { entryId, licenseId, alias: maybeText(row.alias, ALIAS), selectedGroupId, terms, observedLeaseEndAt };
    });
    if (new Set(normalizedEntries.map(row => row.licenseId)).size !== normalizedEntries.length
      || new Set(normalizedEntries.map(row => row.entryId)).size !== normalizedEntries.length) throw invalid();

    const observedSchema = await walletLeaseObservationSchemaAvailable();
    // The cron refreshes every open wallet pass every 15 minutes, and almost
    // always finds the wallet unchanged. Rewriting every fact and pool row for
    // that was most of the database's row writes. When nothing would change,
    // keep the ready snapshot and only record that it was checked again.
    const current = await walletInventoryUnchanged({
      tenant, widget, owner, revision, entries: normalizedEntries, readySchema, observedSchema,
    });
    if (current) {
      const reused = await db.prepare(WALLET_SNAPSHOT_REUSE).bind(
        at, at, tenant, widget, current, owner.ownerSubjectId, owner.ownerWalletAddress, revision,
      ).run();
      if (changesOf(reused) === 1) return true;
    }

    const begun = await db.prepare(WALLET_SNAPSHOT_BEGIN).bind(
      tenant, widget, snapshot, owner.ownerSubjectId, owner.ownerWalletAddress, revision, at, at,
      tenant, widget, owner.ownerSubjectId, owner.ownerWalletAddress, revision,
    ).run();
    if (changesOf(begun) !== 1) return false;

    // A snapshot remains `syncing` until every fact/upsert and stale-row
    // retirement completes. Any exception or revision race therefore makes
    // the preceding ready snapshot unavailable to the claim CAS.
    for (const group of chunk(normalizedEntries, MAX_IN_CLAUSE)) {
      const statements = [];
      for (const entry of group) {
        const termsJson = JSON.stringify(entry.terms);
        if (observedSchema) {
          statements.push(db.prepare(WALLET_FACT_SYNC_OBSERVED).bind(
            tenant, widget, entry.licenseId, owner.ownerSubjectId, owner.ownerWalletAddress,
            entry.selectedGroupId, termsJson, revision, snapshot, at, entry.observedLeaseEndAt,
            tenant, widget, snapshot, owner.ownerSubjectId, owner.ownerWalletAddress, revision,
            tenant, widget, entry.licenseId,
          ));
        } else {
          statements.push(db.prepare(WALLET_FACT_SYNC_BASE).bind(
            tenant, widget, entry.licenseId, owner.ownerSubjectId, owner.ownerWalletAddress,
            entry.selectedGroupId, termsJson, revision, snapshot, at,
            tenant, widget, snapshot, owner.ownerSubjectId, owner.ownerWalletAddress, revision,
            tenant, widget, entry.licenseId,
          ));
        }
        statements.push(db.prepare(poolSyncSql(readySchema)).bind(
          widget, tenant, entry.entryId, entry.licenseId, entry.alias,
          at, at, owner.ownerSubjectId, owner.ownerWalletAddress, entry.selectedGroupId,
          tenant, widget, snapshot, entry.licenseId, owner.ownerSubjectId, owner.ownerWalletAddress,
        ));
      }
      await db.batch(statements);
    }
    await db.prepare(disableStaleSql(readySchema)).bind(at, tenant, widget, tenant, widget, snapshot, snapshot).run();
    const ready = await db.prepare(WALLET_SNAPSHOT_READY).bind(at, tenant, widget, snapshot).run();
    return changesOf(ready) === 1;
  }

  async function disablePoolEntry({ tenantId, entryId, updatedAt, widgetId } = {}) {
    if (widgetId) return changesOf(await db.prepare("UPDATE license_pass_pool SET state = 'disabled', widget_id = NULL, updated_at = ? WHERE tenant_id = ? AND entry_id = ? AND widget_id = ? AND state = 'available'").bind(stamp(updatedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(widgetId, WIDGET_ID)).run()) === 1;
    const values = [stamp(updatedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID)];
    return changesOf(await db.prepare(POOL_DISABLE).bind(...values).run()) === 1;
  }

  async function reservePoolEntry({ tenantId, reservationId, expiresAt, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const reservation = assertPattern(reservationId, RESERVATION_ID);
    const expires = stamp(expiresAt);
    const updated = stamp(updatedAt);
    const held = await db.prepare(POOL_RESERVATION_READBACK).bind(tenant, reservation).first();
    if (held?.state === "reserved") {
      return {
        reserved: true,
        entry: {
          entryId: assertPattern(held.entry_id, ENTRY_ID),
          licenseId: assertPattern(held.license_id, LICENSE_ID),
          alias: maybeText(held.alias, ALIAS),
          leaseState: assertState(held.lease_state, LEASE_STATES),
        },
      };
    }
    // The claim is the only statement that can take a row, so a refusal is
    // anything but exactly one changed row.
    const claimed = await db.prepare(POOL_CLAIM)
      .bind(reservation, expires, updated, tenant, reservation, tenant, reservation)
      .run();
    if (changesOf(claimed) !== 1) {
      const replay = await db.prepare(POOL_RESERVATION_READBACK).bind(tenant, reservation).first();
      if (replay?.state === "reserved") {
        return {
          reserved: true,
          entry: {
            entryId: assertPattern(replay.entry_id, ENTRY_ID),
            licenseId: assertPattern(replay.license_id, LICENSE_ID),
            alias: maybeText(replay.alias, ALIAS),
            leaseState: assertState(replay.lease_state, LEASE_STATES),
          },
        };
      }
      return { reserved: false, entry: null };
    }
    const row = await db.prepare(POOL_CLAIM_READBACK).bind(tenant, reservation).first();
    if (!row) throw invalid();
    return {
      reserved: true,
      entry: {
        entryId: assertPattern(row.entry_id, ENTRY_ID),
        licenseId: assertPattern(row.license_id, LICENSE_ID),
        alias: maybeText(row.alias, ALIAS),
        leaseState: assertState(row.lease_state, LEASE_STATES),
      },
    };
  }

  function publishedClaimIds(value) {
    if (value === undefined) return null;
    if (value === true) return true;
    if (!Array.isArray(value)) throw invalid();
    const ids = [];
    const seen = new Set();
    for (const id of value) {
      if (typeof id !== "string" || !LICENSE_ID.test(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }

  async function claimReservation({ reservation, job, publishedLicenseIds } = {}) {
    const values = claimValues(reservation, job);
    const { tenantId, reservationId, widgetId, claimHash, createdAt, expiresAt, updatedAt, jobId } = values;
    const walletSchema = await walletSchemaAvailable();
    const scalable = reservation.scalableMode === true;
    if (scalable && !walletSchema) throw new Error("LICENSE_PASS_WALLET_SCHEMA_REQUIRED");
    const owner = ownerBinding({ owner_subject_id: reservation.ownerSubjectId ?? null, owner_wallet_address: reservation.ownerWalletAddress ?? null });
    if (scalable && (!owner.ownerSubjectId || !owner.ownerWalletAddress || !Number.isSafeInteger(reservation.inventoryRevision) || !reservation.inventoryRevision)) throw invalid();
    if (scalable && (!Number.isSafeInteger(reservation.configRevision) || reservation.configRevision < 1 || !/^[0-9a-f]{64}$/.test(reservation.tokenHash ?? ""))) throw invalid();
    const publishedIds = scalable ? publishedClaimIds(publishedLicenseIds) : null;
    const readySchema = await readyLeaseSchemaAvailable();
    const operationSchema = await readyOperationSchemaAvailable();
    const tokenGuard = await overlapSchemaAvailable() ? "? IN (d.token_hash, d.secondary_token_hash)" : "d.token_hash = ?";
    const withTokenGuard = sql => sql.replace(/d\.token_hash\s*=\s*\?/, tokenGuard);
    const walletClaimPriority = await readyCreateCooldownSchemaAvailable() && await walletLeaseObservationSchemaAvailable();
    const claimPriorityNow = stamp(createdAt);
    try {
      if (scalable) {
        const claim = publishedIds === true
          ? db.prepare(withTokenGuard(renderWalletClaimSql(WALLET_PUBLISHED_TABLE_CLAIM, readySchema, walletClaimPriority, operationSchema))).bind(
            reservationId, expiresAt, updatedAt,
            tenantId, widgetId, owner.ownerSubjectId, owner.ownerWalletAddress,
            tenantId, widgetId, owner.ownerSubjectId, owner.ownerWalletAddress,
            owner.ownerSubjectId, owner.ownerWalletAddress, reservation.configRevision,
            reservation.inventoryRevision, reservation.tokenHash, createdAt,
            ...(walletClaimPriority ? [claimPriorityNow, claimPriorityNow] : []),
          )
          : publishedIds
          ? db.prepare(withTokenGuard(renderWalletClaimSql(WALLET_PUBLISHED_CLAIM, readySchema, walletClaimPriority, operationSchema))).bind(
            reservationId, expiresAt, updatedAt,
            tenantId, widgetId, owner.ownerSubjectId, owner.ownerWalletAddress,
            tenantId, widgetId, owner.ownerSubjectId, owner.ownerWalletAddress,
            JSON.stringify(publishedIds),
            owner.ownerSubjectId, owner.ownerWalletAddress, reservation.configRevision,
            reservation.inventoryRevision, reservation.tokenHash, createdAt,
            ...(walletClaimPriority ? [claimPriorityNow, claimPriorityNow] : []),
          )
          : db.prepare(withTokenGuard(renderWalletClaimSql(WALLET_DEFINITION_CLAIM, readySchema, walletClaimPriority, operationSchema))).bind(
            reservationId, expiresAt, updatedAt,
            tenantId, widgetId, owner.ownerSubjectId, owner.ownerWalletAddress,
            tenantId, widgetId, owner.ownerSubjectId, owner.ownerWalletAddress,
            new Date(Date.parse(createdAt) - 30_000).toISOString(), updatedAt,
            owner.ownerSubjectId, owner.ownerWalletAddress, reservation.configRevision,
            reservation.inventoryRevision, reservation.tokenHash, createdAt,
            ...(walletClaimPriority ? [claimPriorityNow, claimPriorityNow] : []),
          );
        await db.batch([
          claim,
          db.prepare(RESERVATION_INSERT_FROM_WALLET_CLAIM).bind(reservationId, claimHash, createdAt, expiresAt, updatedAt, tenantId, widgetId, reservationId),
          db.prepare(JOB_INSERT_FROM_CLAIM).bind(jobId, createdAt, updatedAt, tenantId, reservationId),
          db.prepare(ALLOCATION_INSERT_FROM_CLAIM).bind(tenantId, reservationId),
          db.prepare(RESERVATION_TERMS_FROM_WALLET_FACTS).bind(tenantId, reservationId),
        ]);
      } else {
        await db.batch([
          reservation.policyVersion === 2
            ? db.prepare(withTokenGuard(guardReadyLeases(DEFINITION_CLAIM, readySchema))).bind(reservationId, expiresAt, updatedAt, tenantId, widgetId, widgetId, tenantId, updatedAt, reservation.configRevision, reservation.tokenHash, tenantId, widgetId)
            : db.prepare(guardReadyLeases(POOL_CLAIM, readySchema)).bind(reservationId, expiresAt, updatedAt, tenantId, reservationId, tenantId, reservationId),
          db.prepare(RESERVATION_INSERT_FROM_CLAIM_BASE).bind(reservationId, widgetId, claimHash, createdAt, expiresAt, updatedAt, tenantId, reservationId),
          db.prepare(JOB_INSERT_FROM_CLAIM_BASE).bind(jobId, createdAt, updatedAt, tenantId, reservationId),
          db.prepare(ALLOCATION_INSERT_FROM_CLAIM_BASE).bind(tenantId, reservationId),
          db.prepare(`UPDATE license_pass_reservations SET terms_json = (SELECT json_object('sharePercentage',share_percentage,'durationMonths',duration_months,'minUptimePercentage',min_uptime_percentage,'marketplaceOn',json(CASE WHEN marketplace_on THEN 'true' ELSE 'false' END)) FROM license_pass_definitions d WHERE d.widget_id = license_pass_reservations.widget_id AND d.tenant_id = license_pass_reservations.tenant_id) WHERE reservation_id = ?`).bind(reservationId),
        ]);
      }
    } catch (error) {
      // A duplicate claim hash is the one expected constraint conflict. The
      // transaction rolls the temporary pool claim back before this read.
      const existing = await readReservationByClaim({ tenantId, widgetId, claimHash });
      if (existing) return { reserved: false, entry: null, existing };
      throw error;
    }
    const row = await db.prepare(POOL_CLAIM_READBACK).bind(tenantId, reservationId).first();
    if (!row) {
      const existing = await readReservationByClaim({ tenantId, widgetId, claimHash });
      return { reserved: false, entry: null, existing };
    }
    return {
      reserved: true,
      entry: {
        entryId: assertPattern(row.entry_id, ENTRY_ID),
        licenseId: assertPattern(row.license_id, LICENSE_ID),
        alias: maybeText(row.alias, ALIAS),
        leaseState: assertState(row.lease_state, LEASE_STATES),
      },
      existing: null,
    };
  }

  async function releasePoolEntry({ tenantId, entryId, reservationId, updatedAt } = {}) {
    const values = [stamp(updatedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reservationId, RESERVATION_ID)];
    return changesOf(await db.prepare(POOL_RELEASE).bind(...values).run()) === 1;
  }

  async function releaseUnstartedReservation({ tenantId, entryId, reservationId, reason, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const settledReason = assertPattern(reason, REASON);
    const updated = stamp(updatedAt);
    // The reservation CAS and all cleanup are one transaction. A competing
    // renew/settlement either wins first, making this a no-op, or observes this
    // released reservation and cannot start activation. Pool/allocation/job
    // updates are scoped to that same terminal reservation, never a later hold.
    const result = await db.batch([
      db.prepare(`UPDATE license_pass_reservations SET state = 'released', updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved' AND updated_at = created_at
        AND EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = license_pass_reservations.tenant_id AND p.entry_id = license_pass_reservations.entry_id AND p.reservation_id = license_pass_reservations.reservation_id AND p.state = 'reserved')
        AND EXISTS (SELECT 1 FROM license_pass_allocations a WHERE a.tenant_id = license_pass_reservations.tenant_id AND a.reservation_id = license_pass_reservations.reservation_id AND a.state = 'reserved')
        RETURNING reservation_id`).bind(updated, tenant, entry, id),
      db.prepare(`UPDATE license_pass_pool SET state = 'available', reservation_id = NULL, reserved_until = NULL, updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved'
        AND EXISTS (SELECT 1 FROM license_pass_reservations r WHERE r.tenant_id = license_pass_pool.tenant_id AND r.entry_id = license_pass_pool.entry_id AND r.reservation_id = license_pass_pool.reservation_id AND r.state = 'released' AND r.updated_at = ?)`).bind(updated, tenant, entry, id, updated),
      db.prepare(`UPDATE license_pass_allocations SET state = 'failed_safe', reason = ?, updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'
        AND EXISTS (SELECT 1 FROM license_pass_reservations r WHERE r.tenant_id = license_pass_allocations.tenant_id AND r.reservation_id = license_pass_allocations.reservation_id AND r.entry_id = ? AND r.state = 'released' AND r.updated_at = ?)`).bind(settledReason, updated, tenant, id, entry, updated),
      db.prepare(`UPDATE license_pass_jobs SET status = 'refused', reason = ?, updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND status = 'queued'
        AND EXISTS (SELECT 1 FROM license_pass_allocations a WHERE a.tenant_id = license_pass_jobs.tenant_id AND a.reservation_id = license_pass_jobs.reservation_id AND a.state = 'failed_safe' AND a.reason = ? AND a.updated_at = ?)`).bind(settledReason, updated, tenant, id, settledReason, updated),
    ]);
    return rowsOf(result[0]).length === 1;
  }

  async function assignPoolEntry({ tenantId, entryId, reservationId, updatedAt } = {}) {
    const values = [stamp(updatedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reservationId, RESERVATION_ID)];
    return changesOf(await db.prepare(POOL_ASSIGN).bind(...values).run()) === 1;
  }

  async function assignReservation({ tenantId, entryId, reservationId, leaseCode, updatedAt, leaseStartAt = null, leaseEndAt = null, sharePercentage = null, minUptimePercentage = null } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const code = assertPattern(leaseCode, LEASE_CODE);
    const updated = stamp(updatedAt);
    const start = maybeStamp(leaseStartAt);
    const end = maybeStamp(leaseEndAt);
    const share = sharePercentage === null || sharePercentage === undefined ? null : integer(sharePercentage, 0, 100);
    const uptime = minUptimePercentage === null || minUptimePercentage === undefined ? null : integer(minUptimePercentage, 0, 100);
    // Read the logical row before sealing the credential. This avoids doing
    // crypto for a stale/wrong-entry caller and gives the idempotent assigned
    // path a chance to heal only the pool half of a previously completed write.
    const current = await (await readStatement(RESERVATION_SELECT_ONE)).bind(id).first();
    if (!current || current.tenant_id !== tenant || current.entry_id !== entry) return false;
    if (current.state === "assigned") {
      // A retried response must never replace the already-issued code. The
      // original envelope remains authoritative; only a pool row left reserved
      // by a response-loss recovery is repaired, and the final readback still
      // requires the durable allocation to be `issued`.
      await db.batch([
        db.prepare(POOL_ASSIGN_AFTER_RESERVATION).bind(updated, tenant, entry, id),
        db.prepare(ALLOCATION_ASSIGN_AFTER_RESERVATION).bind(start, end, share, uptime, updated, tenant, id),
      ]);
      const pool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
      const allocation = await readAllocation(id);
      return pool?.state === "assigned" && allocation?.state === "issued";
    }
    if (current.state !== "reserved") return false;
    const envelope = await encryptReservationLeaseCode(tenant, id, code);
    // The allocation ensure is first so a legacy reservation written before the
    // operation table existed cannot become assigned without an operation row.
    // All four statements are one transaction, so an expiry sweep cannot win
    // between the reservation, pool, and allocation settlement writes.
    await db.batch([
      db.prepare(ALLOCATION_ENSURE_FROM_RESERVATION).bind(tenant, id),
      db.prepare(RESERVATION_ASSIGN).bind(envelope, updated, tenant, id, entry),
      db.prepare(POOL_ASSIGN_AFTER_RESERVATION).bind(updated, tenant, entry, id),
      db.prepare(ALLOCATION_ASSIGN_AFTER_RESERVATION).bind(start, end, share, uptime, updated, tenant, id),
    ]);
    const reservation = await (await readStatement(RESERVATION_SELECT_ONE)).bind(id).first();
    const pool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
    const allocation = await readAllocation(id);
    return reservation?.state === "assigned" && pool?.state === "assigned" && allocation?.state === "issued";
  }

  // One transaction moves only the observed stale in-flight attempt into
  // quarantine. Never return its license to stock or replace its durable key.
  async function quarantineInterruptedReservation({ tenantId, reservationId, expectedUpdatedAt, staleBefore, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const expected = stamp(expectedUpdatedAt);
    const cutoff = stamp(staleBefore);
    const updated = stamp(updatedAt);
    if (cutoff >= updated || expected > cutoff) return false;
    const result = await db.batch([
      db.prepare(`UPDATE license_pass_reservations SET state = 'released', updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved' AND lease_code IS NULL
        AND updated_at = ? AND updated_at > created_at AND updated_at <= ?
        AND EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = license_pass_reservations.tenant_id AND p.entry_id = license_pass_reservations.entry_id AND p.reservation_id = license_pass_reservations.reservation_id AND p.state = 'reserved')
        AND EXISTS (SELECT 1 FROM license_pass_allocations a WHERE a.tenant_id = license_pass_reservations.tenant_id AND a.reservation_id = license_pass_reservations.reservation_id AND a.state = 'reserved')
        RETURNING reservation_id`).bind(updated, tenant, id, expected, cutoff),
      db.prepare(`UPDATE license_pass_pool SET state = 'disabled', reservation_id = NULL, reserved_until = NULL, updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'
        AND EXISTS (SELECT 1 FROM license_pass_reservations r WHERE r.tenant_id = license_pass_pool.tenant_id AND r.entry_id = license_pass_pool.entry_id AND r.reservation_id = ? AND r.state = 'released' AND r.updated_at = ?)`).bind(updated, tenant, id, id, updated),
      db.prepare(`UPDATE license_pass_allocations SET state = 'ambiguous', reason = 'ACTIVATION_STALE', updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'
        AND EXISTS (SELECT 1 FROM license_pass_reservations r WHERE r.tenant_id = license_pass_allocations.tenant_id AND r.reservation_id = license_pass_allocations.reservation_id AND r.state = 'released' AND r.updated_at = ?)`).bind(updated, tenant, id, updated),
      db.prepare(`UPDATE license_pass_jobs SET status = 'refused', reason = 'ACTIVATION_STALE', updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND status = 'queued'
        AND EXISTS (SELECT 1 FROM license_pass_allocations a WHERE a.tenant_id = license_pass_jobs.tenant_id AND a.reservation_id = license_pass_jobs.reservation_id AND a.state = 'ambiguous' AND a.reason = 'ACTIVATION_STALE' AND a.updated_at = ?)`).bind(updated, tenant, id, updated),
    ]);
    return rowsOf(result[0]).length === 1;
  }

  async function reconcileReservation({ tenantId, entryId, reservationId, leaseCode, updatedAt, leaseStartAt = null, leaseEndAt = null, sharePercentage = null, minUptimePercentage = null } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const code = assertPattern(leaseCode, LEASE_CODE);
    const updated = stamp(updatedAt);
    const start = maybeStamp(leaseStartAt);
    const end = maybeStamp(leaseEndAt);
    const share = sharePercentage === null || sharePercentage === undefined ? null : integer(sharePercentage, 0, 100);
    const uptime = minUptimePercentage === null || minUptimePercentage === undefined ? null : integer(minUptimePercentage, 0, 100);
    const envelope = await encryptReservationLeaseCode(tenant, id, code);
    await db.batch([
      db.prepare(RESERVATION_RECONCILE).bind(envelope, updated, tenant, id, entry),
      db.prepare(POOL_ASSIGN_AFTER_RECONCILIATION).bind(updated, tenant, entry, id),
      db.prepare(ALLOCATION_RECONCILE).bind(start, end, share, uptime, updated, updated, tenant, id),
    ]);
    const reservation = await (await readStatement(RESERVATION_SELECT_ONE)).bind(id).first();
    const pool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
    const allocation = await readAllocation(id);
    return reservation?.state === "assigned" && pool?.state === "assigned" && allocation?.state === "issued";
  }

  function absenceSettled(reservation, pool, allocation, claimHash, reason) {
    return reservation?.state === "released"
      && reservation.claimHash === claimHash
      && reservation.leaseCode == null
      && pool?.state === "available"
      && pool.reservation_id == null
      && allocation?.state === "released"
      && allocation.reason === reason;
  }

  async function confirmLeaseAbsent({ tenantId, entryId, reservationId, reason, updatedAt, claimHash } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const nextHash = assertPattern(claimHash, HEX_64);
    const settledReason = assertPattern(reason, REASON);
    const updated = stamp(updatedAt);
    const current = await (await readStatement(RESERVATION_SELECT_ONE)).bind(id).first();
    if (!current || current.tenant_id !== tenant || current.entry_id !== entry || current.lease_code != null) return false;
    const pool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
    const allocation = await readAllocation(id);
    if (absenceSettled({ state: current.state, claimHash: current.claim_hash, leaseCode: null }, pool, allocation, nextHash, settledReason)) return true;
    if (allocation?.state === "issued" || current.state === "assigned") return false;
    const inflight = current.state === "reserved" && pool?.state === "reserved" && pool.reservation_id === id && allocation?.state === "reserved";
    const retired = current.state === "released" && pool?.state === "disabled" && pool.reservation_id == null && allocation?.state === "ambiguous";
    if (!inflight && !retired) return false;
    const statements = inflight
      ? [
        db.prepare(RESERVATION_ABSENT_INFLIGHT).bind(nextHash, updated, tenant, id, entry),
        db.prepare(POOL_RELEASE_AFTER_ABSENCE).bind(updated, tenant, entry, id, id, nextHash, updated),
        db.prepare(ALLOCATION_RELEASE_INFLIGHT_ABSENCE).bind(settledReason, updated, updated, tenant, id, nextHash),
        db.prepare(JOB_REFUSE_AFTER_ABSENCE).bind(settledReason, updated, tenant, id, settledReason),
      ]
      : [
        db.prepare(RESERVATION_ABSENT_RETIRED).bind(nextHash, updated, tenant, id, entry),
        db.prepare(POOL_ENABLE_AFTER_ABSENCE).bind(updated, tenant, entry, id, nextHash),
        db.prepare(ALLOCATION_RELEASE_RETIRED_ABSENCE).bind(settledReason, updated, updated, tenant, id, nextHash),
        db.prepare(JOB_REFUSE_AFTER_ABSENCE).bind(settledReason, updated, tenant, id, settledReason),
      ];
    try { await db.batch(statements); } catch { return false; }
    const settledPool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
    const settledAllocation = await readAllocation(id);
    try {
      return absenceSettled(await readReservationById(id), settledPool, settledAllocation, nextHash, settledReason);
    } catch {
      const raw = await db.prepare("SELECT state, claim_hash, lease_code FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ?").bind(tenant, id).first();
      return raw?.state === "released" && raw.claim_hash === nextHash && raw.lease_code == null
        && settledPool?.state === "available" && settledPool.reservation_id == null
        && settledAllocation?.state === "released" && settledAllocation.reason === settledReason;
    }
  }

  const FOREIGN_POOL_STATES = new Set(["available", "unavailable_already_leased", "assigned"]);

  function foreignSettled(reservation, pool, allocation, claimHash, reason, poolState) {
    return reservation?.state === "released"
      && reservation.leaseCode == null
      && reservation.claimHash === claimHash
      && pool?.state === poolState
      && pool.reservation_id == null
      && allocation?.state === "released"
      && allocation.reason === reason;
  }

  async function releaseForeignLease({ tenantId, entryId, reservationId, reason, updatedAt, claimHash, poolState } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const nextHash = assertPattern(claimHash, HEX_64);
    const settledReason = assertPattern(reason, REASON);
    const updated = stamp(updatedAt);
    if (!FOREIGN_POOL_STATES.has(poolState)) return false;
    const current = await (await readStatement(RESERVATION_SELECT_ONE)).bind(id).first();
    if (!current || current.tenant_id !== tenant || current.entry_id !== entry) return false;
    const pool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
    const allocation = await readAllocation(id);
    const view = { state: current.state, claimHash: current.claim_hash, leaseCode: current.lease_code == null ? null : "present" };
    if (foreignSettled(view, pool, allocation, nextHash, settledReason, poolState)) return true;
    const issued = current.state === "assigned" && current.lease_code != null && pool?.state === "assigned" && pool.reservation_id == null && allocation?.state === "issued";
    const retired = current.state === "released" && current.lease_code == null && pool?.state === "disabled" && pool.reservation_id == null && allocation?.state === "ambiguous";
    const inflight = current.state === "reserved" && current.lease_code == null && pool?.state === "reserved" && pool.reservation_id === id && allocation?.state === "reserved";
    const held = current.state === "released" && current.lease_code == null && pool?.state === "assigned" && pool.reservation_id == null && allocation?.state === "released" && allocation.reason === settledReason;
    if (!issued && !retired && !inflight && !held) return false;
    const statements = issued
      ? [
        db.prepare(RESERVATION_FOREIGN_ISSUED).bind(nextHash, updated, tenant, id, entry),
        db.prepare(POOL_FOREIGN_FROM_ASSIGNED).bind(poolState, updated, tenant, entry, id, nextHash),
        db.prepare(ALLOCATION_FOREIGN_FROM_ISSUED).bind(settledReason, updated, updated, tenant, id, nextHash, poolState),
      ]
      : retired
        ? [
          db.prepare(RESERVATION_FOREIGN_RETIRED).bind(nextHash, updated, tenant, id, entry),
          db.prepare(POOL_FOREIGN_FROM_DISABLED).bind(poolState, updated, tenant, entry, id, nextHash),
          db.prepare(ALLOCATION_FOREIGN_FROM_AMBIGUOUS).bind(settledReason, updated, updated, tenant, id, nextHash, poolState),
        ]
        : inflight
          ? [
            db.prepare(RESERVATION_FOREIGN_INFLIGHT).bind(nextHash, updated, tenant, id, entry),
            db.prepare(POOL_FOREIGN_FROM_RESERVED).bind(poolState, updated, tenant, entry, id, id, nextHash, updated),
            db.prepare(ALLOCATION_FOREIGN_FROM_RESERVED).bind(settledReason, updated, updated, tenant, id, nextHash, poolState),
          ]
          : [
            ...(current.claim_hash === nextHash ? [] : [db.prepare(RESERVATION_FOREIGN_RETIRED).bind(nextHash, updated, tenant, id, entry)]),
            db.prepare(POOL_FOREIGN_RECLASSIFY).bind(poolState, updated, tenant, entry, id, nextHash, settledReason),
          ];
    try { await db.batch(statements); } catch { return false; }
    const settledPool = await db.prepare(POOL_ENTRY_READBACK).bind(tenant, entry).first();
    const settledAllocation = await readAllocation(id);
    try {
      return foreignSettled(await readReservationById(id), settledPool, settledAllocation, nextHash, settledReason, poolState);
    } catch {
      const raw = await db.prepare("SELECT state, claim_hash, lease_code FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ?").bind(tenant, id).first();
      return raw?.state === "released" && raw.claim_hash === nextHash && raw.lease_code == null
        && settledPool?.state === poolState && settledPool.reservation_id == null
        && settledAllocation?.state === "released" && settledAllocation.reason === settledReason;
    }
  }

  // Admin-confirmed revoke (migration 0055). The ledger row is the
  // cross-isolate fence: only its current holder may send the provider end
  // call or run the release batch. A missing table throws, so the route fails
  // closed before any provider or local write.
  const REVOKE_LOCK_OWNER = /^[0-9a-f]{32}$/;
  const REVOKE_POOL_LEASE_STATES = new Set(["not_leased", "unknown"]);
  let revocationSchemaMemo = false;
  async function revocationSchemaAvailable() {
    if (revocationSchemaMemo === true) return true;
    const table = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'license_pass_revocations'").all();
    const ready = rowsOf(table).length === 1;
    if (ready) revocationSchemaMemo = true;
    return ready;
  }

  function revokeReasonCode(value) {
    if (!LICENSE_PASS_REVOKE_REASONS.includes(value)) throw invalid();
    return value;
  }

  // Bind confirmed terms to the durable request identity before its hold is
  // acquired. An existing record is immutable, including during recovery.
  async function bindAdminReissueTerms({ tenantId, entryId, reservationId, reissueId, lockOwner, terms, nowAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID), entry = assertPattern(entryId, ENTRY_ID);
    const reservation = assertPattern(reservationId, RESERVATION_ID), id = assertPattern(reissueId, HEX_64);
    const owner = assertPattern(lockOwner, REVOKE_LOCK_OWNER), at = stamp(nowAt);
    const snapshot = JSON.stringify(validatedPassTerms(terms));
    await db.prepare(`INSERT INTO license_pass_admin_reissue_terms (reissue_id, tenant_id, entry_id, reservation_id, terms_json, created_at)
      SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k
        WHERE k.key_hash = ? AND k.tenant_id = ? AND k.reservation_id = ? AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)
        AND NOT EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = ? AND p.entry_id = ? AND p.reissue_id = ?)
      ON CONFLICT(reissue_id) DO NOTHING`)
      .bind(id, tenant, entry, reservation, snapshot, at, id, tenant, reservation, owner, at, tenant, entry, id).run();
    const row = await db.prepare(`SELECT 1 AS matches FROM license_pass_admin_reissue_terms t JOIN license_pass_operator_revoke_keys k ON k.key_hash = t.reissue_id
      WHERE t.reissue_id = ? AND t.tenant_id = ? AND t.entry_id = ? AND t.reservation_id = ? AND t.terms_json = ?
        AND k.tenant_id = t.tenant_id AND k.reservation_id = t.reservation_id AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL`)
      .bind(id, tenant, entry, reservation, snapshot, owner, at).first();
    return row?.matches === 1;
  }

  // A reissue hold stays unavailable even after its deadline. The caller must
  // separately own the operator idempotency lock before resuming this hold.
  async function readReissueHold({ tenantId, entryId, reissueId } = {}) {
    const row = await db.prepare(`SELECT state, reissue_phase, reissue_lock_until, reissue_old_allocation_id, reissue_old_code_hash, reissue_create_outcome, create_lease_id_hash, create_start_at, create_end_at, create_dispatched_at
      FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ? AND reissue_id = ?`)
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64)).first();
    return row ? { state: row.state, phase: row.reissue_phase, lockUntil: row.reissue_lock_until, oldAllocationId: row.reissue_old_allocation_id, oldCodeHash: row.reissue_old_code_hash, createOutcome: row.reissue_create_outcome, createLeaseIdHash: row.create_lease_id_hash, createStartAt: row.create_start_at, createEndAt: row.create_end_at, createDispatchedAt: row.create_dispatched_at } : null;
  }

  // Recover a settled response after a crash between settlement and saving the
  // operator key result. Only the original hold identity can read this result.
  async function readCompletedReissue({ tenantId, entryId, reservationId, reissueId } = {}) {
    const rows = rowsOf(await db.prepare(`SELECT a.lease_start_at, a.lease_end_at FROM license_pass_pool p
      JOIN license_pass_reservations r ON r.tenant_id = p.tenant_id AND r.entry_id = p.entry_id AND r.license_id = p.license_id AND r.state = 'assigned'
      JOIN license_pass_allocations a ON a.tenant_id = r.tenant_id AND a.reservation_id = r.reservation_id AND a.state = 'issued'
      WHERE p.tenant_id = ? AND p.entry_id = ? AND p.state = 'assigned' AND p.reissue_id = ? AND p.reissue_phase = 'create_dispatched'
        AND p.reissue_old_allocation_id = ? AND a.reissued_from = p.reissue_old_allocation_id LIMIT 2`)
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(reservationId, RESERVATION_ID)).all());
    if (rows.length !== 1 || !rows[0].lease_start_at || !rows[0].lease_end_at) return null;
    return { startAt: stamp(rows[0].lease_start_at), endAt: stamp(rows[0].lease_end_at) };
  }

  async function acquireReissueHold({ tenantId, entryId, reservationId, reissueId, nowAt, lockUntil } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const reservation = assertPattern(reservationId, RESERVATION_ID);
    const id = assertPattern(reissueId, HEX_64);
    const at = stamp(nowAt);
    const until = stamp(lockUntil);
    if (until <= at) throw invalid();
    const oldRow = await db.prepare(`SELECT lease_code FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'assigned'`).bind(tenant, reservation, entry).first();
    if (!oldRow?.lease_code) return { acquired: false, reasonCode: 'REISSUE_BUSY' };
    const oldCode = await decryptReservationLeaseCode(tenant, reservation, oldRow.lease_code);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(oldCode));
    const oldCodeHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const [result] = await db.batch([db.prepare(`UPDATE license_pass_pool SET state = 'reissuing', reissue_id = ?,
      reissue_phase = 'acquired', reissue_lock_until = ?, reissue_old_allocation_id = ?, reissue_old_code_hash = ?, updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND state = 'assigned' AND reservation_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM license_pass_revocations v WHERE v.tenant_id = license_pass_pool.tenant_id AND v.reservation_id = ? AND v.state = 'pending')
        AND EXISTS (SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a
          ON a.tenant_id = r.tenant_id AND a.reservation_id = r.reservation_id
          WHERE r.tenant_id = license_pass_pool.tenant_id AND r.entry_id = license_pass_pool.entry_id
            AND r.license_id = license_pass_pool.license_id AND r.reservation_id = ?
            AND r.state = 'assigned' AND r.lease_code = ? AND a.state = 'issued')`)
      .bind(id, until, reservation, oldCodeHash, at, tenant, entry, reservation, reservation, oldRow.lease_code)]);
    return changesOf(result) === 1 ? { acquired: true } : { acquired: false, reasonCode: 'REISSUE_BUSY' };
  }

  // Final fence before a provider mutation. The deadline alone never frees
  // inventory; it only prevents a stale holder from dispatching another write.
  async function ownsReissueMutationLock({ tenantId, entryId, reservationId, reissueId, lockOwner, phase, nowAt } = {}) {
    if (!['end_dispatched', 'create_dispatched'].includes(phase)) return false;
    const row = await db.prepare(`SELECT 1 AS held FROM license_pass_pool p JOIN license_pass_operator_revoke_keys k ON k.key_hash = p.reissue_id
      WHERE p.tenant_id = ? AND p.entry_id = ? AND p.state = 'reissuing' AND p.reissue_id = ? AND p.reissue_phase = ?
        AND p.reissue_old_allocation_id = ? AND k.tenant_id = p.tenant_id AND k.reservation_id = p.reissue_old_allocation_id
        AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL LIMIT 1`)
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), phase,
        assertPattern(reservationId, RESERVATION_ID), assertPattern(lockOwner, REVOKE_LOCK_OWNER), stamp(nowAt)).first();
    return row?.held === 1;
  }

  // Phase transitions are fenced by both the durable hold and the current
  // operator key lock. A stale caller cannot commit after a takeover.
  async function dispatchReissueEnd({ tenantId, entryId, reissueId, lockOwner, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET reissue_phase = 'end_dispatched', updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND state = 'reissuing' AND reissue_id = ? AND reissue_phase = 'acquired'
        AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k WHERE k.key_hash = license_pass_pool.reissue_id
          AND k.tenant_id = license_pass_pool.tenant_id AND k.reservation_id = license_pass_pool.reissue_old_allocation_id
          AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  async function confirmReissueEnd({ tenantId, entryId, reservationId, reissueId, lockOwner, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID), entry = assertPattern(entryId, ENTRY_ID);
    const reservation = assertPattern(reservationId, RESERVATION_ID), id = assertPattern(reissueId, HEX_64);
    const owner = assertPattern(lockOwner, REVOKE_LOCK_OWNER), at = stamp(updatedAt);
    const hold = `SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = ? AND p.entry_id = ? AND p.state = 'reissuing'
      AND p.reissue_id = ? AND p.reissue_phase = 'end_confirmed' AND p.reissue_old_allocation_id = ? AND p.updated_at = ?`;
    const results = await db.batch([
      db.prepare(`UPDATE license_pass_pool SET reissue_phase = 'end_confirmed', lease_state = 'not_leased', quarantine_reason = NULL, quarantined_at = NULL, updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND state = 'reissuing' AND reissue_id = ? AND reissue_phase = 'end_dispatched'
          AND reissue_old_allocation_id = ? AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k WHERE k.key_hash = ?
            AND k.tenant_id = ? AND k.reservation_id = ? AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)
          AND EXISTS (SELECT 1 FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id = r.tenant_id AND a.reservation_id = r.reservation_id
            WHERE r.tenant_id = license_pass_pool.tenant_id AND r.entry_id = license_pass_pool.entry_id AND r.license_id = license_pass_pool.license_id
              AND r.reservation_id = ? AND r.state = 'assigned' AND r.lease_code IS NOT NULL AND a.state = 'issued')`)
        .bind(at, tenant, entry, id, reservation, id, tenant, reservation, owner, at, reservation),
      db.prepare(`UPDATE license_pass_reservations SET state = 'released', lease_code = NULL, updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'assigned' AND EXISTS (${hold})`)
        .bind(at, tenant, reservation, entry, tenant, entry, id, reservation, at),
      db.prepare(`UPDATE license_pass_allocations SET state = 'released', reason = 'REVOKED_REISSUE', updated_at = ?, reconciled_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'issued' AND EXISTS (${hold})`)
        .bind(at, at, tenant, reservation, tenant, entry, id, reservation, at),
      db.prepare(`UPDATE license_pass_ready_leases SET state = 'expired', reservation_id = NULL, updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND state = 'claimed' AND reservation_id = ? AND EXISTS (${hold})`)
        .bind(at, tenant, entry, reservation, tenant, entry, id, reservation, at),
    ]);
    return results.slice(0, 3).every(result => changesOf(result) === 1);
  }

  async function quarantineReissueEnd({ tenantId, entryId, reissueId, lockOwner, updatedAt, notDispatched = false } = {}) {
    const at = stamp(updatedAt);
    const reason = notDispatched === true ? 'REISSUE_END_NOT_DISPATCHED' : 'UNCERTAIN_REVOKE';
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET state = 'quarantined_uncertain_create', quarantine_reason = ?,
      quarantined_at = ?, updated_at = ? WHERE tenant_id = ? AND entry_id = ? AND state = 'reissuing' AND reissue_id = ?
      AND reissue_phase = 'end_dispatched' AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k WHERE k.key_hash = license_pass_pool.reissue_id
        AND k.tenant_id = license_pass_pool.tenant_id AND k.reservation_id = license_pass_pool.reissue_old_allocation_id
        AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(reason, at, at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  async function resumeUncertainReissueEnd({ tenantId, entryId, reissueId, lockOwner, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET state = 'reissuing', updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND state = 'quarantined_uncertain_create' AND quarantine_reason = 'UNCERTAIN_REVOKE'
        AND reissue_id = ? AND reissue_phase = 'end_dispatched' AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k
          WHERE k.key_hash = license_pass_pool.reissue_id AND k.tenant_id = license_pass_pool.tenant_id
            AND k.reservation_id = license_pass_pool.reissue_old_allocation_id AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  // Dispatch is durable before the provider request. Only the current key
  // lock holder may advance or quarantine this attempt.
  async function dispatchReissueCreate({ tenantId, entryId, reissueId, lockOwner, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET reissue_phase = 'create_dispatched', create_dispatched_at = ?, reissue_create_outcome = NULL,
      create_lease_id_hash = NULL, create_start_at = NULL, create_end_at = NULL, updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND state = 'reissuing' AND reissue_id = ? AND reissue_phase = 'end_confirmed'
        AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k WHERE k.key_hash = license_pass_pool.reissue_id
          AND k.tenant_id = license_pass_pool.tenant_id AND k.reservation_id = license_pass_pool.reissue_old_allocation_id
          AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(at, at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  async function recordReissueCreateFacts({ tenantId, entryId, reissueId, lockOwner, updatedAt, createOutcome, createLeaseIdHash = null, createStartAt = null, createEndAt = null } = {}) {
    if (!['ok', 'unknown', 'refused'].includes(createOutcome)) throw invalid();
    const at = stamp(updatedAt);
    const hash = createLeaseIdHash === null ? null : assertPattern(createLeaseIdHash, HEX_64);
    const start = createStartAt === null ? null : stamp(createStartAt);
    const end = createEndAt === null ? null : stamp(createEndAt);
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET reissue_create_outcome = ?, create_lease_id_hash = ?,
      create_start_at = ?, create_end_at = ?, updated_at = ? WHERE tenant_id = ? AND entry_id = ? AND state = 'reissuing'
      AND reissue_id = ? AND reissue_phase = 'create_dispatched' AND reissue_create_outcome IS NULL
      AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k WHERE k.key_hash = license_pass_pool.reissue_id
        AND k.tenant_id = license_pass_pool.tenant_id AND k.reservation_id = license_pass_pool.reissue_old_allocation_id
        AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(createOutcome, hash, start, end, at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  async function quarantineReissueCreate({ tenantId, entryId, reissueId, lockOwner, updatedAt, outcome, createLeaseIdHash = null, createStartAt = null, createEndAt = null } = {}) {
    if (!['unknown', 'refused'].includes(outcome)) throw invalid();
    const at = stamp(updatedAt);
    const hash = createLeaseIdHash === null ? null : assertPattern(createLeaseIdHash, HEX_64);
    const start = createStartAt === null ? null : stamp(createStartAt);
    const end = createEndAt === null ? null : stamp(createEndAt);
    const reason = outcome === 'unknown' ? 'UNCERTAIN_CREATE' : 'REISSUE_CREATE_REFUSED';
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET state = 'quarantined_uncertain_create', quarantine_reason = ?,
      quarantined_at = ?, reissue_create_outcome = COALESCE(reissue_create_outcome, ?), create_lease_id_hash = COALESCE(create_lease_id_hash, ?), create_start_at = COALESCE(create_start_at, ?), create_end_at = COALESCE(create_end_at, ?), updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND state = 'reissuing' AND reissue_id = ? AND reissue_phase = 'create_dispatched'
        AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k WHERE k.key_hash = license_pass_pool.reissue_id
          AND k.tenant_id = license_pass_pool.tenant_id AND k.reservation_id = license_pass_pool.reissue_old_allocation_id
          AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(reason, at, outcome, hash, start, end, at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  async function resumeUncertainReissueCreate({ tenantId, entryId, reissueId, lockOwner, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET state = 'reissuing', updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND state = 'quarantined_uncertain_create' AND quarantine_reason = 'UNCERTAIN_CREATE'
        AND reissue_id = ? AND reissue_phase = 'create_dispatched' AND EXISTS (SELECT 1 FROM license_pass_operator_revoke_keys k
          WHERE k.key_hash = license_pass_pool.reissue_id AND k.tenant_id = license_pass_pool.tenant_id
            AND k.reservation_id = license_pass_pool.reissue_old_allocation_id AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL)`)
      .bind(at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reissueId, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), at).run()) === 1;
  }

  // The caller has attributed the readback to the dispatched create. Move the
  // claim and optional operator lead in the same batch as the new allocation.
  async function settleReissueCreate({ tenantId, entryId, reservationId, newReservationId, reissueId, lockOwner, updatedAt, leaseCode, leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, attributionConfirmed, termsSnapshot } = {}) {
    if (attributionConfirmed !== true) return false;
    const tenant = assertPattern(tenantId, TENANT_ID), entry = assertPattern(entryId, ENTRY_ID);
    const oldId = assertPattern(reservationId, RESERVATION_ID), newId = assertPattern(newReservationId, RESERVATION_ID);
    const id = assertPattern(reissueId, HEX_64), owner = assertPattern(lockOwner, REVOKE_LOCK_OWNER);
    const at = stamp(updatedAt), start = stamp(leaseStartAt), end = stamp(leaseEndAt);
    const code = assertPattern(leaseCode, LEASE_CODE);
    const share = integer(sharePercentage, 0, 100), uptime = integer(minUptimePercentage, 0, 100);
    const termsJson = termsSnapshot === undefined ? null : JSON.stringify(validatedPassTerms(termsSnapshot));
    if (termsSnapshot !== undefined && (termsSnapshot.sharePercentage !== share || termsSnapshot.minUptimePercentage !== uptime)) return false;
    const latest = new Date(at); latest.setUTCFullYear(latest.getUTCFullYear() + 1);
    if (newId === oldId || end <= at || end > latest.toISOString() || start > at) return false;
    const old = await db.prepare(`SELECT claim_hash FROM license_pass_reservations WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'released' AND lease_code IS NULL`).bind(tenant, entry, oldId).first();
    if (!old) return false;
    const hashText = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))), byte => byte.toString(16).padStart(2, '0')).join('');
    const codeHash = await hashText(code);
    const retiredHash = await hashText(`license-pass-reissue-retired:${tenant}:${oldId}:${newId}`);
    const envelope = await encryptReservationLeaseCode(tenant, newId, code);
    const guard = `SELECT 1 FROM license_pass_pool p JOIN license_pass_operator_revoke_keys k ON k.key_hash = p.reissue_id
      WHERE p.tenant_id = ? AND p.entry_id = ? AND p.state = 'reissuing' AND p.reissue_phase = 'create_dispatched'
        AND p.reissue_id = ? AND p.reissue_old_allocation_id = ? AND p.reissue_old_code_hash IS NOT NULL AND p.reissue_old_code_hash <> ?
        AND (p.reissue_create_outcome IS NULL OR p.reissue_create_outcome IN ('ok', 'unknown')) AND k.tenant_id = p.tenant_id AND k.reservation_id = p.reissue_old_allocation_id
        AND k.lock_owner = ? AND k.lock_until > ? AND k.result_json IS NULL`;
    const guardArgs = [tenant, entry, id, oldId, codeHash, owner, at];
    const results = await db.batch([
      db.prepare(`UPDATE license_pass_reservations SET claim_hash = ? WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'released' AND claim_hash = ?
        AND EXISTS (SELECT 1 FROM license_pass_allocations a WHERE a.tenant_id = ? AND a.reservation_id = ? AND a.state = 'released' AND a.reason = 'REVOKED_REISSUE')
        AND EXISTS (${guard})`).bind(retiredHash, tenant, entry, oldId, old.claim_hash, tenant, oldId, ...guardArgs),
      db.prepare(`INSERT INTO license_pass_reservations (tenant_id, reservation_id, widget_id, entry_id, license_id, alias, claim_hash, state, lease_code, created_at, expires_at, updated_at, terms_json, owner_subject_id, owner_wallet_address, selected_group_id, scalable_mode, config_revision, inventory_revision)
        SELECT tenant_id, ?, widget_id, entry_id, license_id, alias, ?, 'assigned', ?, ?, ?, ?, COALESCE(?, terms_json), owner_subject_id, owner_wallet_address, selected_group_id, scalable_mode, config_revision, inventory_revision
        FROM license_pass_reservations WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'released' AND claim_hash = ? AND EXISTS (${guard})`)
        .bind(newId, old.claim_hash, envelope, at, end, at, termsJson, tenant, entry, oldId, retiredHash, ...guardArgs),
      db.prepare(`INSERT INTO license_pass_allocations (tenant_id, reservation_id, state, reason, lease_start_at, lease_end_at, share_percentage, min_uptime_percentage, created_at, updated_at, owner_subject_id, owner_wallet_address, reissued_from)
        SELECT tenant_id, reservation_id, 'issued', 'READBACK_CONFIRMED', ?, ?, ?, ?, ?, ?, owner_subject_id, owner_wallet_address, ?
        FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? AND state = 'assigned' AND EXISTS (${guard})`)
        .bind(start, end, share, uptime, at, at, oldId, tenant, newId, ...guardArgs),
      db.prepare(`UPDATE license_pass_operator_leads SET reservation_id = ? WHERE tenant_id = ? AND reservation_id = ?
        AND EXISTS (SELECT 1 FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id = ? AND reissued_from = ?) AND EXISTS (${guard})`)
        .bind(newId, tenant, oldId, tenant, newId, oldId, ...guardArgs),
      db.prepare(`UPDATE license_pass_pool SET state = 'assigned', lease_state = 'awaiting_claim', quarantine_reason = NULL, quarantined_at = NULL, updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND EXISTS (${guard}) AND EXISTS (SELECT 1 FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id = ? AND reissued_from = ? AND state = 'issued')`)
        .bind(at, tenant, entry, ...guardArgs, tenant, newId, oldId),
    ]);
    return [0, 1, 2, 4].every(index => changesOf(results[index]) === 1);
  }

  async function readRevocation({ tenantId, reservationId } = {}) {
    if (!(await revocationSchemaAvailable())) throw new ProviderError("LICENSE_PASS_REVOKE_DISABLED", 503);
    const row = await db.prepare("SELECT state, reason_code, revoked_at, lock_until, attempt_count FROM license_pass_revocations WHERE tenant_id = ? AND reservation_id = ? LIMIT 1")
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID)).first();
    if (!row) return null;
    return { state: row.state, reasonCode: row.reason_code, revokedAt: row.revoked_at ?? null, lockUntil: row.lock_until ?? null, attemptCount: row.attempt_count };
  }

  async function operatorRevokeKey({ keyHash }) {
    const row = await db.prepare(`SELECT target_hash, tenant_id, reservation_id, result_json FROM license_pass_operator_revoke_keys WHERE key_hash = ?`).bind(assertPattern(keyHash, HEX_64)).first();
    return row ? { targetHash: row.target_hash, tenantId: row.tenant_id, reservationId: row.reservation_id, resultJson: row.result_json } : null;
  }
  async function reserveOperatorRevokeKey({ keyHash, targetHash, createdAt, lockOwner, lockUntil }) {
    await db.prepare(`INSERT OR IGNORE INTO license_pass_operator_revoke_keys (key_hash, target_hash, created_at) VALUES (?, ?, ?)`)
      .bind(assertPattern(keyHash, HEX_64), assertPattern(targetHash, HEX_64), stamp(createdAt)).run();
    const row = await operatorRevokeKey({ keyHash });
    if (!row || row.targetHash !== targetHash || row.resultJson) return { ...row, acquired: false };
    const acquired = changesOf(await db.prepare(`UPDATE license_pass_operator_revoke_keys SET lock_owner = ?, lock_until = ?
      WHERE key_hash = ? AND target_hash = ? AND result_json IS NULL AND (lock_until IS NULL OR lock_until <= ?)`)
      .bind(assertPattern(lockOwner, REVOKE_LOCK_OWNER), stamp(lockUntil), keyHash, targetHash, stamp(createdAt)).run()) === 1;
    return { ...await operatorRevokeKey({ keyHash }), acquired };
  }
  async function bindOperatorRevokeKey({ keyHash, targetHash, lockOwner, tenantId, reservationId }) {
    const changed = changesOf(await db.prepare(`UPDATE license_pass_operator_revoke_keys SET tenant_id = ?, reservation_id = ?
      WHERE key_hash = ? AND target_hash = ? AND lock_owner = ? AND (tenant_id IS NULL OR (tenant_id = ? AND reservation_id = ?))`)
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID), assertPattern(keyHash, HEX_64), assertPattern(targetHash, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER), tenantId, reservationId).run());
    return changed === 1;
  }
  async function finishOperatorRevokeKey({ keyHash, targetHash, lockOwner, result }) {
    const terminal = ['dry_run', 'revoked', 'refused', 'reissued'].includes(result.status);
    const resultJson = terminal ? JSON.stringify(result) : null;
    return changesOf(await db.prepare(`UPDATE license_pass_operator_revoke_keys SET result_status = ?, reason_code = ?, result_json = ?, lock_owner = NULL, lock_until = NULL
      WHERE key_hash = ? AND target_hash = ? AND lock_owner = ? AND result_json IS NULL`)
      .bind(terminal ? result.status : null, terminal ? result.reasonCode ?? null : null, resultJson, assertPattern(keyHash, HEX_64), assertPattern(targetHash, HEX_64), assertPattern(lockOwner, REVOKE_LOCK_OWNER)).run()) === 1;
  }
  async function beginOperatorRevokeAudit({ auditId, targetType, target, reason, dryRun, keyHash, startedAt }) {
    await db.prepare(`INSERT INTO license_pass_operator_revoke_audit (audit_id, actor_label, target_type, target, reason, dry_run, status, idempotency_key_hash, started_at, provider_end_called)
      VALUES (?, 'operator', ?, ?, ?, ?, 'unknown_retry', ?, ?, 0)`)
      .bind(auditId, targetType, target, reason, dryRun ? 1 : 0, keyHash, stamp(startedAt)).run();
    return true;
  }
  async function markOperatorRevokeEnd({ auditId }) {
    return changesOf(await db.prepare(`UPDATE license_pass_operator_revoke_audit SET provider_end_called = 1 WHERE audit_id = ? AND finished_at IS NULL`).bind(auditId).run()) === 1;
  }
  async function finishOperatorRevokeAudit({ auditId, status, reasonCode, finishedAt }) {
    return changesOf(await db.prepare(`UPDATE license_pass_operator_revoke_audit SET status = ?, reason_code = ?, finished_at = ? WHERE audit_id = ? AND finished_at IS NULL`)
      .bind(status, reasonCode, stamp(finishedAt), auditId).run()) === 1;
  }
  async function bindOperatorLead({ leadId, tenantId, reservationId, createdAt }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(leadId ?? "")) return false;
    const result = await db.prepare(`INSERT OR IGNORE INTO license_pass_operator_leads (lead_id, tenant_id, reservation_id, created_at)
      SELECT ?, tenant_id, reservation_id, ? FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? AND state = 'assigned'`)
      .bind(leadId.toLowerCase(), stamp(createdAt), assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID)).run();
    return changesOf(result) === 1;
  }
  async function operatorReservation({ tenantId, reservationId }) {
    const row = await db.prepare(`SELECT r.tenant_id, r.reservation_id, p.state AS pool_state FROM license_pass_reservations r
      JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id WHERE r.tenant_id = ? AND r.reservation_id = ?`)
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID)).first();
    return row ? { tenantId: row.tenant_id, reservationId: row.reservation_id, poolState: row.pool_state } : null;
  }

  async function resolveOperatorRevoke({ licenseId = null, leadId = null, allocationId = null } = {}) {
    const sql = `SELECT r.tenant_id, r.reservation_id, r.state AS reservation_state, p.state AS pool_state
      FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id = r.tenant_id AND a.reservation_id = r.reservation_id
      JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id AND p.license_id = r.license_id
      WHERE ${leadId ? "EXISTS (SELECT 1 FROM license_pass_operator_leads l WHERE l.lead_id = ? AND l.tenant_id = r.tenant_id AND l.reservation_id = r.reservation_id)" : "r.license_id = ?"}
      AND (? IS NULL OR r.reservation_id = ?) AND (r.state = 'assigned' OR (r.state = 'released' AND a.reason LIKE 'REVOKED_%'))
      ORDER BY CASE WHEN r.state = 'assigned' THEN 0 ELSE 1 END, r.updated_at DESC LIMIT 2`;
    const rows = rowsOf(await db.prepare(sql).bind(leadId ? leadId.toLowerCase() : licenseId, allocationId, allocationId).all());
    if (rows.length === 0 || (rows.length > 1 && !(rows[0].reservation_state === "assigned" && rows[1].reservation_state === "released"))) return null;
    return { tenantId: rows[0].tenant_id, reservationId: rows[0].reservation_id, poolState: rows[0].pool_state };
  }

  async function readSafeRevocation({ tenantId, reservationId } = {}) {
    return db.prepare(`SELECT provider_attempted_at, provider_succeeded_at FROM license_pass_revocations WHERE tenant_id = ? AND reservation_id = ?`)
      .bind(assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID)).first();
  }

  async function noteRevocationProviderSuccess({ tenantId, reservationId, lockOwner, succeededAt } = {}) {
    const at = stamp(succeededAt);
    return changesOf(await db.prepare(`UPDATE license_pass_revocations SET provider_succeeded_at = ?, updated_at = ? WHERE tenant_id = ? AND reservation_id = ? AND lock_owner = ? AND state = 'pending' AND provider_attempted_at IS NOT NULL`)
      .bind(at, at, assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID), assertPattern(lockOwner, REVOKE_LOCK_OWNER)).run()) === 1;
  }

  async function noteRevocationReadbackConfirmed({ tenantId, reservationId, lockOwner, confirmedAt } = {}) {
    const at = stamp(confirmedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_revocations SET provider_confirmed_at = ?, updated_at = ?
      WHERE tenant_id = ? AND reservation_id = ? AND lock_owner = ? AND state = 'pending' AND provider_attempted_at IS NOT NULL`)
      .bind(at, at, assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID), assertPattern(lockOwner, REVOKE_LOCK_OWNER)).run()) === 1;
  }

  async function quarantineUncertainRevoke({ tenantId, entryId, reservationId, lockOwner, updatedAt } = {}) {
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_pool SET state = 'quarantined_uncertain_create', quarantine_reason = 'UNCERTAIN_REVOKE', quarantined_at = ?, updated_at = ?
      WHERE tenant_id = ? AND entry_id = ? AND (state = 'assigned' OR (state = 'quarantined_uncertain_create' AND quarantine_reason = 'UNCERTAIN_REVOKE')) AND reservation_id IS NULL
      AND EXISTS (SELECT 1 FROM license_pass_revocations WHERE tenant_id = ? AND reservation_id = ? AND lock_owner = ? AND state = 'pending')`)
      .bind(at, at, assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID), assertPattern(lockOwner, REVOKE_LOCK_OWNER)).run()) === 1;
  }

  async function acquireRevocationLock({ tenantId, reservationId, reasonCode, lockOwner, lockUntil, nowAt } = {}) {
    if (!(await revocationSchemaAvailable())) throw new ProviderError("LICENSE_PASS_REVOKE_DISABLED", 503);
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const owner = assertPattern(lockOwner, REVOKE_LOCK_OWNER);
    const reason = revokeReasonCode(reasonCode);
    const now = stamp(nowAt);
    const until = stamp(lockUntil);
    if (until <= now) throw invalid();
    const reissueSchema = rowsOf(await db.prepare("PRAGMA table_info(license_pass_pool)").all()).some(column => column.name === "reissue_id");
    // Only an issued reservation can open a revoke, and an expired lock is the
    // only one a new request may take over. A terminal row is never reopened.
    const row = await db.prepare(`INSERT INTO license_pass_revocations (
        tenant_id, reservation_id, reason_code, state, lock_owner, lock_until, attempt_count, provider_attempted_at, revoked_at, created_at, updated_at
      )
      SELECT r.tenant_id, r.reservation_id, ?, 'pending', ?, ?, 1, NULL, NULL, ?, ?
      FROM license_pass_reservations r
      WHERE r.tenant_id = ? AND r.reservation_id = ? AND r.state = 'assigned' AND r.lease_code IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id AND (p.state = 'reissuing' ${reissueSchema ? "OR (p.state = 'quarantined_uncertain_create' AND p.quarantine_reason = 'UNCERTAIN_REVOKE' AND p.reissue_id IS NOT NULL)" : ""}))
      ON CONFLICT (tenant_id, reservation_id) DO UPDATE SET
        reason_code = excluded.reason_code, lock_owner = excluded.lock_owner, lock_until = excluded.lock_until,
        attempt_count = MIN(license_pass_revocations.attempt_count + 1, 1000000), updated_at = excluded.updated_at
      WHERE license_pass_revocations.state = 'pending' AND license_pass_revocations.lock_until <= excluded.updated_at
      RETURNING lock_owner`).bind(reason, owner, until, now, now, tenant, id).first();
    return row?.lock_owner === owner;
  }

  async function noteRevocationProviderAttempt({ tenantId, reservationId, lockOwner, attemptedAt } = {}) {
    if (!(await revocationSchemaAvailable())) return false;
    const at = stamp(attemptedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_revocations SET provider_attempted_at = ?, updated_at = ?
      WHERE tenant_id = ? AND reservation_id = ? AND state = 'pending' AND lock_owner = ?`)
      .bind(at, at, assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID), assertPattern(lockOwner, REVOKE_LOCK_OWNER)).run()) === 1;
  }

  async function releaseRevocationLock({ tenantId, reservationId, lockOwner, updatedAt } = {}) {
    if (!(await revocationSchemaAvailable())) return false;
    const at = stamp(updatedAt);
    return changesOf(await db.prepare(`UPDATE license_pass_revocations SET lock_until = ?, updated_at = ?
      WHERE tenant_id = ? AND reservation_id = ? AND state = 'pending' AND lock_owner = ?`)
      .bind(at, at, assertPattern(tenantId, TENANT_ID), assertPattern(reservationId, RESERVATION_ID), assertPattern(lockOwner, REVOKE_LOCK_OWNER)).run()) === 1;
  }

  /**
   * The single release batch. Statement one carries every precondition (the
   * held lock, the assigned reservation with its code, the issued allocation,
   * the assigned pool row for the same license). Every later statement is
   * conditioned on statement one having landed at this exact stamp, so the
   * batch either moves all rows or none. `claim_hash` is not touched: the same
   * request key can never be admitted again.
   */
  async function revokeIssuedReservation({ tenantId, entryId, reservationId, licenseId, reason, poolLeaseState, lockOwner, updatedAt, safeReadback = false, cooldownUntil = null } = {}) {
    if (!(await revocationSchemaAvailable())) throw new ProviderError("LICENSE_PASS_REVOKE_DISABLED", 503);
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const license = assertPattern(licenseId, LICENSE_ID);
    const owner = assertPattern(lockOwner, REVOKE_LOCK_OWNER);
    if (!LICENSE_PASS_REVOKED_REASONS.includes(reason) || !REVOKE_POOL_LEASE_STATES.has(poolLeaseState)) throw invalid();
    const at = stamp(updatedAt);
    const released = `SELECT 1 FROM license_pass_reservations r
      WHERE r.tenant_id = ? AND r.reservation_id = ? AND r.state = 'released' AND r.lease_code IS NULL AND r.updated_at = ?`;
    const statements = [
      db.prepare(`UPDATE license_pass_reservations SET state = 'released', lease_code = NULL, updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND entry_id = ? AND license_id = ? AND state = 'assigned' AND lease_code IS NOT NULL
          AND EXISTS (SELECT 1 FROM license_pass_allocations a WHERE a.tenant_id = license_pass_reservations.tenant_id AND a.reservation_id = license_pass_reservations.reservation_id AND a.state = 'issued')
          AND EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = license_pass_reservations.tenant_id AND p.entry_id = license_pass_reservations.entry_id AND p.license_id = license_pass_reservations.license_id AND ${safeReadback ? "(p.state = 'assigned' OR (p.state = 'quarantined_uncertain_create' AND p.quarantine_reason = 'UNCERTAIN_REVOKE'))" : "p.state = 'assigned'"} AND p.reservation_id IS NULL)
          AND EXISTS (SELECT 1 FROM license_pass_revocations v WHERE v.tenant_id = license_pass_reservations.tenant_id AND v.reservation_id = license_pass_reservations.reservation_id AND v.state = 'pending' AND v.lock_owner = ? ${safeReadback ? "AND (v.provider_succeeded_at IS NOT NULL OR v.provider_confirmed_at IS NOT NULL)" : ""})`)
        .bind(at, tenant, id, entry, license, owner),
      db.prepare(`UPDATE license_pass_allocations SET state = 'released', reason = ?, updated_at = ?, reconciled_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'issued' AND EXISTS (${released})`)
        .bind(reason, at, at, tenant, id, tenant, id, at),
      safeReadback
        ? db.prepare(`UPDATE license_pass_pool SET state = 'cooldown', cooldown_until = ?, quarantine_reason = NULL, quarantined_at = NULL, lease_state = ?, reservation_id = NULL, reserved_until = NULL, updated_at = ?
            WHERE tenant_id = ? AND entry_id = ? AND license_id = ? AND (state = 'assigned' OR (state = 'quarantined_uncertain_create' AND quarantine_reason = 'UNCERTAIN_REVOKE')) AND reservation_id IS NULL AND EXISTS (${released})`)
          .bind(stamp(cooldownUntil), poolLeaseState, at, tenant, entry, license, tenant, id, at)
        : db.prepare(`UPDATE license_pass_pool SET state = 'available', lease_state = ?, reservation_id = NULL, reserved_until = NULL, updated_at = ?
            WHERE tenant_id = ? AND entry_id = ? AND license_id = ? AND state = 'assigned' AND reservation_id IS NULL AND EXISTS (${released})`)
          .bind(poolLeaseState, at, tenant, entry, license, tenant, id, at),
      db.prepare(`UPDATE license_pass_revocations SET state = 'revoked', revoked_at = ?, lock_owner = NULL, lock_until = NULL, updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND state = 'pending' AND lock_owner = ? AND EXISTS (${released})`)
        .bind(at, at, tenant, id, owner, tenant, id, at),
    ];
    if (await readyLeaseSchemaAvailable()) {
      statements.push(db.prepare(`UPDATE license_pass_ready_leases SET state = 'expired', reservation_id = NULL, updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND state = 'claimed' AND reservation_id = ? AND EXISTS (${released})`)
        .bind(at, tenant, entry, id, tenant, id, at));
    }
    const results = await db.batch(statements);
    const moved = changesOf(results[0]) === 1 && changesOf(results[1]) === 1 && changesOf(results[2]) === 1 && changesOf(results[3]) === 1;
    return moved ? { revoked: true, revokedAt: at } : { revoked: false, revokedAt: null };
  }

  async function markPoolOccupancy({ tenantId, widgetId, updatedAt, boundLicenseIds = [], availableLicenseIds = [] } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const updated = stamp(updatedAt);
    const bound = [...new Set(boundLicenseIds)].filter(id => LICENSE_ID.test(id));
    const available = [...new Set(availableLicenseIds)].filter(id => LICENSE_ID.test(id) && !bound.includes(id));
    const statements = [];
    for (let index = 0; index < bound.length; index += 100) {
      statements.push(db.prepare(POOL_MARK_BOUND).bind(updated, tenant, widget, JSON.stringify(bound.slice(index, index + 100))));
    }
    for (let index = 0; index < available.length; index += 100) {
      statements.push(db.prepare(POOL_MARK_AVAILABLE).bind(updated, tenant, widget, JSON.stringify(available.slice(index, index + 100))));
    }
    if (statements.length === 0) return true;
    try { await db.batch(statements); } catch { return false; }
    return true;
  }

  async function acquireQuarantineSweep({ owner, nowAt, until }) {
    return changesOf(await db.prepare(`UPDATE license_pass_reconcile_scheduler SET lock_owner=?, lock_until=?
      WHERE id=1 AND (lock_owner IS NULL OR lock_until<=?) AND next_read_at<=?`).bind(owner, until, nowAt, nowAt).run()) === 1;
  }
  async function releaseQuarantineSweep({ owner }) {
    await db.prepare(`UPDATE license_pass_reconcile_scheduler SET lock_owner=NULL, lock_until=NULL WHERE id=1 AND lock_owner=?`).bind(owner).run();
  }
  async function reserveQuarantineRead({ owner, nowAt, nextAt }) {
    return changesOf(await db.prepare(`UPDATE license_pass_reconcile_scheduler SET next_read_at=? WHERE id=1 AND lock_owner=? AND lock_until>? AND next_read_at<=?`).bind(nextAt, owner, nowAt, nowAt).run()) === 1;
  }
  async function deferQuarantineRead({ owner, nextAt }) {
    await db.prepare(`UPDATE license_pass_reconcile_scheduler SET next_read_at=MAX(next_read_at, ?) WHERE id=1 AND lock_owner=?`).bind(nextAt, owner).run();
  }
  async function listQuarantineDue({ nowAt, initialCutoff, limit }) {
    const result = await db.prepare(`SELECT tenant_id, entry_id, license_id, state, updated_at, quarantined_at, cooldown_until, quarantine_reason, create_start_at, create_lease_id_hash, reconcile_null_reads, reconcile_first_null_at, reconcile_last_read_at, reconcile_next_at
      FROM license_pass_pool WHERE (state='quarantined_uncertain_create' AND COALESCE(quarantine_reason,'') NOT IN ('FOREIGN_LEASE','ADOPTED_PENDING_ADMIN','UNCERTAIN_REVOKE') AND ((reconcile_next_at IS NOT NULL AND reconcile_next_at<=?) OR (reconcile_next_at IS NULL AND quarantined_at<=?))) OR (state='cooldown' AND cooldown_until IS NOT NULL AND cooldown_until<=? AND (reconcile_next_at IS NULL OR reconcile_next_at<=?)) ORDER BY COALESCE(reconcile_next_at, quarantined_at, cooldown_until), entry_id LIMIT ?`).bind(nowAt, initialCutoff, nowAt, nowAt, limit).all();
    return rowsOf(result).map(row => ({ tenantId:row.tenant_id, entryId:row.entry_id, licenseId:row.license_id, state:row.state, updatedAt:row.updated_at, quarantinedAt:row.quarantined_at, cooldownUntil:row.cooldown_until, reason:row.quarantine_reason, createStartAt:row.create_start_at, createLeaseIdHash:row.create_lease_id_hash, nullReads:row.reconcile_null_reads, firstNullAt:row.reconcile_first_null_at, lastReadAt:row.reconcile_last_read_at, nextAt:row.reconcile_next_at }));
  }
  async function settleQuarantineRead({ owner, entry, nowAt, state, reason, nullReads, firstNullAt, nextAt, lease }) {
    const lock = `EXISTS (SELECT 1 FROM license_pass_reconcile_scheduler WHERE id=1 AND lock_owner=? AND lock_until>?)`;
    const statements = [db.prepare(`UPDATE license_pass_pool SET state=?, lease_state=CASE WHEN ?='available' THEN 'not_leased' ELSE lease_state END,
      quarantined_at=CASE WHEN state='cooldown' AND ?='quarantined_uncertain_create' THEN ? WHEN ?='quarantined_uncertain_create' THEN COALESCE(quarantined_at, ?) ELSE quarantined_at END,
      create_start_at=CASE WHEN state='cooldown' AND ?='quarantined_uncertain_create' THEN NULL ELSE create_start_at END, create_lease_id_hash=CASE WHEN state='cooldown' AND ?='quarantined_uncertain_create' THEN NULL ELSE create_lease_id_hash END, create_dispatched_at=CASE WHEN state='cooldown' AND ?='quarantined_uncertain_create' THEN NULL ELSE create_dispatched_at END, create_end_at=CASE WHEN state='cooldown' AND ?='quarantined_uncertain_create' THEN NULL ELSE create_end_at END,
      quarantine_reason=?, reconcile_null_reads=CASE WHEN ?='available' THEN 0 ELSE ? END, reconcile_first_null_at=CASE WHEN ?='available' THEN NULL ELSE ? END, reconcile_last_read_at=CASE WHEN ?='available' THEN NULL ELSE ? END, reconcile_next_at=CASE WHEN ?='available' THEN NULL ELSE ? END, updated_at=?
      WHERE tenant_id=? AND entry_id=? AND state=? AND updated_at=? AND COALESCE(quarantine_reason,'') <> 'UNCERTAIN_REVOKE' AND ${lock}`).bind(state,state,state,nowAt,state,nowAt,state,state,state,state,reason,state,nullReads,state,firstNullAt,state,nowAt,state,nextAt,nowAt,entry.tenantId,entry.entryId,entry.state,entry.updatedAt,owner,nowAt)];
    if (reason === 'ADOPTED_PENDING_ADMIN' || reason === 'FOREIGN_LEASE') statements.push(db.prepare(`UPDATE license_pass_allocations SET reason=?, lease_start_at=?, lease_end_at=?, updated_at=?, reconciled_at=? WHERE tenant_id=? AND reservation_id=(SELECT r.reservation_id FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id WHERE r.tenant_id=? AND r.entry_id=? AND a.state='ambiguous' ORDER BY r.created_at DESC, r.reservation_id DESC LIMIT 1) AND state='ambiguous' AND EXISTS (SELECT 1 FROM license_pass_pool WHERE tenant_id=? AND entry_id=? AND quarantine_reason=? AND updated_at=?) AND ${lock}`).bind(reason,lease?.startAt ?? null,lease?.endAt ?? null,nowAt,nowAt,entry.tenantId,entry.tenantId,entry.entryId,entry.tenantId,entry.entryId,reason,nowAt,owner,nowAt));
    if (state === 'available' && entry.state === 'quarantined_uncertain_create') statements.push(db.prepare(`UPDATE license_pass_allocations SET state='released', reason='RECONCILE_CONFIRMED_ABSENT', updated_at=?, reconciled_at=? WHERE tenant_id=? AND state='ambiguous' AND reservation_id=(SELECT r.reservation_id FROM license_pass_reservations r JOIN license_pass_allocations a ON a.tenant_id=r.tenant_id AND a.reservation_id=r.reservation_id WHERE r.tenant_id=? AND r.entry_id=? AND a.state='ambiguous' ORDER BY r.created_at DESC, r.reservation_id DESC LIMIT 1) AND EXISTS (SELECT 1 FROM license_pass_pool WHERE tenant_id=? AND entry_id=? AND state='available' AND updated_at=?) AND ${lock}`).bind(nowAt,nowAt,entry.tenantId,entry.tenantId,entry.entryId,entry.tenantId,entry.entryId,nowAt,owner,nowAt));
    const result = await db.batch(statements);
    return changesOf(result[0]) === 1;
  }

  async function recordCreateFacts({ tenantId, entryId, reservationId, createDispatchedAt, createLeaseIdHash = null, createStartAt = null, createEndAt = null } = {}) {
    const result = await db.prepare(`UPDATE license_pass_pool SET create_dispatched_at = ?, create_lease_id_hash = ?, create_start_at = ?, create_end_at = ? WHERE tenant_id = ? AND entry_id = ? AND ((state = 'reserved' AND reservation_id = ?) OR (state = 'available' AND reservation_id IS NULL AND ? IS NULL))`).bind(createDispatchedAt, createLeaseIdHash, createStartAt, createEndAt, tenantId, entryId, reservationId, reservationId ?? null).run();
    return changesOf(result) === 1;
  }

  async function quarantineUncertainCreate({ tenantId, entryId, reservationId, updatedAt } = {}) {
    const result = await db.prepare(`UPDATE license_pass_pool SET state = 'quarantined_uncertain_create', reservation_id = NULL, reserved_until = NULL, quarantined_at = ?, quarantine_reason = 'UNCERTAIN_CREATE', reconcile_null_reads=0, reconcile_first_null_at=NULL, reconcile_last_read_at=NULL, reconcile_next_at=NULL, updated_at = ? WHERE tenant_id = ? AND entry_id = ? AND ((state = 'reserved' AND reservation_id = ?) OR (state = 'available' AND reservation_id IS NULL AND ? IS NULL))`).bind(updatedAt, updatedAt, tenantId, entryId, reservationId ?? null, reservationId ?? null).run();
    return changesOf(result) === 1;
  }

  async function isUncertainCreateQuarantined({ tenantId, entryId } = {}) {
    const row = await db.prepare(`SELECT state FROM license_pass_pool WHERE tenant_id = ? AND entry_id = ?`).bind(tenantId, entryId).first();
    return row?.state === 'quarantined_uncertain_create';
  }

  async function retirePoolEntry({ tenantId, entryId, reservationId, updatedAt } = {}) {
    const values = [stamp(updatedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID), assertPattern(reservationId, RESERVATION_ID)];
    return changesOf(await db.prepare(POOL_RETIRE).bind(...values).run()) === 1;
  }

  async function readReservationById(reservationId) {
    // NOT tenant-scoped: this is the anonymous pass read's global id lookup, and
    // the id is a random 36-character mint the caller received only by claiming,
    // so the id itself is the whole capability.
    const id = assertPattern(reservationId, RESERVATION_ID);
    const row = await (await readStatement(RESERVATION_SELECT_ONE)).bind(id).first();
    return readOneReservation(row);
  }

  async function readReservationByIdForTenant({ tenantId, reservationId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    return readOneReservation(await (await readStatement(RESERVATION_SELECT_BY_TENANT_ID)).bind(tenant, id).first());
  }

  async function readReservationIdentityById(reservationId) {
    const id = assertPattern(reservationId, RESERVATION_ID);
    const row = await (await readStatement(RESERVATION_IDENTITY_BY_ID)).bind(id).first();
    return row ? { tenantId: assertPattern(row.tenant_id, TENANT_ID), widgetId: assertPattern(row.widget_id, WIDGET_ID) } : null;
  }

  async function readReservationByProof({ tenantId, widgetId, reservationId, claimHash } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const hash = assertPattern(claimHash, HEX_64);
    return readOneReservation(await (await readStatement(RESERVATION_SELECT_BY_PROOF)).bind(tenant, widget, id, hash).first());
  }

  async function readReservationByClaim({ tenantId, widgetId, claimHash } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const hash = assertPattern(claimHash, HEX_64);
    const row = await (await readStatement(RESERVATION_SELECT_BY_CLAIM)).bind(tenant, widget, hash).first();
    return readOneReservation(row);
  }

  async function listReservations(tenantId, { limit, widgetId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const result = widgetId ? await (await readStatement(`SELECT ${RESERVATION_COLUMNS} FROM license_pass_reservations WHERE tenant_id = ? AND widget_id = ? ORDER BY created_at DESC,reservation_id DESC LIMIT ?`)).bind(tenant, assertPattern(widgetId, WIDGET_ID), assertLimit(limit)).all() : await (await readStatement(RESERVATION_SELECT_TENANT)).bind(tenant, assertLimit(limit)).all();
    return readManyReservations(result);
  }

  async function insertReservation({ reservation, job } = {}) {
    const reservationVals = await reservationValues(reservation, encryptReservationLeaseCode);
    const jobVals = jobValues(job);
    const walletSchema = await walletSchemaAvailable();
    if (!walletSchema && (reservationVals[12] !== null || reservationVals[13] !== null || reservationVals[14] !== null || jobVals[8] !== null || jobVals[9] !== null)) throw new Error("LICENSE_PASS_WALLET_SCHEMA_REQUIRED");
    // The reservation and its job are one fact, so they are one batch: both rows
    // land or neither does, and a retry cannot leave a reservation without the
    // work it needs.
    try {
      await db.batch([
        db.prepare(walletSchema ? RESERVATION_INSERT : `INSERT INTO license_pass_reservations (${RESERVATION_INSERT_COLUMNS_BASE}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(...(walletSchema ? reservationVals : reservationVals.slice(0, 12))),
        db.prepare(walletSchema ? JOB_INSERT_WALLET : JOB_INSERT)
          .bind(...(walletSchema ? jobVals : jobVals.slice(0, 8))),
        db.prepare(walletSchema ? ALLOCATION_INSERT_FROM_RESERVATION : ALLOCATION_INSERT_FROM_RESERVATION_BASE).bind(reservationVals[0], reservationVals[1]),
      ]);
      return { inserted: true, existing: null };
    } catch (error) {
      // The one documented conflict is a replay: the same `(widget_id,
      // claim_hash)` was already claimed, so the unique index refused the insert.
      // Distinguish it from a genuine storage failure by reading the winner back;
      // if there is no winner, the batch failed for a reason that is not a
      // replay and must be reported as the failure it was.
      const existing = await readReservationByClaim({ tenantId: reservationVals[0], widgetId: reservationVals[2], claimHash: reservationVals[6] });
      if (existing) return { inserted: false, existing };
      throw error;
    }
  }

  async function expireReservations(nowIso) {
    const now = stamp(nowIso);
    // At most 500 rows per sweep. The bound exists so one call has bounded work;
    // each 100-row transaction below settles all three durable facts without
    // exceeding D1's batch statement limit. Expired rows stop matching
    // `state = 'reserved'`, so each pass strictly shrinks the backlog until it
    // is empty.
    // A prepared code already belongs to its original claimant. Its delivery
    // timeout must not release that ownership or strand the encrypted stock.
    const expirySql = await readyLeaseSchemaAvailable()
      ? RESERVATION_SELECT_EXPIRED.replace("AND expires_at <= ?", `AND expires_at <= ? AND NOT EXISTS (
          SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id=license_pass_reservations.tenant_id
            AND r.reservation_id=license_pass_reservations.reservation_id AND r.state='claimed')`)
      : RESERVATION_SELECT_EXPIRED;
    const result = await db.prepare(expirySql).bind(now, SWEEP_LIMIT).all();
    // Only the two identifiers the sweep settles by are read. A `reserved` row
    // carries no lease code, so there is nothing here to open and the sweep never
    // needs the storage key.
    const rows = rowsOf(result).map((row) => ({
      tenantId: assertPattern(row?.tenant_id, TENANT_ID),
      reservationId: assertPattern(row?.reservation_id, RESERVATION_ID),
      expiresAt: stamp(row?.expires_at),
      inFlight: row.updated_at > row.created_at,
      entryId: assertPattern(row.entry_id, ENTRY_ID),
    }));
    // Keep each transaction below D1's 1,000-statement batch ceiling while
    // settling reservation, pool, and allocation facts together. The candidate
    // list is bounded to 500 and chunks of 100 keep the per-statement bind lists
    // representative of D1's parameter limits.
    for (const group of chunk(rows, MAX_IN_CLAUSE)) {
      await db.batch(group.flatMap((row) => row.inFlight ? [
        db.prepare(`UPDATE license_pass_pool SET state = 'disabled', reservation_id = NULL, reserved_until = NULL, updated_at = ? WHERE tenant_id = ? AND entry_id = ? AND reservation_id = ? AND state = 'reserved' AND reserved_until = ? AND reserved_until <= ?`).bind(now, row.tenantId, row.entryId, row.reservationId, row.expiresAt, now),
        db.prepare(`UPDATE license_pass_reservations SET state = 'released', updated_at = ? WHERE reservation_id = ? AND state = 'reserved' AND expires_at = ? AND expires_at <= ? AND updated_at > created_at`).bind(now, row.reservationId, row.expiresAt, now),
        db.prepare(`UPDATE license_pass_allocations SET state = 'ambiguous', reason = 'ACTIVATION_STALE', updated_at = ? WHERE reservation_id = ? AND state = 'reserved' AND EXISTS (SELECT 1 FROM license_pass_reservations r WHERE r.reservation_id = license_pass_allocations.reservation_id AND r.state = 'released')`).bind(now, row.reservationId),
      ] : [
        db.prepare(RESERVATION_EXPIRE).bind(now, row.reservationId, row.expiresAt, now),
        db.prepare(POOL_UNLOCK).bind(now, row.tenantId, row.reservationId, row.expiresAt, now, row.expiresAt),
        db.prepare(ALLOCATION_RELEASE).bind(now, row.tenantId, row.reservationId),
      ]));
    }
    // Keep orphan recovery outside the bounded expiry transactions: a claim can
    // die before its reservation insert, and that row has no allocation to
    // settle. The identifier-only unlock is safe to run independently.
    await db.prepare(POOL_UNLOCK_ORPHANED).bind(now, now).run();
    return rows.length;
  }

  async function renewReservation({ reservationId, expectedExpiresAt, expiresAt, updatedAt } = {}) {
    const id = assertPattern(reservationId, RESERVATION_ID);
    const expected = stamp(expectedExpiresAt);
    const expires = stamp(expiresAt);
    const updated = stamp(updatedAt);
    if (expected <= updated || expires <= updated || expires <= expected) throw invalid();
    // One batch: the reservation compare-and-set, the pool deadline, and the
    // confirmation reads. The selects run after the updates in the same
    // transaction, so they observe the new deadline without another round trip.
    const renewed = await db.batch([
      db.prepare(RESERVATION_RENEW).bind(expires, updated, id, expected, updated, expected, updated),
      // The reservation statement runs first in the transaction. The pool
      // guard therefore observes its new deadline, while the outer predicates
      // still require the old deadline as the compare-and-set value.
      db.prepare(POOL_RENEW).bind(expires, updated, id, expected, updated, expires, updated),
      db.prepare(RESERVATION_SELECT_ONE).bind(id),
      db.prepare(POOL_RENEW_READBACK).bind(id, id),
    ]);
    if (rowsOf(renewed[0]).length !== 1) return false;
    const reservation = rowsOf(renewed[2])[0] ?? null;
    const pool = rowsOf(renewed[3])[0] ?? null;
    return reservation?.state === "reserved"
      && reservation.expires_at === expires
      && reservation.updated_at === updated
      && pool?.state === "reserved"
      && pool.reserved_until === expires;
  }

  async function updateReservation({ reservationId, state, leaseCode, updatedAt } = {}) {
    const id = assertPattern(reservationId, RESERVATION_ID);
    const next = assertState(state, RESERVATION_STATES);
    const code = maybeText(leaseCode, LEASE_CODE);
    if ((next === "assigned") !== (code !== null)) throw invalid();
    if (next === "assigned") {
      // Assignment is the one reservation transition that must settle the pool
      // and its allocation as well. Resolve the tenant/entry from the durable row
      // instead of trusting a caller-supplied scope, then use the same guarded
      // transaction as the richer assignment method.
      const row = await db.prepare(RESERVATION_SELECT_ONE).bind(id).first();
      if (!row) return false;
      return assignReservation({ tenantId: row.tenant_id, entryId: row.entry_id, reservationId: id, leaseCode: code, updatedAt });
    }
    // The caller hands over the reservation id only, so the tenant half of the
    // envelope's additional data comes from the row. A release writes no code and
    // needs no read; an assignment whose row is gone is not this call's to settle,
    // so it reports the same `false` a zero-change update would.
    const owner = code === null ? null : await db.prepare(RESERVATION_SELECT_TENANT_BY_ID).bind(id).first();
    if (code !== null && !owner) return false;
    const envelope = code === null ? null : await encryptReservationLeaseCode(assertPattern(owner?.tenant_id, TENANT_ID), id, code);
    const values = [next, envelope, stamp(updatedAt), id];
    return changesOf(await db.prepare(RESERVATION_SETTLE).bind(...values).run()) === 1;
  }

  async function updateJob({ tenantId, jobId, status, reason, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(jobId, JOB_ID);
    const next = assertState(status, JOB_STATUSES);
    const settledReason = maybeText(reason, REASON);
    if ((next === "queued") !== (settledReason === null)) throw invalid();
    const values = [next, settledReason, stamp(updatedAt), tenant, id];
    return changesOf(await db.prepare(JOB_SETTLE).bind(...values).run()) === 1;
  }

  async function readJobByReservation({ tenantId, reservationId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const row = await (await readStatement(`SELECT ${JOB_COLUMNS} FROM license_pass_jobs WHERE tenant_id = ? AND reservation_id = ? ORDER BY created_at DESC, job_id DESC LIMIT 1`)).bind(tenant, id).first();
    return row ? jobRow(row) : null;
  }

  async function listJobs(tenantId, { limit, widgetId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const result = widgetId ? await (await readStatement(`SELECT ${JOB_COLUMNS} FROM license_pass_jobs WHERE tenant_id = ? AND reservation_id IN (SELECT reservation_id FROM license_pass_reservations WHERE tenant_id = ? AND widget_id = ?) ORDER BY created_at DESC,job_id DESC LIMIT ?`)).bind(tenant, tenant, assertPattern(widgetId, WIDGET_ID), assertLimit(limit)).all() : await (await readStatement(JOB_LIST)).bind(tenant, assertLimit(limit)).all();
    return rowsOf(result).map(jobRow);
  }

  async function readAllocation(reservationId) {
    const id = assertPattern(reservationId, RESERVATION_ID);
    const row = await (await readStatement(ALLOCATION_SELECT_ONE)).bind(id).first();
    return row ? allocationRow(row) : null;
  }

  async function readAllocationForTenant({ tenantId, reservationId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const row = await (await readStatement(ALLOCATION_SELECT_TENANT_BY_ID)).bind(tenant, id).first();
    return row ? allocationRow(row) : null;
  }

  async function listAllocations(tenantId, { limit, widgetId } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const result = widgetId ? await (await readStatement(`SELECT ${ALLOCATION_COLUMNS} FROM license_pass_allocations WHERE tenant_id = ? AND reservation_id IN (SELECT reservation_id FROM license_pass_reservations WHERE tenant_id = ? AND widget_id = ?) ORDER BY created_at DESC,reservation_id DESC LIMIT ?`)).bind(tenant, tenant, assertPattern(widgetId, WIDGET_ID), assertLimit(limit)).all() : await (await readStatement(ALLOCATION_SELECT_TENANT)).bind(tenant, assertLimit(limit)).all();
    return rowsOf(result).map(allocationRow);
  }

  async function updateAllocation({ tenantId, reservationId, state, reason = null, leaseStartAt = null, leaseEndAt = null, sharePercentage = null, minUptimePercentage = null, updatedAt, reconciledAt = null } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const next = assertState(state, ALLOCATION_STATES);
    const settledReason = maybeText(reason, REASON);
    const updated = stamp(updatedAt);
    const reconciled = maybeStamp(reconciledAt);
    const start = maybeStamp(leaseStartAt);
    const end = maybeStamp(leaseEndAt);
    const share = sharePercentage === null || sharePercentage === undefined ? null : integer(sharePercentage, 0, 100);
    const uptime = minUptimePercentage === null || minUptimePercentage === undefined ? null : integer(minUptimePercentage, 0, 100);
    assertAllocationFields(next, settledReason, start, end, share, uptime, reconciled);
    const current = await readAllocation(id);
    if (!current || current.tenantId !== tenant || !ALLOCATION_TRANSITIONS[current.state]?.has(next)) return false;
    return changesOf(await db.prepare(ALLOCATION_UPDATE).bind(next, settledReason, start, end, share, uptime, updated, reconciled, tenant, id, current.state).run()) === 1;
  }

  async function insertAllocation(allocation) {
    const values = allocationValues(allocation);
    const result = await db.prepare(ALLOCATION_INSERT).bind(...values).run();
    if (changesOf(result) === 1) return true;
    const existing = await readAllocation(values[1]);
    return existing?.tenantId === values[0];
  }

  async function hasReadyStockOrClaim({ tenantId, widgetId, claimHash } = {}) {
    if (!await readyLeaseSchemaAvailable()) return false;
    const row = await db.prepare(`SELECT 1 AS present FROM license_pass_ready_leases r
      WHERE r.tenant_id=? AND r.widget_id=? AND (r.state='ready' OR (r.state='claimed' AND EXISTS (
        SELECT 1 FROM license_pass_reservations q WHERE q.tenant_id=r.tenant_id AND q.reservation_id=r.reservation_id AND q.claim_hash=? AND q.state='reserved'
      ))) LIMIT 1`).bind(assertPattern(tenantId, TENANT_ID), assertPattern(widgetId, WIDGET_ID), assertPattern(claimHash, HEX_64)).first();
    return row?.present === 1;
  }

  async function hasReadyLeaseMaintenance({ tenantId, widgetId } = {}) {
    if (!await readyLeaseSchemaAvailable()) return false;
    const tenant = assertPattern(tenantId, TENANT_ID), widget = assertPattern(widgetId, WIDGET_ID);
    const stock = await db.prepare(`SELECT 1 AS present FROM license_pass_ready_leases r
      WHERE r.tenant_id=? AND r.widget_id=? AND (r.state='ready' OR (r.state='claimed' AND EXISTS (
        SELECT 1 FROM license_pass_reservations q WHERE q.tenant_id=r.tenant_id AND q.reservation_id=r.reservation_id AND q.state='reserved'
      ))) LIMIT 1`).bind(tenant, widget).first();
    if (stock?.present === 1) return true;
    if (!await readyOperationSchemaAvailable()) return false;
    const operation = await db.prepare(`SELECT 1 AS present FROM license_pass_ready_operations
      WHERE tenant_id=? AND widget_id=? AND state IN ('reserved','creating','uncertain') LIMIT 1`).bind(tenant, widget).first();
    return operation?.present === 1;
  }

  async function countReadyLeases({ tenantId, widgetId, verifiedAfter = '1970-01-01T00:00:00.000Z', requireMatchingTerms = false, nowAt = new Date().toISOString() } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return 0;
    const row = await db.prepare(`SELECT COUNT(*) AS count FROM license_pass_ready_leases r JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id JOIN license_pass_definitions d ON d.tenant_id = r.tenant_id AND d.widget_id = r.widget_id WHERE r.tenant_id = ? AND r.widget_id = ? AND r.state = 'ready' AND r.lease_end_at > ? AND r.verified_at >= ? AND p.state = 'available' AND p.reservation_id IS NULL AND (? = 0 OR (r.share_percentage = d.share_percentage AND r.duration_months = d.duration_months))`).bind(assertPattern(tenantId, TENANT_ID), assertPattern(widgetId, WIDGET_ID), stamp(nowAt), stamp(verifiedAfter), requireMatchingTerms ? 1 : 0).first();
    return row.count;
  }

  async function countRecentReadyCreates(since) {
    if (!(await readyLeaseSchemaAvailable())) return 0;
    const row = await db.prepare("SELECT COUNT(*) AS count FROM license_pass_ready_leases WHERE created_at >= ?").bind(stamp(since)).first();
    return row.count;
  }

  async function listReadyLeaseCandidates({ tenantId, widgetId, limit, nowAt, freshOnly = false } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return [];
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const at = stamp(nowAt ?? new Date().toISOString());
    const priority = await readyCreateCooldownSchemaAvailable() && await walletLeaseObservationSchemaAvailable();
    const sql = priority
      ? `SELECT p.entry_id, p.license_id, p.alias, p.selected_group_id
      FROM license_pass_pool p
      JOIN license_pass_definitions d ON d.tenant_id = p.tenant_id AND d.widget_id = p.widget_id
      JOIN license_pass_wallet_pool_facts f ON f.tenant_id = p.tenant_id AND f.widget_id = p.widget_id AND f.license_id = p.license_id
      JOIN license_pass_inventory_snapshots s ON s.tenant_id = f.tenant_id AND s.widget_id = f.widget_id AND s.snapshot_id = f.snapshot_id
      WHERE p.tenant_id = ? AND p.widget_id = ? AND p.state = 'available' AND p.lease_state = 'not_leased' AND p.reservation_id IS NULL
        AND d.state = 'open' AND d.scalable_mode = 1 AND d.explicit_opt_in = 1
        AND d.inventory_revision = f.config_revision AND s.state = 'ready' AND s.config_revision = d.inventory_revision
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id = p.tenant_id AND r.license_id = p.license_id AND r.state = 'ready')
        AND NOT EXISTS (
          SELECT 1 FROM license_pass_ready_create_cooldown cd
          WHERE cd.tenant_id = p.tenant_id AND cd.license_id = p.license_id AND cd.cooldown_until > ?
        )
      ORDER BY (CASE WHEN f.observed_lease_end_at IS NULL THEN 0 WHEN f.observed_lease_end_at <= ? THEN 1 ELSE 2 END), p.added_at, p.entry_id LIMIT ?`
      : `SELECT p.entry_id, p.license_id, p.alias, p.selected_group_id
      FROM license_pass_pool p
      JOIN license_pass_definitions d ON d.tenant_id = p.tenant_id AND d.widget_id = p.widget_id
      WHERE p.tenant_id = ? AND p.widget_id = ? AND p.state = 'available' AND p.lease_state = 'not_leased' AND p.reservation_id IS NULL
        AND d.state = 'open' AND d.scalable_mode = 1 AND d.explicit_opt_in = 1
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id = p.tenant_id AND r.license_id = p.license_id AND r.state = 'ready')
      ORDER BY p.added_at, p.entry_id LIMIT ?`;
    const freshSql = freshOnly && priority ? sql.replace('ORDER BY (CASE', `AND f.observed_lease_end_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM early_match_license_rows e JOIN early_match_snapshots snap
        ON snap.tenant_id=e.tenant_id AND snap.published_generation=e.generation
        WHERE e.tenant_id=p.tenant_id AND e.license_id=p.license_id
          AND (COALESCE(e.lease_from,'')<>'' OR COALESCE(e.lease_to,'')<>'' OR COALESCE(e.lease_id,'')<>''
            OR COALESCE(e.lease_user_id,'')<>'' OR COALESCE(e.is_leased,1)<>0)) ORDER BY (CASE`) : sql;
    const guardedSql = await readyOperationSchemaAvailable() ? guardReadyLeases(freshSql, false, true) : freshSql;
    const result = priority
      ? await db.prepare(guardedSql).bind(tenant, widget, at, at, assertLimit(limit)).all()
      : await db.prepare(guardedSql).bind(tenant, widget, assertLimit(limit)).all();
    return rowsOf(result).map(row => ({
      entryId: assertPattern(row.entry_id, ENTRY_ID),
      licenseId: assertPattern(row.license_id, LICENSE_ID),
      alias: maybeText(row.alias, ALIAS),
      selectedGroupId: row.selected_group_id == null ? null : assertPattern(row.selected_group_id, GROUP_ID),
    }));
  }

  async function listReadyLeasesForReview({ tenantId, widgetId, verifiedBefore, limit } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return [];
    const durableReview = await readyOperationSchemaAvailable();
    const state = durableReview ? `(state='ready' OR (state='claimed' AND EXISTS (
      SELECT 1 FROM license_pass_reservations q WHERE q.tenant_id=license_pass_ready_leases.tenant_id
        AND q.reservation_id=license_pass_ready_leases.reservation_id AND q.state='reserved')))` : "state='ready'";
    const attempted = durableReview ? "AND (review_attempted_at IS NULL OR review_attempted_at <= ?)" : '';
    const order = durableReview ? 'COALESCE(review_attempted_at,verified_at),verified_at' : 'verified_at';
    const result = await db.prepare(`SELECT entry_id, license_id, lease_code, lease_start_at, lease_end_at, share_percentage, min_uptime_percentage, duration_months, marketplace_on, verified_at,reservation_id
      FROM license_pass_ready_leases WHERE tenant_id=? AND widget_id=? AND ${state} AND verified_at<=? ${attempted}
      ORDER BY ${order},entry_id LIMIT ?`).bind(assertPattern(tenantId, TENANT_ID), assertPattern(widgetId, WIDGET_ID), stamp(verifiedBefore), ...(durableReview ? [stamp(verifiedBefore)] : []), assertLimit(limit)).all();
    const opened = [];
    for (const row of rowsOf(result)) {
      const entryId = assertPattern(row.entry_id, ENTRY_ID);
      opened.push({
        entryId,
        licenseId: assertPattern(row.license_id, LICENSE_ID),
        leaseCode: await openReadyLeaseCode(tenantId, entryId, row.lease_code),
        reservationId: row.reservation_id ?? null,
        leaseStartAt: stamp(row.lease_start_at),
        leaseEndAt: stamp(row.lease_end_at),
        sharePercentage: integer(row.share_percentage, 0, 100),
        minUptimePercentage: integer(row.min_uptime_percentage, 0, 100),
        durationMonths: integer(row.duration_months, 1, 12),
        marketplaceOn: row.marketplace_on === 1,
        verifiedAt: stamp(row.verified_at),
      });
    }
    return opened;
  }

  async function putReadyLease({ tenantId, widgetId, entryId, licenseId, leaseCode, leaseStartAt, leaseEndAt, sharePercentage, minUptimePercentage, durationMonths, marketplaceOn = false, verifiedAt, existingCode = false } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return false;
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const license = assertPattern(licenseId, LICENSE_ID);
    const at = stamp(verifiedAt);
    const start = stamp(leaseStartAt);
    const end = stamp(leaseEndAt);
    const share = integer(sharePercentage, 0, 100);
    const uptime = integer(minUptimePercentage, 0, 100);
    const months = integer(durationMonths, 1, 12);
    const market = marketplaceOn === true ? 1 : 0;
    const envelope = await sealReadyLeaseCode(tenant, entry, leaseCode);
    const result = await db.batch([
      db.prepare(`UPDATE license_pass_pool SET lease_state = 'awaiting_claim', updated_at = ?
        WHERE tenant_id = ? AND widget_id = ? AND entry_id = ? AND license_id = ? AND state = 'available' AND ${existingCode ? "lease_state IN ('not_leased', 'awaiting_claim', 'leased', 'leased_no_device')" : "lease_state = 'not_leased'"} AND reservation_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM license_pass_reservations locked JOIN license_pass_allocations a ON a.tenant_id = locked.tenant_id AND a.reservation_id = locked.reservation_id WHERE locked.tenant_id = license_pass_pool.tenant_id AND locked.license_id = license_pass_pool.license_id AND a.state IN ('reserved', 'issued', 'ambiguous'))
        AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id = license_pass_pool.tenant_id AND r.license_id = license_pass_pool.license_id AND r.state = 'ready')`).bind(at, tenant, widget, entry, license),
      db.prepare(`INSERT INTO license_pass_ready_leases (
          tenant_id, widget_id, entry_id, license_id, lease_code, lease_start_at, lease_end_at,
          share_percentage, min_uptime_percentage, duration_months, marketplace_on, state, verified_at, created_at, updated_at, reservation_id
        )
        SELECT ?, ?, p.entry_id, p.license_id, ?, ?, ?, ?, ?, ?, ?, 'ready', ?, ?, ?, NULL
        FROM license_pass_pool p
        WHERE p.tenant_id = ? AND p.widget_id = ? AND p.entry_id = ? AND p.license_id = ? AND p.state = 'available' AND p.lease_state = 'awaiting_claim' AND p.reservation_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM license_pass_reservations locked JOIN license_pass_allocations a ON a.tenant_id = locked.tenant_id AND a.reservation_id = locked.reservation_id WHERE locked.tenant_id = p.tenant_id AND locked.license_id = p.license_id AND a.state IN ('reserved', 'issued', 'ambiguous'))
          AND NOT EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id = p.tenant_id AND r.entry_id = p.entry_id AND r.state = 'ready')
        ON CONFLICT (tenant_id, entry_id) DO UPDATE SET
          lease_code=excluded.lease_code,lease_start_at=excluded.lease_start_at,lease_end_at=excluded.lease_end_at,
          share_percentage=excluded.share_percentage,min_uptime_percentage=excluded.min_uptime_percentage,
          duration_months=excluded.duration_months,marketplace_on=excluded.marketplace_on,state='ready',
          verified_at=excluded.verified_at,created_at=excluded.created_at,updated_at=excluded.updated_at
        WHERE license_pass_ready_leases.state='expired' AND license_pass_ready_leases.reservation_id IS NULL
        RETURNING entry_id`).bind(tenant, widget, envelope, start, end, share, uptime, months, market, at, at, at, tenant, widget, entry, license),
    ]);
    return rowsOf(result[1]).length === 1;
  }

  async function noteReadyLeaseReviewAttempt({ tenantId, entryId, attemptedAt } = {}) {
    if (!await readyOperationSchemaAvailable()) return false;
    return changesOf(await db.prepare("UPDATE license_pass_ready_leases SET review_attempted_at=? WHERE tenant_id=? AND entry_id=? AND state IN ('ready','claimed')")
      .bind(stamp(attemptedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID)).run()) === 1;
  }

  async function noteReadyLeaseVerified({ tenantId, entryId, verifiedAt } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return false;
    return changesOf(await db.prepare("UPDATE license_pass_ready_leases SET verified_at = ?, updated_at = ? WHERE tenant_id = ? AND entry_id = ? AND (state = 'ready' OR (state='claimed' AND EXISTS (SELECT 1 FROM license_pass_reservations q WHERE q.tenant_id=license_pass_ready_leases.tenant_id AND q.reservation_id=license_pass_ready_leases.reservation_id AND q.state='reserved')))").bind(stamp(verifiedAt), stamp(verifiedAt), assertPattern(tenantId, TENANT_ID), assertPattern(entryId, ENTRY_ID)).run()) === 1;
  }

  async function expireReadyLease({ tenantId, entryId, updatedAt, releaseInventory = false } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return false;
    const tenant = assertPattern(tenantId, TENANT_ID);
    const entry = assertPattern(entryId, ENTRY_ID);
    const at = stamp(updatedAt);
    const poolSql = releaseInventory
      ? `UPDATE license_pass_pool SET lease_state = 'not_leased', updated_at = ?
          WHERE tenant_id = ? AND entry_id = ? AND state = 'available' AND reservation_id IS NULL
          AND EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id = license_pass_pool.tenant_id AND r.entry_id = license_pass_pool.entry_id AND r.state = 'expired' AND r.updated_at = ?)`
      : `UPDATE license_pass_pool SET state = 'disabled', updated_at = ?
          WHERE tenant_id = ? AND entry_id = ? AND state = 'available' AND reservation_id IS NULL
          AND EXISTS (SELECT 1 FROM license_pass_ready_leases r WHERE r.tenant_id = license_pass_pool.tenant_id AND r.entry_id = license_pass_pool.entry_id AND r.state = 'expired' AND r.updated_at = ?)`;
    const result = await db.batch([
      db.prepare(`UPDATE license_pass_ready_leases SET state = 'expired', updated_at = ?
        WHERE tenant_id = ? AND entry_id = ? AND state = 'ready' AND reservation_id IS NULL
        RETURNING entry_id`).bind(at, tenant, entry),
      db.prepare(poolSql).bind(at, tenant, entry, at),
    ]);
    return rowsOf(result[0]).length === 1;
  }

  async function resumeReadyLeaseClaim({ tenantId, widgetId, reservationId, updatedAt } = {}) {
    const tenant = assertPattern(tenantId, TENANT_ID);
    const widget = assertPattern(widgetId, WIDGET_ID);
    const id = assertPattern(reservationId, RESERVATION_ID);
    const at = stamp(updatedAt);
    // Ownership was reserved atomically before crypto. The original ready-code
    // envelope remains recoverable under its original AAD after an interrupted
    // completion; no provider operation is involved in resuming this claim.
    const stock = await db.prepare(`SELECT r.entry_id, r.license_id, r.lease_code, r.lease_start_at, r.lease_end_at,
        r.share_percentage, r.min_uptime_percentage, r.duration_months, r.marketplace_on,
        q.state AS reservation_state, q.updated_at AS reservation_updated_at, r.verified_at
      FROM license_pass_ready_leases r
      JOIN license_pass_reservations q ON q.tenant_id = r.tenant_id AND q.reservation_id = r.reservation_id AND q.entry_id = r.entry_id
      WHERE r.tenant_id = ? AND r.widget_id = ? AND r.reservation_id = ? AND r.state = 'claimed'`).bind(tenant, widget, id).first();
    if (!stock) return null;
    if (stock.reservation_state === 'assigned') {
      const existing = await readReservationByIdForTenant({ tenantId: tenant, reservationId: id });
      return { assigned: false, entry: null, existing };
    }
    if (stock.reservation_state !== 'reserved' || stamp(stock.lease_end_at) <= at) throw new ProviderError('LICENSE_PASS_GENERATION_UNCONFIRMED', 502);
    if (stamp(stock.verified_at) < new Date(Date.parse(at) - 20 * 60_000).toISOString()) throw new ProviderError('LICENSE_PASS_BUSY', 503);
    const entryId = assertPattern(stock.entry_id, ENTRY_ID);
    const plaintext = await openReadyLeaseCode(tenant, entryId, stock.lease_code);
    const envelope = await encryptReservationLeaseCode(tenant, id, plaintext);
    const start = stamp(stock.lease_start_at), end = stamp(stock.lease_end_at);
    const share = integer(stock.share_percentage, 0, 100), uptime = integer(stock.min_uptime_percentage, 0, 100);
    const months = integer(stock.duration_months, 1, 12);
    const termsJson = JSON.stringify({ sharePercentage: share, durationMonths: months, minUptimePercentage: uptime, marketplaceOn: stock.marketplace_on === 1 });
    const result = await db.batch([
      db.prepare(`UPDATE license_pass_reservations SET state = 'assigned', lease_code = ?, terms_json = ?, updated_at = ?
        WHERE tenant_id = ? AND widget_id = ? AND reservation_id = ? AND entry_id = ? AND state = 'reserved'
          AND EXISTS (SELECT 1 FROM license_pass_pool p WHERE p.tenant_id = license_pass_reservations.tenant_id AND p.entry_id = license_pass_reservations.entry_id AND p.reservation_id = license_pass_reservations.reservation_id AND p.state = 'reserved')
          AND EXISTS (SELECT 1 FROM license_pass_definitions d WHERE d.tenant_id = license_pass_reservations.tenant_id AND d.widget_id = license_pass_reservations.widget_id AND d.state = 'open' AND d.scalable_mode = 1 AND d.explicit_opt_in = 1 AND d.revision = COALESCE(license_pass_reservations.ready_settlement_revision,license_pass_reservations.config_revision) AND d.inventory_revision = license_pass_reservations.inventory_revision AND d.owner_subject_id = license_pass_reservations.owner_subject_id AND d.owner_wallet_address = license_pass_reservations.owner_wallet_address AND (d.pass_expires_at IS NULL OR d.pass_expires_at > ?))
        RETURNING reservation_id`).bind(envelope, termsJson, at, tenant, widget, id, entryId, at),
      db.prepare(POOL_ASSIGN_AFTER_RESERVATION).bind(at, tenant, entryId, id),
      db.prepare(ALLOCATION_ASSIGN_AFTER_RESERVATION).bind(start, end, share, uptime, at, tenant, id),
      db.prepare(`UPDATE license_pass_jobs SET status = 'completed', reason = 'READBACK_CONFIRMED', updated_at = ?
        WHERE tenant_id = ? AND reservation_id = ? AND EXISTS (SELECT 1 FROM license_pass_reservations q WHERE q.tenant_id = license_pass_jobs.tenant_id AND q.reservation_id = license_pass_jobs.reservation_id AND q.state = 'assigned')`).bind(at, tenant, id),
    ]);
    if (changesOf(result[0]) !== 1) {
      const existing = await readReservationByIdForTenant({ tenantId: tenant, reservationId: id });
      if (existing?.state === 'assigned') return { assigned: false, entry: null, existing };
      throw new ProviderError('LICENSE_PASS_GENERATION_UNCONFIRMED', 502);
    }
    return {
      assigned: true,
      entry: { entryId, licenseId: assertPattern(stock.license_id, LICENSE_ID) },
      existing: null, leaseStartAt: start, leaseEndAt: end,
      readyResult: { leaseCode: plaintext, issuedAt: at, leaseEndsAt: end, unoSharePercentage: share, uloSharePercentage: 100 - share, minimumUptimePercentage: uptime },
    };
  }

  async function claimReadyLease({ reservation, job, verifiedAfter = '1970-01-01T00:00:00.000Z', requireMatchingTerms = false, verifiedDemand = false } = {}) {
    if (!(await readyLeaseSchemaAvailable())) return { assigned: false, entry: null, existing: null };
    const { tenantId, reservationId, widgetId, claimHash, createdAt, expiresAt, updatedAt, jobId } = claimValues(reservation, job);
    if (reservation.scalableMode !== true) return { assigned: false, entry: null, existing: null };
    const owner = ownerBinding({ owner_subject_id: reservation.ownerSubjectId ?? null, owner_wallet_address: reservation.ownerWalletAddress ?? null });
    if (!owner.ownerSubjectId || !owner.ownerWalletAddress) return { assigned: false, entry: null, existing: null };
    const tokenGuard = await overlapSchemaAvailable() ? "? IN (d.token_hash, d.secondary_token_hash)" : "d.token_hash = ?";
    // Select and reserve in the same SQL write. A burst cannot read the same
    // first row while earlier requests are waiting for asynchronous encryption.
    let reserved;
    try {
      reserved = await db.batch([
        db.prepare(`UPDATE license_pass_pool SET state = 'reserved', reservation_id = ?, reserved_until = ?, updated_at = ?
          WHERE tenant_id = ? AND widget_id = ? AND state = 'available' AND reservation_id IS NULL
            AND entry_id = (
              SELECT r.entry_id FROM license_pass_ready_leases r
              JOIN license_pass_pool p ON p.tenant_id = r.tenant_id AND p.entry_id = r.entry_id
              JOIN license_pass_definitions d ON d.tenant_id = p.tenant_id AND d.widget_id = p.widget_id
              WHERE r.tenant_id = ? AND r.widget_id = ? AND r.state = 'ready' AND r.reservation_id IS NULL
                AND r.verified_at >= ? AND r.lease_end_at > ?
                AND p.state = 'available' AND p.reservation_id IS NULL
                AND d.state = 'open' AND d.scalable_mode = 1 AND d.explicit_opt_in = 1 AND d.hard_limit = 0
                AND d.owner_subject_id = ? AND d.owner_wallet_address = ?
                AND p.owner_subject_id = d.owner_subject_id AND p.owner_wallet_address = d.owner_wallet_address
                AND ${tokenGuard} AND d.revision = ? AND d.inventory_revision = ?
                AND (d.pass_expires_at IS NULL OR d.pass_expires_at > ?)
                AND (? = 0 OR (r.share_percentage = d.share_percentage AND r.duration_months = d.duration_months))
                AND (? = 0 OR NOT EXISTS (SELECT 1 FROM license_pass_reservations previous WHERE previous.claim_hash=? AND (previous.tenant_id<>? OR previous.widget_id<>?)))
              ORDER BY r.created_at, r.entry_id LIMIT 1)
          RETURNING entry_id`).bind(reservationId, expiresAt, updatedAt, tenantId, widgetId, tenantId, widgetId, stamp(verifiedAfter), createdAt, owner.ownerSubjectId, owner.ownerWalletAddress, reservation.tokenHash, reservation.configRevision, reservation.inventoryRevision, createdAt, requireMatchingTerms ? 1 : 0, verifiedDemand ? 1 : 0, claimHash, tenantId, widgetId),
        db.prepare(`INSERT INTO license_pass_reservations (${RESERVATION_INSERT_COLUMNS})
          SELECT p.tenant_id, ?, p.widget_id, p.entry_id, p.license_id, p.alias, ?, 'reserved', NULL, ?, ?, ?, p.owner_subject_id, p.owner_wallet_address, p.selected_group_id, 1, d.revision, d.inventory_revision
          FROM license_pass_pool p JOIN license_pass_definitions d ON d.tenant_id = p.tenant_id AND d.widget_id = p.widget_id
          WHERE p.tenant_id = ? AND p.widget_id = ? AND p.reservation_id = ? AND p.state = 'reserved'`).bind(reservationId, claimHash, createdAt, expiresAt, updatedAt, tenantId, widgetId, reservationId),
        db.prepare(`INSERT INTO license_pass_jobs (${JOB_COLUMNS})
          SELECT tenant_id, ?, reservation_id, 'provider_generation', 'queued', NULL, ?, ?, owner_subject_id, owner_wallet_address
          FROM license_pass_reservations WHERE tenant_id = ? AND reservation_id = ? AND state = 'reserved'`).bind(jobId, createdAt, updatedAt, tenantId, reservationId),
        db.prepare(ALLOCATION_INSERT_FROM_CLAIM).bind(tenantId, reservationId),
        db.prepare(`UPDATE license_pass_ready_leases SET state = 'claimed', reservation_id = ?, updated_at = ?
          WHERE tenant_id = ? AND widget_id = ? AND state = 'ready' AND reservation_id IS NULL
            AND EXISTS (SELECT 1 FROM license_pass_reservations q WHERE q.tenant_id = license_pass_ready_leases.tenant_id AND q.entry_id = license_pass_ready_leases.entry_id AND q.reservation_id = ? AND q.state = 'reserved')`).bind(reservationId, updatedAt, tenantId, widgetId, reservationId),
      ]);
    } catch (error) {
      const existing = await readReservationByClaim({ tenantId, widgetId, claimHash });
      if (existing) {
        if (existing.state === 'reserved') {
          const resumed = await resumeReadyLeaseClaim({ tenantId, widgetId, reservationId: existing.reservationId, updatedAt });
          if (resumed) return resumed;
        }
        return { assigned: false, entry: null, existing };
      }
      throw error;
    }
    if (changesOf(reserved[0]) !== 1) {
      const existing = await readReservationByClaim({ tenantId, widgetId, claimHash });
      if (existing?.state === 'reserved') {
        const resumed = await resumeReadyLeaseClaim({ tenantId, widgetId, reservationId: existing.reservationId, updatedAt });
        if (resumed) return resumed;
      }
      return { assigned: false, entry: null, existing };
    }
    return resumeReadyLeaseClaim({ tenantId, widgetId, reservationId, updatedAt });
  }

  // `lease_code` is the only envelope column, in two tables, each bound to its
  // own row identity. The reissue lock compares a reservation's stored
  // envelope; a re-key landing inside that window only makes the lock attempt
  // report REISSUE_BUSY, which is the retryable answer it already has.
  const rekeying = rekeyMethods(db, [
    createRekeyTarget({ db, name: "license_pass_reservations", table: "license_pass_reservations", key: async () => leaseCodeKey(),
      columns: [{ name: "lease_code", aad: row => leaseCodeAad(row.tenant_id, row.reservation_id) }] }),
    createRekeyTarget({ db, name: "license_pass_ready_leases", table: "license_pass_ready_leases", key: async () => leaseCodeKey(),
      columns: [{ name: "lease_code", aad: row => readyLeaseAad(row.tenant_id, row.entry_id) }] }),
  ]);

  return {
    ...rekeying,
    listDefinitions,
    listOpenScalableWidgetDefinitions,
    durable: true,
    writeDefinition,
    writeWidgetCredentials,
    writeReadyLeaseLimit,
    countAdmissions,
    readConfig,
    readConfigByWidget,
    readConfigByTokenHash,
    writeConfig,
    listPool,
    countPool,
    listLockedLicenseIds,
    listReadyCreateCooldownLicenseIds,
    readWalletInventoryStatus,
    addPoolEntries,
    syncWalletInventory,
    disablePoolEntry,
    reservePoolEntry,
    claimReservation,
    claimReadyLease,
    consumeReadyAdmission,
    consumeReadyProofBudget,
    resumeReadyLeaseClaim,
    putReadyLease,
    reserveReadyLeaseOperation,
    beginReadyLeaseCreate,
    tagReadyLeaseBatch,
    beginReadyLeaseBatch,
    noteReadyLeaseBatchResult,
    matchesReadyLeaseBatchResponse,
    bulkReadySchemaAvailable,
    noteReadyLeaseObservation,
    updateReadyLeaseOperation,
    listReadyLeaseOperations,
    claimReadyLeaseRecovery,
    settleReadyOperationFromStock,
    signalReadyLeaseJob,
    readReadyLeaseJob,
    claimReadyLeaseJob,
    completeReadyLeaseJob,
    handoffReadyLeaseJob,
    // This writes encrypted stock only. Provider generation is not reachable.
    importReadyLease: input => putReadyLease({ ...input, existingCode: true }),
    countReadyLeases,
    hasReadyStockOrClaim,
    hasReadyLeaseMaintenance,
    countRecentReadyCreates,
    listReadyLeaseCandidates,
    putReadyCreateCooldown,
    listReadyLeasesForReview,
    noteReadyLeaseVerified,
    noteReadyLeaseReviewAttempt,
    expireReadyLease,
    releasePoolEntry,
    releaseUnstartedReservation,
    assignPoolEntry,
    assignReservation,
    reconcileReservation,
    confirmLeaseAbsent,
    releaseForeignLease,
    readRevocation,
    bindAdminReissueTerms,
    readReissueHold,
    readCompletedReissue,
    acquireReissueHold,
    ownsReissueMutationLock,
    dispatchReissueEnd,
    confirmReissueEnd,
    quarantineReissueEnd,
    resumeUncertainReissueEnd,
    dispatchReissueCreate,
    recordReissueCreateFacts,
    quarantineReissueCreate,
    resumeUncertainReissueCreate,
    settleReissueCreate,
    acquireRevocationLock,
    readSafeRevocation,
    resolveOperatorRevoke,
    operatorRevokeKey,
    reserveOperatorRevokeKey,
    bindOperatorRevokeKey,
    finishOperatorRevokeKey,
    beginOperatorRevokeAudit,
    markOperatorRevokeEnd,
    finishOperatorRevokeAudit,
    operatorReservation,
    bindOperatorLead,
    noteRevocationProviderSuccess,
    noteRevocationReadbackConfirmed,
    quarantineUncertainRevoke,
    noteRevocationProviderAttempt,
    releaseRevocationLock,
    revokeIssuedReservation,
    markPoolOccupancy,
    quarantineInterruptedReservation,
    retirePoolEntry,
    recordCreateFacts,
    acquireQuarantineSweep, releaseQuarantineSweep, reserveQuarantineRead, deferQuarantineRead, listQuarantineDue, settleQuarantineRead,
    quarantineUncertainCreate,
    isUncertainCreateQuarantined,
    readReservationById,
    readReservationByIdForTenant,
    readReservationIdentityById,
    readReservationByProof,
    readReservationByClaim,
    listReservations,
    insertReservation,
    expireReservations,
    renewReservation,
    updateReservation,
    updateJob,
    readJobByReservation,
    listJobs,
    readAllocation,
    readAllocationForTenant,
    listAllocations,
    updateAllocation,
    insertAllocation,
  };
}
