import { createHash, randomUUID } from 'node:crypto';
import { deriveStorageKey, parseStorageKey, sealString, openString } from './cloudflare-crypto.mjs';
import { ProviderError } from '../provider-http.mjs';

const columns = 'tenant_id = ? AND subject_id = ? AND session_hash = ? AND walk_id = ?';
const identity = (scope, id) => [scope.tenantId, scope.subjectId, scope.sessionHash, id];
const authenticatedIdentity = values => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const aad = r => authenticatedIdentity(['broadcast-audience-v1', r.tenant_id, r.subject_id, r.session_hash, r.walk_id, r.revision, r.expires_at]);
const pageAad = (scope, id, offset) => authenticatedIdentity(['broadcast-audience-page-v1', ...identity(scope, id), offset]);
const failure = (code, status = 409) => new ProviderError(`MESSAGING_BROADCAST_${code}`, status);

/** Encrypted read checkpoints. CAS/lease survives Worker replacement; no sends. */
export function createD1BroadcastAudienceStore({ db, storageKey, now = Date.now }) {
  const key = deriveStorageKey(parseStorageKey(storageKey), 'broadcast-audience-v1');
  async function read(scope, id) {
    const row = await db.prepare(`SELECT * FROM broadcast_audience_walks WHERE ${columns} AND expires_at > ?`).bind(...identity(scope, id), now()).first();
    if (!row) throw failure('RESOLUTION_EXPIRED');
    return { row, value: JSON.parse(await openString(await key, row.payload, aad(row))) };
  }
  async function create(scope, value) {
    await db.prepare('DELETE FROM broadcast_audience_walks WHERE expires_at <= ?').bind(now()).run();
    const row = { tenant_id: scope.tenantId, subject_id: scope.subjectId, session_hash: scope.sessionHash, walk_id: value.id, revision: randomUUID(), expires_at: value.expiresAt };
    const payload = await sealString(await key, JSON.stringify(value), aad(row));
    const result = await db.prepare(`INSERT INTO broadcast_audience_walks (tenant_id,subject_id,session_hash,walk_id,revision,expires_at,lease_until,payload)
      SELECT ?,?,?,?,?,?,NULL,? WHERE (SELECT COUNT(*) FROM broadcast_audience_walks WHERE tenant_id = ? AND subject_id = ? AND session_hash = ?) < 16`)
      .bind(...identity(scope, value.id), row.revision, row.expires_at, payload, scope.tenantId, scope.subjectId, scope.sessionHash).run();
    if (result.meta?.changes !== 1) throw failure('RESOLUTION_CAPACITY', 429);
    return { row: { ...row, lease_until: null }, value };
  }
  async function claim(record) {
    const r = record.row;
    // Revision is the unique claim fence; an expired claim cannot overwrite a successor.
    const next = { ...r, revision: randomUUID(), lease_until: now() + 120000 };
    const payload = await sealString(await key, JSON.stringify(record.value), aad(next));
    const changed = await db.prepare(`UPDATE broadcast_audience_walks SET revision = ?, payload = ?, lease_until = ? WHERE ${columns} AND revision = ? AND expires_at > ? AND (lease_until IS NULL OR lease_until <= ?)`)
      .bind(next.revision, payload, next.lease_until, r.tenant_id, r.subject_id, r.session_hash, r.walk_id, r.revision, now(), now()).run();
    if (changed.meta?.changes !== 1) throw failure('RESOLUTION_BUSY');
    return { row: next, value: record.value };
  }
  async function pages(scope, id, throughOffset = 10001) {
    // A later concurrent page must not turn an older metadata read into a
    // mismatched snapshot. Committed earlier pages are immutable.
    const rows = await db.prepare(`SELECT page_offset,payload FROM broadcast_audience_pages WHERE ${columns} AND page_offset < ? ORDER BY page_offset`).bind(...identity(scope, id), throughOffset).all();
    return Promise.all(rows.results.map(async r => ({ offset: r.page_offset, results: JSON.parse(await openString(await key, r.payload, pageAad(scope, id, r.page_offset))) })));
  }
  async function save(scope, record, offset, results, value) {
    const r = record.row, next = { ...r, revision: randomUUID() };
    const payload = await sealString(await key, JSON.stringify(value), aad(next));
    const pagePayload = await sealString(await key, JSON.stringify(results), pageAad(scope, r.walk_id, offset));
    const guard = `EXISTS(SELECT 1 FROM broadcast_audience_walks WHERE ${columns} AND revision = ?)`;
    await db.batch([
      db.prepare(`UPDATE broadcast_audience_walks SET revision = ?, payload = ?, lease_until = NULL WHERE ${columns} AND revision = ? AND expires_at > ? AND lease_until > ?`)
        .bind(next.revision, payload, ...identity(scope, r.walk_id), r.revision, now(), now()),
      db.prepare(`INSERT INTO broadcast_audience_pages (tenant_id,subject_id,session_hash,walk_id,page_offset,payload) SELECT ?,?,?,?,?,? WHERE ${guard}`)
        .bind(...identity(scope, r.walk_id), offset, pagePayload, ...identity(scope, r.walk_id), next.revision),
    ]);
    const current = await read(scope, r.walk_id);
    if (current.row.revision !== next.revision) throw failure('RESOLUTION_BUSY');
    return current;
  }
  return Object.freeze({ create, read, claim, pages, save });
}
