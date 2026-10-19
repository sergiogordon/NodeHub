const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const PLAN_ID = /^(?:starter|pro)$/;
const REQUEST_ID = /^[A-Za-z0-9_-]{16,128}$/;
const SESSION_ID = /^cs_(?:test|live)_[A-Za-z0-9_]{1,120}$/;
const RESERVATION_SECONDS = 24 * 60 * 60;
const RESERVATION_GRACE_SECONDS = 120;

const CLAIM = `
  INSERT INTO stripe_checkout_reservations
    (account_id, plan_id, idempotency_key, stripe_session_id, session_expires_at, expires_at, created_at)
  VALUES (?, ?, ?, NULL, ?, ?, ?)
  ON CONFLICT(account_id) DO UPDATE SET
    plan_id = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN excluded.plan_id ELSE stripe_checkout_reservations.plan_id END,
    idempotency_key = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN excluded.idempotency_key ELSE stripe_checkout_reservations.idempotency_key END,
    stripe_session_id = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN NULL ELSE stripe_checkout_reservations.stripe_session_id END,
    stripe_live_session_id = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN NULL ELSE stripe_checkout_reservations.stripe_live_session_id END,
    session_expires_at = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN excluded.session_expires_at ELSE stripe_checkout_reservations.session_expires_at END,
    expires_at = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN excluded.expires_at ELSE stripe_checkout_reservations.expires_at END,
    created_at = CASE WHEN stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL THEN excluded.created_at ELSE stripe_checkout_reservations.created_at END
  WHERE (stripe_checkout_reservations.expires_at <= excluded.created_at AND stripe_checkout_reservations.stripe_session_id IS NULL AND stripe_checkout_reservations.stripe_live_session_id IS NULL)
     OR stripe_checkout_reservations.plan_id = excluded.plan_id
     OR (stripe_checkout_reservations.plan_id = 'operator' AND excluded.plan_id = 'starter')
  RETURNING account_id, plan_id, idempotency_key, stripe_session_id, stripe_live_session_id, session_expires_at, expires_at
`;

const COMPLETE_TEST = `
  UPDATE stripe_checkout_reservations
  SET stripe_session_id = ?
  WHERE account_id = ? AND idempotency_key = ?
    AND (stripe_session_id IS NULL OR stripe_session_id = ?)
    AND stripe_live_session_id IS NULL
`;

const COMPLETE_LIVE = `
  UPDATE stripe_checkout_reservations
  SET stripe_live_session_id = ?
  WHERE account_id = ? AND idempotency_key = ?
    AND (stripe_live_session_id IS NULL OR stripe_live_session_id = ?)
    AND stripe_session_id IS NULL
`;

const RELEASE = `
  DELETE FROM stripe_checkout_reservations
  WHERE account_id = ? AND (stripe_session_id = ? OR stripe_live_session_id = ?)
`;

const READ = `
  SELECT account_id, plan_id, idempotency_key, stripe_session_id, stripe_live_session_id, session_expires_at, expires_at
  FROM stripe_checkout_reservations
  WHERE account_id = ?
`;

const READY = "SELECT stripe_live_session_id FROM stripe_checkout_reservations LIMIT 1";
const LOCK_READY = "SELECT 1 AS ready FROM stripe_billing_reconciliation_locks LIMIT 1";
const LOCK_SECONDS = 60;
const LOCK_CLAIM = `
  INSERT INTO stripe_billing_reconciliation_locks (account_id, event_id, lease_expires_at)
  VALUES (?, ?, ?)
  ON CONFLICT(account_id) DO UPDATE SET
    event_id = excluded.event_id,
    lease_expires_at = excluded.lease_expires_at
  WHERE stripe_billing_reconciliation_locks.lease_expires_at <= ?
  RETURNING event_id
`;
const LOCK_RELEASE = `
  DELETE FROM stripe_billing_reconciliation_locks
  WHERE account_id = ? AND event_id = ?
`;

function validateClaim({ accountId, planId, idempotencyKey, nowSeconds } = {}) {
  if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
    || typeof planId !== "string" || !PLAN_ID.test(planId)
    || typeof idempotencyKey !== "string" || !REQUEST_ID.test(idempotencyKey)
    || !Number.isSafeInteger(nowSeconds) || nowSeconds <= 0) throw new Error("STRIPE_CHECKOUT_RESERVATION_INVALID");
}

