/**
 * Durable one-use coordination for direct lease extensions.
 *
 * The provider RPC has no captured idempotency argument. This store makes a
 * recoverable preflight claim, then atomically fences the single provider
 * attempt. It keeps that submission locked if its response or final readback
 * is lost. D1 stores only
 * hashes for the owner, license and lease baseline; preview facts and results
 * are encrypted and bound to the confirmation hash.
 */
import { deriveStorageKey, openString, parseStorageKey, sealString } from "./cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LICENSE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const WALLET_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const KEY_LABEL = "lease-extension-actions-v1";
const INSERT_PREVIEW = `INSERT INTO lease_extension_actions (
  confirmation_hash, owner_hash, license_hash, baseline_hash, status, expires_at, lease_end_at_ms, attempt_nonce,
  selection_ciphertext, before_ciphertext, proposed_ciphertext, result_ciphertext,
  created_at, updated_at
) VALUES (?, ?, ?, ?, 'preview', ?, ?, NULL, ?, ?, ?, NULL, ?, ?)
ON CONFLICT(owner_hash, license_hash, baseline_hash) DO UPDATE SET
  confirmation_hash = excluded.confirmation_hash,
  status = 'preview',
  expires_at = excluded.expires_at,
  lease_end_at_ms = excluded.lease_end_at_ms,
  attempt_nonce = NULL,
  selection_ciphertext = excluded.selection_ciphertext,
  before_ciphertext = excluded.before_ciphertext,
  proposed_ciphertext = excluded.proposed_ciphertext,
  result_ciphertext = NULL,
  created_at = excluded.created_at,
  updated_at = excluded.updated_at
WHERE lease_extension_actions.status = 'rejected'
   OR (lease_extension_actions.status IN ('preview', 'preflight') AND lease_extension_actions.expires_at <= ?)
RETURNING confirmation_hash`;
const CLAIM_PREVIEW = `UPDATE lease_extension_actions
SET status = 'preflight', attempt_nonce = ?, updated_at = ?
WHERE confirmation_hash = ? AND owner_hash = ? AND status = 'preview' AND expires_at > ?
RETURNING confirmation_hash, expires_at, selection_ciphertext, before_ciphertext, proposed_ciphertext`;
const BEGIN_SUBMIT = `UPDATE lease_extension_actions
SET status = 'submitting', updated_at = ?
WHERE confirmation_hash = ? AND owner_hash = ? AND status = 'preflight'
  AND attempt_nonce = ? AND expires_at > ? AND lease_end_at_ms > ?
RETURNING confirmation_hash`;
const READ_PREVIEW = `SELECT status, expires_at, result_ciphertext
FROM lease_extension_actions WHERE confirmation_hash = ? AND owner_hash = ?`;

function invalid() { return new Error("LEASE_EXTENSION_STORE_INVALID"); }

function hex(bytes) {
  return [...bytes].map(value => value.toString(16).padStart(2, "0")).join("");
}

