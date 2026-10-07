import { randomUUID } from 'node:crypto';
import { deriveStorageKey, parseStorageKey, sealString, openString } from './cloudflare-crypto.mjs';
import { communityFailure } from '../broadcast-community-policy.mjs';

const recordAad = r => JSON.stringify(['community-record-v1', r.tenant_id, r.kind, r.record_key, r.revision, r.updated_at]);
const jobAad = r => JSON.stringify(['community-job-v1', r.tenant_id, r.job_id, r.recipient_hash, r.input_hash, r.policy_revision, r.contact_revision, r.state, r.revision, r.reason, r.day_key, r.reserved, r.created_at, r.updated_at, r.lease_until]);
const RETENTION = 30 * 86400000;
const changed = result => { if (result?.success === false || result?.meta?.changes !== 1) throw communityFailure('COMMUNITY_STATE_CHANGED', 409); };

/** Direct encrypted SQL reads/CAS. No hydrate/flush snapshots or provider tokens. */
export function createD1BroadcastCommunityStore({ db, storageKey, now = Date.now }) {
  const key = deriveStorageKey(parseStorageKey(storageKey), 'broadcast-community-v1');
  async function loadRecord(tenant, kind, id) {
    const r = await db.prepare('SELECT * FROM community_records WHERE tenant_id = ? AND kind = ? AND record_key = ?').bind(tenant, kind, id).first();
    return r ? { revision: r.revision, value: JSON.parse(await openString(await key, r.payload, recordAad(r))) } : { revision: null, value: null };
  }
  async function saveRecord(tenant, kind, id, previous, value) {
    const r = { tenant_id: tenant, kind, record_key: id, revision: randomUUID(), updated_at: now() };
    const payload = await sealString(await key, JSON.stringify(value), recordAad(r));
    const result = previous === null
      ? await db.prepare('INSERT INTO community_records (tenant_id, kind, record_key, revision, updated_at, payload) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING').bind(tenant, kind, id, r.revision, r.updated_at, payload).run()
      : await db.prepare('UPDATE community_records SET revision = ?, updated_at = ?, payload = ? WHERE tenant_id = ? AND kind = ? AND record_key = ? AND revision = ?').bind(r.revision, r.updated_at, payload, tenant, kind, id, previous).run();
    changed(result);
    return { revision: r.revision, value };
  }
  const decode = async r => r ? { row: r, value: r.payload === null ? null : JSON.parse(await openString(await key, r.payload, jobAad(r))) } : null;
  const loadJob = async (tenant, id) => decode(await db.prepare('SELECT * FROM community_jobs WHERE tenant_id = ? AND job_id = ?').bind(tenant, id).first());
  async function recipientStatus(tenant, recipient) {
    const rows = await db.prepare("SELECT job_id, state, created_at FROM community_jobs WHERE tenant_id = ? AND recipient_hash = ? AND (state IN ('review','approved','dispatching','unconfirmed') OR (state = 'verified' AND created_at > ?)) LIMIT 100").bind(tenant, recipient, now() - 7 * 86400000).all();
    const pending = rows.results.find(r => r.state !== 'verified');
    return { pending: Boolean(pending), pendingJobId: pending?.job_id ?? null, pendingState: pending?.state ?? null, pendingCreatedAt: pending?.created_at ?? null, weekCount: rows.results.filter(r => r.state === 'verified').length };
  }
  async function putJob(tenant, job, policy) {
    const r = { tenant_id: tenant, job_id: job.jobId, recipient_hash: job.recipientHash, input_hash: job.inputHash, policy_revision: job.policyRevision,
      contact_revision: job.contactRevision, state: job.state, revision: randomUUID(), reason: job.reason, day_key: job.dayKey,
      reserved: job.state === 'review' ? 1 : 0, created_at: now(), updated_at: now(), lease_until: null };
    const payload = await sealString(await key, JSON.stringify(job), jobAad(r));
    // One atomic statement reserves review/message allowance and binds it to
    // current settings/contact. Concurrent Workers cannot overspend this cap.
    try {
      await db.prepare(`INSERT INTO community_jobs (tenant_id,job_id,recipient_hash,input_hash,policy_revision,contact_revision,state,revision,reason,day_key,reserved,created_at,updated_at,lease_until,payload)
        SELECT ?,?,?,?,?,?,?,?,?,?,?,?,?,?,? WHERE
        (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'owner') IS ? AND
        (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'contact' AND record_key = ?) IS ? AND
        (SELECT COUNT(*) FROM community_jobs WHERE tenant_id = ? AND day_key = ?) < 100 AND
        (SELECT COUNT(*) FROM community_jobs WHERE tenant_id = ?) < 2048 AND
        (? = 0 OR ((SELECT COALESCE(SUM(reserved),0) FROM community_jobs WHERE tenant_id = ? AND day_key = ?) < ? AND
          (SELECT COALESCE(SUM(reserved),0) FROM community_jobs WHERE tenant_id = ?) < ?)) ON CONFLICT DO NOTHING`)
        .bind(...Object.values(r), payload, tenant, job.policyRevision, tenant, job.recipientHash, job.contactRevision,
          tenant, job.dayKey, tenant, r.reserved, tenant, job.dayKey, policy.dailyLimit, tenant, policy.cumulativeLimit).run();
    } catch { throw communityFailure('COMMUNITY_STORAGE_UNAVAILABLE', 503); }
    const result = await loadJob(tenant, job.jobId);
    if (!result) throw communityFailure('COMMUNITY_LIMIT_OR_STATE_CHANGED', 409);
    return result;
  }
  async function transition(record, state, { leaseUntil = null, bindCurrent = false } = {}) {
    const r = { ...record.row, state, reason: record.value?.reason ?? record.row.reason, revision: randomUUID(), updated_at: now(), lease_until: leaseUntil };
    const payload = await sealString(await key, JSON.stringify(record.value), jobAad(r));
    const query = `UPDATE community_jobs SET state = ?, revision = ?, updated_at = ?, lease_until = ?, reason = ?, payload = ? WHERE tenant_id = ? AND job_id = ? AND revision = ?
      ${bindCurrent ? "AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'owner') IS ? AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'contact' AND record_key = ?) IS ?" : ''}`;
    const bindings = [state, r.revision, r.updated_at, leaseUntil, r.reason, payload, r.tenant_id, r.job_id, record.row.revision];
    if (bindCurrent) bindings.push(r.tenant_id, r.policy_revision, r.tenant_id, r.recipient_hash, r.contact_revision);
    changed(await db.prepare(query).bind(...bindings).run());
    return { row: r, value: record.value };
  }
  async function claimReview(record) {
    if (record.row.state !== 'review' || record.row.lease_until > now()) throw communityFailure('COMMUNITY_REVIEW_BUSY', 409);
    return transition(record, 'review', { leaseUntil: now() + 60000, bindCurrent: true });
  }
  async function list(tenant) {
    // Scrub only terminal message payloads. Metadata/reservations and uncertain
    // delivery barriers survive retention and never permit a repeat dispatch.
    await db.prepare("UPDATE community_jobs SET payload = NULL WHERE tenant_id = ? AND updated_at < ? AND state IN ('approved','rejected','suppressed','verified') AND payload IS NOT NULL").bind(tenant, now() - RETENTION).run();
    const rows = await db.prepare("SELECT * FROM community_jobs WHERE tenant_id = ? ORDER BY CASE WHEN state = 'review' THEN 0 WHEN state IN ('dispatching','unconfirmed') THEN 1 ELSE 2 END, created_at DESC, job_id DESC LIMIT 50").bind(tenant).all();
    return Promise.all(rows.results.map(decode));
  }
  async function metrics(tenant) {
    const rows = await db.prepare('SELECT state, COUNT(*) AS count FROM community_jobs WHERE tenant_id = ? GROUP BY state').bind(tenant).all();
    return Object.fromEntries(rows.results.map(r => [r.state, r.count]));
  }
  async function reserveModel(tenant, id, dayKey, amount, policy) {
    if (!Number.isSafeInteger(amount) || amount < 1 || !Number.isSafeInteger(policy.inferenceDailyMicroUsd) || !Number.isSafeInteger(policy.inferenceCumulativeMicroUsd)) throw communityFailure('COMMUNITY_BUDGET_INVALID');
    // This draft has no model caller. Future callers must reserve *before*
    // inference; uncertainty/errors never refund. Reusing a reservation fails.
    changed(await db.prepare(`INSERT INTO community_model_reservations (tenant_id,reservation_id,day_key,micro_usd) SELECT ?,?,?,?
      WHERE ? + (SELECT COALESCE(SUM(micro_usd),0) FROM community_model_reservations WHERE tenant_id = ? AND day_key = ?) <= ?
      AND ? + (SELECT COALESCE(SUM(micro_usd),0) FROM community_model_reservations WHERE tenant_id = ?) <= ? ON CONFLICT DO NOTHING`)
      .bind(tenant, id, dayKey, amount, amount, tenant, dayKey, policy.inferenceDailyMicroUsd, amount, tenant, policy.inferenceCumulativeMicroUsd).run());
  }
  async function planTenants(defaultTenant = null, after = null) {
    // Planning performs reads only. Old Queue wakeups can safely acknowledge a
    // missing checkpoint; they can never resurrect dispatch permission.
    await db.prepare("DELETE FROM community_records WHERE kind = 'plan' AND record_key LIKE 'work-community-%' AND updated_at < ?").bind(now() - RETENTION).run();
    const rows = await db.prepare("SELECT tenant_id FROM community_records WHERE kind = 'policy' AND tenant_id > ? ORDER BY tenant_id LIMIT 1").bind(after ?? '').all();
    return [...new Set([...(defaultTenant && (!after || defaultTenant > after) ? [defaultTenant] : []), ...rows.results.map(r => r.tenant_id)])].sort().slice(0,1);
  }
  async function findPlan(id) {
    const row = await db.prepare("SELECT tenant_id FROM community_records WHERE kind = 'plan' AND record_key = ? LIMIT 2").bind(id).all();
    if (row.results.length !== 1) return null;
    return { tenantId: row.results[0].tenant_id, ...await loadRecord(row.results[0].tenant_id, 'plan', id) };
  }
  return Object.freeze({ loadRecord, saveRecord, loadJob, putJob, recipientStatus, transition, claimReview, list, metrics, reserveModel, planTenants, findPlan });
}