function rowsOf(result) {
  if (Array.isArray(result)) return result;
  if (Array.isArray(result?.results)) return result.results;
  if (Array.isArray(result?.rows)) return result.rows;
  return [];
}

function reservationFromRow(row) {
  if (row.stripe_session_id && row.stripe_live_session_id) throw new Error("STRIPE_CHECKOUT_RESERVATION_MODE_CONFLICT");
  return Object.freeze({
    accountId: row.account_id,
    // Existing in-flight rows keep their stored identity; expose the canonical
    // equivalent so a Starter retry can reuse the same reservation and key.
    planId: row.plan_id === "operator" ? "starter" : row.plan_id,
    idempotencyKey: row.idempotency_key,
    sessionId: row.stripe_session_id ?? row.stripe_live_session_id ?? null,
    sessionExpiresAt: row.session_expires_at,
    expiresAt: row.expires_at,
  });
}

/**
 * A same-account Checkout reservation is claimed in one SQLite statement. The
 * database primary key serializes claims from separate Worker isolates; retries
 * for the same plan reuse the first server-side Stripe idempotency key.
 */
export function createD1StripeCheckoutReservationStore({ db } = {}) {
  if (!db || typeof db.prepare !== "function") throw new Error("STRIPE_CHECKOUT_RESERVATION_STORAGE_INVALID");

  async function claim(input) {
    validateClaim(input);
    const { accountId, planId, idempotencyKey, nowSeconds } = input;
    // Migration 0043's immutable CHECK constraint persists the legacy `operator`
    // ID. Store Starter as that compatibility key and normalize it on reads.
    const storedPlanId = planId === "starter" ? "operator" : planId;
    const result = await db.prepare(CLAIM).bind(
      accountId,
      storedPlanId,
      idempotencyKey,
      nowSeconds + RESERVATION_SECONDS,
      nowSeconds + RESERVATION_SECONDS + RESERVATION_GRACE_SECONDS,
      nowSeconds,
    ).all();
    const [row] = rowsOf(result);
    return row ? Object.freeze({ state: "claimed", reservation: reservationFromRow(row) }) : Object.freeze({ state: "conflict" });
  }

  async function complete({ accountId, idempotencyKey, sessionId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof idempotencyKey !== "string" || !REQUEST_ID.test(idempotencyKey)
      || typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("STRIPE_CHECKOUT_RESERVATION_INVALID");
    const query = sessionId.startsWith("cs_live_") ? COMPLETE_LIVE : COMPLETE_TEST;
    const result = await db.prepare(query).bind(sessionId, accountId, idempotencyKey, sessionId).run();
    if (result?.meta?.changes !== 1) throw new Error("STRIPE_CHECKOUT_RESERVATION_STALE");
    return true;
  }

  async function release({ accountId, sessionId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("STRIPE_CHECKOUT_RESERVATION_INVALID");
    await db.prepare(RELEASE).bind(accountId, sessionId, sessionId).run();
    return true;
  }

  async function get({ accountId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new Error("STRIPE_CHECKOUT_RESERVATION_INVALID");
    const result = await db.prepare(READ).bind(accountId).all();
    const [row] = rowsOf(result);
    return row ? reservationFromRow(row) : null;
  }

  async function ready() {
    await db.prepare(READY).all();
    await db.prepare(LOCK_READY).all();
    return true;
  }

  return Object.freeze({ claim, complete, release, get, ready });
}

/** In-process adapter used by local development and isolated service tests. */
export function createMemoryStripeCheckoutReservationStore({ now = Date.now } = {}) {
  const reservations = new Map();

  async function claim(input) {
    const nowSeconds = Number.isSafeInteger(input?.nowSeconds) ? input.nowSeconds : Math.floor(now() / 1000);
    validateClaim({ ...input, nowSeconds });
    const previous = reservations.get(input.accountId);
    if (previous && previous.planId !== input.planId && (previous.expiresAt > nowSeconds || previous.sessionId)) return Object.freeze({ state: "conflict" });
    if (previous && (previous.expiresAt > nowSeconds || previous.sessionId)) return Object.freeze({ state: "claimed", reservation: previous });
    const reservation = Object.freeze({
      accountId: input.accountId,
      planId: input.planId,
      idempotencyKey: input.idempotencyKey,
      sessionId: null,
      sessionExpiresAt: nowSeconds + RESERVATION_SECONDS,
      expiresAt: nowSeconds + RESERVATION_SECONDS + RESERVATION_GRACE_SECONDS,
    });
    reservations.set(input.accountId, reservation);
    return Object.freeze({ state: "claimed", reservation });
  }

  async function complete({ accountId, idempotencyKey, sessionId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof idempotencyKey !== "string" || !REQUEST_ID.test(idempotencyKey)
      || typeof sessionId !== "string" || !SESSION_ID.test(sessionId)) throw new Error("STRIPE_CHECKOUT_RESERVATION_INVALID");
    const current = reservations.get(accountId);
    if (!current || current.idempotencyKey !== idempotencyKey || (current.sessionId && current.sessionId !== sessionId)) throw new Error("STRIPE_CHECKOUT_RESERVATION_STALE");
    reservations.set(accountId, Object.freeze({ ...current, sessionId }));
    return true;
  }

  async function release({ accountId, sessionId } = {}) {
    const current = reservations.get(accountId);
    if (current?.sessionId === sessionId) reservations.delete(accountId);
    return true;
  }

  async function get({ accountId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)) throw new Error("STRIPE_CHECKOUT_RESERVATION_INVALID");
    return reservations.get(accountId) ?? null;
  }

  async function ready() { return true; }

  return Object.freeze({ claim, complete, release, get, ready });
}

/** Durable per-account lease to serialize fetch-and-apply webhook reconciliation across Worker isolates. */
export function createD1BillingReconciliationLockStore({ db } = {}) {
  if (!db || typeof db.prepare !== "function") throw new Error("BILLING_RECONCILIATION_LOCK_STORAGE_INVALID");

  async function claim({ accountId, eventId, nowSeconds } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof eventId !== "string" || !/^[A-Za-z0-9_.:-]{1,255}$/.test(eventId)
      || !Number.isSafeInteger(nowSeconds) || nowSeconds <= 0) throw new Error("BILLING_RECONCILIATION_LOCK_INVALID");
    const result = await db.prepare(LOCK_CLAIM).bind(accountId, eventId, nowSeconds + LOCK_SECONDS, nowSeconds).all();
    return rowsOf(result).length === 1;
  }

  async function release({ accountId, eventId } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof eventId !== "string" || !/^[A-Za-z0-9_.:-]{1,255}$/.test(eventId)) throw new Error("BILLING_RECONCILIATION_LOCK_INVALID");
    await db.prepare(LOCK_RELEASE).bind(accountId, eventId).run();
    return true;
  }

  return Object.freeze({ claim, release, ready: createD1StripeCheckoutReservationStore({ db }).ready });
}