async function digest(value) {
  const bytes = new TextEncoder().encode(value);
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

function aad(confirmationHash, field) {
  return `lease-extension-actions:v1:${confirmationHash}:${field}`;
}

function assertSession(session) {
  if (!session || typeof session.subjectId !== "string" || session.subjectId.length < 1 || session.subjectId.length > 256
    || !WALLET_PATTERN.test(session.walletAddress ?? "")) throw invalid();
}

function assertPreview({ confirmationId, session, selection, before, proposed, expiresAt, now, requireFutureLease = false }) {
  assertSession(session);
  if (typeof confirmationId !== "string" || !TOKEN_PATTERN.test(confirmationId)
    || selection?.action !== "extend" || !LICENSE_PATTERN.test(selection.licenseId ?? "")
    || !Number.isInteger(selection.page) || selection.page < 1 || selection.page > 5001
    || !Number.isInteger(selection.durationMonths) || selection.durationMonths < 1 || selection.durationMonths > 12
    || !before || before.isLeased !== true || typeof before.leaseEndAt !== "string" || !Number.isFinite(Date.parse(before.leaseEndAt))
    || (requireFutureLease && Date.parse(before.leaseEndAt) <= now)
    || proposed?.operation !== "extend-lease" || proposed.additionalDurationMonths !== selection.durationMonths
    || !Number.isFinite(expiresAt) || expiresAt <= now || !Number.isFinite(now) || now <= 0) throw invalid();
}

export function createD1LeaseExtensionStore({ db, storageKey } = {}) {
  if (!db || typeof db.prepare !== "function") throw new Error("LEASE_EXTENSION_D1_REQUIRED");
  const rawKey = parseStorageKey(storageKey);
  let keyPromise;
  const key = () => keyPromise ??= deriveStorageKey(rawKey, KEY_LABEL);

  async function ownerHash(session) {
    assertSession(session);
    return digest(JSON.stringify([session.subjectId, session.walletAddress.toLowerCase()]));
  }

  async function confirmationHash(confirmationId) {
    if (typeof confirmationId !== "string" || !TOKEN_PATTERN.test(confirmationId)) throw invalid();
    return digest(confirmationId);
  }

  async function encrypt(confirmation, field, value) {
    return sealString(await key(), JSON.stringify(value), aad(confirmation, field));
  }

  async function decrypt(confirmation, field, value) {
    if (typeof value !== "string") throw invalid();
    try { return JSON.parse(await openString(await key(), value, aad(confirmation, field))); }
    catch { throw invalid(); }
  }

  async function createPreview({ confirmationId, session, selection, before, proposed, expiresAt, now = Date.now() }) {
    assertPreview({ confirmationId, session, selection, before, proposed, expiresAt, now, requireFutureLease: true });
    const id = await confirmationHash(confirmationId);
    const owner = await ownerHash(session);
    const license = await digest(selection.licenseId);
    const baseline = await digest(JSON.stringify([license, new Date(before.leaseEndAt).toISOString()]));
    const leaseEndAtMs = Date.parse(before.leaseEndAt);
    const [selectionCiphertext, beforeCiphertext, proposedCiphertext] = await Promise.all([
      encrypt(id, "selection", selection),
      encrypt(id, "before", before),
      encrypt(id, "proposed", proposed),
    ]);
    const row = await db.prepare(INSERT_PREVIEW).bind(
      id, owner, license, baseline, expiresAt, leaseEndAtMs,
      selectionCiphertext, beforeCiphertext, proposedCiphertext, now, now, now,
    ).first();
    if (!row) throw Object.assign(new Error("LEASE_EXTENSION_ALREADY_PENDING"), { code: "LEASE_EXTENSION_ALREADY_PENDING", status: 409 });
    return { confirmationHash: id };
  }

  async function claim({ confirmationId, session, now = Date.now() }) {
    assertSession(session);
    if (!Number.isFinite(now) || now <= 0) throw invalid();
    const id = await confirmationHash(confirmationId);
    const owner = await ownerHash(session);
    const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
    const claimed = await db.prepare(CLAIM_PREVIEW).bind(nonce, now, id, owner, now).first();
    if (claimed) {
      const selection = await decrypt(id, "selection", claimed.selection_ciphertext);
      const before = await decrypt(id, "before", claimed.before_ciphertext);
      const proposed = await decrypt(id, "proposed", claimed.proposed_ciphertext);
      assertPreview({ confirmationId, session, selection, before, proposed, expiresAt: claimed.expires_at, now });
      return {
        state: "claimed",
        attemptNonce: nonce,
        selection,
        before,
        proposed,
      };
    }
    const existing = await db.prepare(READ_PREVIEW).bind(id, owner).first();
    if (!existing) return { state: "missing" };
    if (existing.status === "verified" || existing.status === "unconfirmed") {
      if (!existing.result_ciphertext) throw invalid();
      return { state: "replay", result: await decrypt(id, "result", existing.result_ciphertext) };
    }
    if (existing.status === "preflight" && existing.expires_at <= now) return { state: "expired" };
    if (existing.status === "preflight" || existing.status === "submitting") return { state: "in-progress" };
    if (existing.status === "preview" && existing.expires_at <= now) return { state: "expired" };
    if (existing.status === "rejected") return { state: "rejected" };
    return { state: "missing" };
  }

  async function beginSubmit({ confirmationId, session, attemptNonce, now = Date.now() }) {
    assertSession(session);
    if (!Number.isFinite(now) || now <= 0 || typeof attemptNonce !== "string" || !/^[a-f0-9]{32}$/.test(attemptNonce)) throw invalid();
    const id = await confirmationHash(confirmationId);
    const owner = await ownerHash(session);
    const updated = await db.prepare(BEGIN_SUBMIT).bind(now, id, owner, attemptNonce, now, now).first();
    return Boolean(updated);
  }

  async function finish({ confirmationId, session, status, result, now = Date.now() }) {
    if (!['verified', 'unconfirmed'].includes(status) || !Number.isFinite(now) || now <= 0) throw invalid();
    const id = await confirmationHash(confirmationId);
    const owner = await ownerHash(session);
    const resultCiphertext = await encrypt(id, "result", result);
    const updated = await db.prepare(`UPDATE lease_extension_actions
      SET status = ?, result_ciphertext = ?, attempt_nonce = NULL, updated_at = ?
      WHERE confirmation_hash = ? AND owner_hash = ? AND status = 'submitting'
      RETURNING confirmation_hash`).bind(status, resultCiphertext, now, id, owner).first();
    if (!updated) throw invalid();
    return { status };
  }

  async function reject({ confirmationId, session, now = Date.now() }) {
    const id = await confirmationHash(confirmationId);
    const owner = await ownerHash(session);
    const updated = await db.prepare(`UPDATE lease_extension_actions
      SET status = 'rejected', attempt_nonce = NULL, updated_at = ?
      WHERE confirmation_hash = ? AND owner_hash = ? AND status = 'preflight'
      RETURNING confirmation_hash`).bind(now, id, owner).first();
    if (!updated) throw invalid();
    return true;
  }

  async function cancelBeforeRequest({ confirmationId, session, attemptNonce, now = Date.now() }) {
    assertSession(session);
    if (!Number.isFinite(now) || now <= 0 || typeof attemptNonce !== "string" || !/^[a-f0-9]{32}$/.test(attemptNonce)) throw invalid();
    const id = await confirmationHash(confirmationId);
    const owner = await ownerHash(session);
    const updated = await db.prepare(`UPDATE lease_extension_actions
      SET status = 'rejected', attempt_nonce = NULL, updated_at = ?
      WHERE confirmation_hash = ? AND owner_hash = ? AND status = 'submitting' AND attempt_nonce = ?
      RETURNING confirmation_hash`).bind(now, id, owner, attemptNonce).first();
    return Boolean(updated);
  }

  // Each ciphertext column is bound to its confirmation and its own field name.
  const rekeying = rekeyMethods(db, [createRekeyTarget({ db, name: "lease_extension_actions", table: "lease_extension_actions", key,
    columns: ["selection", "before", "proposed", "result"].map(field => ({ name: `${field}_ciphertext`, aad: row => aad(row.confirmation_hash, field) })) })]);

  return Object.freeze({ createPreview, claim, beginSubmit, finish, reject, cancelBeforeRequest, ...rekeying });
}
