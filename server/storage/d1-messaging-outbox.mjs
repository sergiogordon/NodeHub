import { createHash } from "node:crypto";
import { deriveStorageKey, parseStorageKey, sealString, openString } from "./cloudflare-crypto.mjs";
import { ProviderError } from "../provider-http.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const aad = row => `messaging-outbox:v1:${digest([row.confirmation_hash, row.tenant_id, row.subject_id, row.session_hash, row.scope_hash, row.input_hash, row.state, row.created_at, row.expires_at, row.updated_at])}`;
const RETENTION_MS = 30 * 24 * 3600000;
const SELECT = "SELECT * FROM messaging_outbox WHERE confirmation_hash = ? AND tenant_id = ? AND subject_id = ? AND session_hash = ?";
const failed = code => new ProviderError(code, 503);
const REQUIRED_INDEX_SQL = [
  "CREATE UNIQUE INDEX messaging_outbox_once_per_input ON messaging_outbox(tenant_id, scope_hash, input_hash) WHERE state IN ('dispatching', 'verified', 'unconfirmed')",
  "CREATE UNIQUE INDEX messaging_outbox_unresolved_thread ON messaging_outbox(tenant_id, scope_hash) WHERE state IN ('dispatching', 'unconfirmed')",
];
const normalizeSql = sql => sql.replace(/IF NOT EXISTS\s*/i, "").replace(/\s+/g, " ").replace(/;$/, "").trim();