export function createMemoryBillingReconciliationLockStore({ now = Date.now, leaseSeconds = LOCK_SECONDS } = {}) {
  if (!Number.isSafeInteger(leaseSeconds) || leaseSeconds < 10 || leaseSeconds > 300) throw new Error("BILLING_RECONCILIATION_LOCK_LEASE_INVALID");
  const leases = new Map();
  async function claim({ accountId, eventId, nowSeconds } = {}) {
    if (typeof accountId !== "string" || !ACCOUNT_ID.test(accountId)
      || typeof eventId !== "string" || !/^[A-Za-z0-9_.:-]{1,255}$/.test(eventId)) throw new Error("BILLING_RECONCILIATION_LOCK_INVALID");
    const timestamp = Number.isSafeInteger(nowSeconds) && nowSeconds > 0 ? nowSeconds : Math.floor(now() / 1000);
    const current = leases.get(accountId);
    if (current && current.expiresAt > timestamp) return false;
    leases.set(accountId, { eventId, expiresAt: timestamp + leaseSeconds });
    return true;
  }
  async function release({ accountId, eventId } = {}) {
    const current = leases.get(accountId);
    if (current?.eventId === eventId) leases.delete(accountId);
    return true;
  }
  return Object.freeze({ claim, release, ready: async () => true });
}

export const STRIPE_CHECKOUT_RESERVATION_SECONDS = RESERVATION_SECONDS;
export const STRIPE_CHECKOUT_RESERVATION_GRACE_SECONDS = RESERVATION_GRACE_SECONDS;
export const BILLING_RECONCILIATION_LOCK_SECONDS = LOCK_SECONDS;