// Direct SQL CAS, never a hydrated snapshot. The dispatch claim must reach D1
// before the sole provider POST; failures and unknown outcomes cannot retry it.
export function createD1MessagingOutbox({ db, storageKey, now = Date.now } = {}) {
  if (!db?.prepare) throw failed("MESSAGING_STORAGE_UNAVAILABLE");
  const key = deriveStorageKey(parseStorageKey(storageKey), "messaging-outbox-v1");
  async function ready() {
    const response = await db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name IN ('messaging_outbox_once_per_input', 'messaging_outbox_unresolved_thread')").all();
    const actual = response?.results?.map(row => normalizeSql(row.sql));
    if (!actual || actual.length !== 2 || REQUIRED_INDEX_SQL.some(sql => !actual.includes(sql))) throw failed("MESSAGING_STORAGE_UNAVAILABLE");
  }
  const binding = (session, sessionHash) => {
    if (!session?.tenantId || !session.subjectId || !/^[a-f0-9]{64}$/.test(sessionHash ?? "")) throw failed("MESSAGING_SESSION_BINDING_UNAVAILABLE");
    return [session.tenantId, session.subjectId, sessionHash];
  };
  async function put(confirmationId, session, sessionHash, value) {
    await ready();
    const [tenant, subject, sessionKey] = binding(session, sessionHash);
    const timestamp = now();
    // Resolved receipts retain their duplicate barrier for 30 days. Unknown
    // outcomes retain their barrier until a readback proves delivery; expiry
    // must never turn an uncertain write into permission to send it again.
    await db.prepare("DELETE FROM messaging_outbox WHERE tenant_id = ? AND ((state = 'preview' AND expires_at <= ?) OR (state IN ('verified', 'rejected') AND updated_at < ?))").bind(tenant, timestamp, timestamp - RETENTION_MS).run();
    const row = { confirmation_hash: digest(confirmationId), tenant_id: tenant, subject_id: subject, session_hash: sessionKey,
      scope_hash: value.scopeHash, input_hash: value.inputHash, state: "preview", created_at: timestamp, expires_at: value.expiresAt, updated_at: timestamp };
    const payload = await sealString(await key, JSON.stringify(value), aad(row));
    const result = await db.prepare("INSERT INTO messaging_outbox (confirmation_hash, tenant_id, subject_id, session_hash, scope_hash, input_hash, state, created_at, expires_at, updated_at, payload) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM messaging_outbox WHERE tenant_id = ? AND created_at > ?) < 15 AND (SELECT COUNT(*) FROM messaging_outbox WHERE tenant_id = ?) < 2048")
      .bind(...Object.values(row), payload, tenant, timestamp - 60000, tenant).run();
    if (result?.success === false || result?.meta?.changes !== 1) throw new ProviderError("MESSAGING_RATE_LIMITED", 429);
  }
  async function load(confirmationId, session, sessionHash) {
    await ready();
    const row = await db.prepare(SELECT).bind(digest(confirmationId), ...binding(session, sessionHash)).first();
    if (!row) return null;
    const value = JSON.parse(await openString(await key, row.payload, aad(row)));
    if (value.scopeHash !== row.scope_hash || value.inputHash !== row.input_hash || value.expiresAt !== row.expires_at) throw failed("MESSAGING_STORAGE_INVALID");
    return { row, value };
  }
  async function unresolved(session, scopeHash) {
    await ready();
    const row = await db.prepare("SELECT * FROM messaging_outbox WHERE tenant_id = ? AND subject_id = ? AND scope_hash = ? AND state IN ('dispatching', 'unconfirmed')")
      .bind(session.tenantId, session.subjectId, scopeHash).first();
    if (!row) return null;
    const value = JSON.parse(await openString(await key, row.payload, aad(row)));
    if (value.scopeHash !== scopeHash || value.inputHash !== row.input_hash || value.expiresAt !== row.expires_at) throw failed("MESSAGING_STORAGE_INVALID");
    return { row, value };
  }
  async function transition(record, state, value = record.value) {
    await ready();
    const row = { ...record.row, state, updated_at: now() };
    const payload = await sealString(await key, JSON.stringify(value), aad(row));
    let result;
    try {
      result = await db.prepare("UPDATE messaging_outbox SET state = ?, updated_at = ?, payload = ? WHERE confirmation_hash = ? AND tenant_id = ? AND subject_id = ? AND session_hash = ? AND state = ? AND updated_at = ?")
        .bind(state, row.updated_at, payload, row.confirmation_hash, row.tenant_id, row.subject_id, row.session_hash, record.row.state, record.row.updated_at).run();
    } catch (error) {
      if (/UNIQUE constraint failed/i.test(error?.message ?? "")) throw new ProviderError("MESSAGING_INPUT_ALREADY_CLAIMED", 409);
      throw error;
    }
    if (result?.success === false || result?.meta?.changes !== 1) throw new ProviderError("MESSAGING_CONFIRMATION_CHANGED", 409);
    return { row, value };
  }
  async function latestVerified(session, scopeHash) {
    await ready();
    const row = await db.prepare("SELECT * FROM messaging_outbox WHERE tenant_id = ? AND subject_id = ? AND scope_hash = ? AND state = 'verified' ORDER BY updated_at DESC, confirmation_hash DESC LIMIT 1")
      .bind(session.tenantId, session.subjectId, scopeHash).first();
    if (!row) return null;
    const value = JSON.parse(await openString(await key, row.payload, aad(row)));
    if (value.scopeHash !== scopeHash || value.inputHash !== row.input_hash || value.expiresAt !== row.expires_at || value.result?.state !== "verified") throw failed("MESSAGING_STORAGE_INVALID");
    return { row, value };
  }
  async function fenceDispatch(record, sessionProof, guard) {
    if (!sessionProof || !/^[A-Za-z0-9_-]{43}$/.test(sessionProof.id??'')) throw failed('MESSAGING_SESSION_BINDING_UNAVAILABLE');
    if (guard !== undefined && (!guard || guard.tenantId !== record.row.tenant_id || !(guard.revision === null || typeof guard.revision === "string" && guard.revision.length > 0 && guard.revision.length <= 160))) throw failed("KNOWLEDGE_UNAVAILABLE");
    // No payload rewrite or additional awaited operation after this final CAS.
    // IS NULL also fences the absent aggregate before a tenant's first publish.
    const knowledge = guard === undefined ? '' : ' AND (SELECT revision FROM luna_knowledge WHERE tenant_id = ?) IS ?';
    const bindings = [record.row.confirmation_hash,record.row.tenant_id,record.row.subject_id,record.row.session_hash,record.row.updated_at,
      sessionProof.id,record.row.tenant_id,record.row.subject_id,now(),now()+30000,record.row.subject_id];
    if(guard !== undefined)bindings.push(guard.tenantId,guard.revision);
    const result = await db.prepare(`UPDATE messaging_outbox SET updated_at = updated_at WHERE confirmation_hash = ? AND tenant_id = ? AND subject_id = ? AND session_hash = ? AND state = 'dispatching' AND updated_at = ?
      AND EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ? AND s.account_id = ? AND s.unetwork_subject = ?
        AND s.expires_at > ? AND s.access_expires_at > ? AND a.status = 'active' AND a.unetwork_subject = ? AND a.wallet_address = lower(s.wallet_address))${knowledge}`)
      .bind(...bindings).run();
    if (result?.success === false || result?.meta?.changes !== 1) throw new ProviderError("MESSAGING_AUTHORIZATION_CHANGED", 409);
  }
  // state/updated_at (the compare-and-set fields) are left untouched by re-key.
  const rekeying = rekeyMethods(db, [createRekeyTarget({ db, name: "messaging_outbox", table: "messaging_outbox", key: () => key, columns: [{ name: "payload", aad }] })]);
  return Object.freeze({ ready, put, load, unresolved, latestVerified, transition, fenceDispatch, ...rekeying });
}
