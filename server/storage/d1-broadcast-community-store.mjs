import { randomUUID } from 'node:crypto';
import { deriveStorageKey, parseStorageKey, sealString, openString } from './cloudflare-crypto.mjs';
import { communityFailure } from '../broadcast-community-policy.mjs';
import { createRekeyTarget, rekeyMethods } from './d1-rekey.mjs';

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
  // Authority creation linearizes in one SQL statement after encryption.
  // Durable logout, changed owner policy or withdrawn review blocks the write.
  async function saveActivation(session,previous,value,{sessionProof,policyRevision,approvals}={}) {
    if(!sessionProof || !/^[A-Za-z0-9_-]{43}$/.test(sessionProof.id??'') || !Array.isArray(approvals) || !approvals.length || approvals.length>25)throw communityFailure('COMMUNITY_SESSION_FENCE_REQUIRED',503);
    const tenant=session.tenantId,r={tenant_id:tenant,kind:'policy',record_key:'activation',revision:randomUUID(),updated_at:now()};
    const payload=await sealString(await key,JSON.stringify(value),recordAad(r));
    const sql=`EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.id=? AND s.account_id=? AND s.unetwork_subject=? AND s.expires_at>? AND s.access_expires_at>? AND a.status='active' AND a.unetwork_subject=? AND a.wallet_address=lower(s.wallet_address))
      AND (SELECT revision FROM community_records WHERE tenant_id=? AND kind='policy' AND record_key='owner') IS ?
      ${approvals.map(()=>"AND EXISTS(SELECT 1 FROM community_jobs WHERE tenant_id=? AND job_id=? AND revision=? AND state='approved' AND policy_revision IS ?)").join(' ')}`;
    const bindings=[sessionProof.id,tenant,session.subjectId,now(),now()+30000,session.subjectId,tenant,policyRevision,
      ...approvals.flatMap(j=>[tenant,j.jobId,j.revision,policyRevision])];
    const result=previous===null
      ? await db.prepare(`INSERT INTO community_records (tenant_id,kind,record_key,revision,updated_at,payload) SELECT ?,?,?,?,?,? WHERE ${sql} ON CONFLICT DO NOTHING`).bind(tenant,'policy','activation',r.revision,r.updated_at,payload,...bindings).run()
      : await db.prepare(`UPDATE community_records SET revision=?,updated_at=?,payload=? WHERE tenant_id=? AND kind='policy' AND record_key='activation' AND revision=? AND ${sql}`).bind(r.revision,r.updated_at,payload,tenant,previous,...bindings).run();
    changed(result);return {revision:r.revision,value};
  }
  const decode = async r => r ? { row: r, value: r.payload === null ? null : JSON.parse(await openString(await key, r.payload, jobAad(r))) } : null;
  const loadJob = async (tenant, id) => decode(await db.prepare('SELECT * FROM community_jobs WHERE tenant_id = ? AND job_id = ?').bind(tenant, id).first());
  async function recipientStatus(tenant, recipient) {
    const rows = await db.prepare("SELECT job_id, state, created_at FROM community_jobs WHERE tenant_id = ? AND recipient_hash = ? AND (state IN ('review','approved','dispatching','unconfirmed') OR (state = 'verified' AND updated_at > ?)) LIMIT 100").bind(tenant, recipient, now() - 7 * 86400000).all();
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
  function knowledgeFence(tenant, guard) {
    if (guard === null || guard === undefined) return {sql:'',bindings:[]};
    if (guard.tenantId !== tenant || (guard.revision !== null && (typeof guard.revision !== 'string' || !guard.revision.length || guard.revision.length > 160))) throw communityFailure('COMMUNITY_KNOWLEDGE_UNAVAILABLE',503);
    return {sql:' AND (SELECT revision FROM luna_knowledge WHERE tenant_id = ?) IS ?',bindings:[tenant,guard.revision]};
  }
  async function transition(record, state, { leaseUntil = null, bindCurrent = false, knowledgeGuard = null, communityContextFence = null } = {}) {
    const r = { ...record.row, state, reason: record.value?.reason ?? record.row.reason, revision: randomUUID(), updated_at: now(), lease_until: leaseUntil };
    const payload = await sealString(await key, JSON.stringify(record.value), jobAad(r));
    const knowledge = knowledgeFence(r.tenant_id,knowledgeGuard);
    if(communityContextFence && (!communityContextFence.sql?.startsWith('EXISTS(')||/;/.test(communityContextFence.sql)||!Array.isArray(communityContextFence.bindings)))throw communityFailure('COMMUNITY_STATE_CHANGED',409);
    const query = `UPDATE community_jobs SET state = ?, revision = ?, updated_at = ?, lease_until = ?, reason = ?, payload = ? WHERE tenant_id = ? AND job_id = ? AND revision = ?
      ${bindCurrent ? "AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'owner') IS ? AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'contact' AND record_key = ?) IS ?" : ''}${knowledge.sql}${communityContextFence ? ` AND ${communityContextFence.sql}` : ''}`;
    const bindings = [state, r.revision, r.updated_at, leaseUntil, r.reason, payload, r.tenant_id, r.job_id, record.row.revision];
    if (bindCurrent) bindings.push(r.tenant_id, r.policy_revision, r.tenant_id, r.recipient_hash, r.contact_revision);
    bindings.push(...knowledge.bindings,...(communityContextFence?.bindings??[]));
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
  async function findDelivery(id) {
    const rows=await db.prepare('SELECT tenant_id FROM community_jobs WHERE job_id = ? LIMIT 2').bind(id).all();
    return rows.results.length===1?loadJob(rows.results[0].tenant_id,id):null;
  }
  async function deliveryCandidate(tenant,approvedIds=[],after='') {
    const ids=approvedIds.filter(v=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v)).slice(0,25);
    const row=await db.prepare(`SELECT job_id FROM community_jobs WHERE tenant_id = ? AND (lease_until IS NULL OR lease_until <= ?) AND (state IN ('dispatching','unconfirmed') OR (state = 'approved' AND job_id IN (${ids.length?ids.map(()=>'?').join(','):'NULL'}))) ORDER BY CASE WHEN job_id > ? THEN 0 ELSE 1 END, job_id LIMIT 1`).bind(tenant,now(),...ids,after).first();
    return row?loadJob(tenant,row.job_id):null;
  }
  async function reserveDelivery(job,activation,dayKey,policy) {
    const tenant=job.row.tenant_id,a=activation.value;
    // Every attempt consumes an allowance conservatively, including failures.
    // Reusing a job only reads the same reservation; lowered/changed activation
    // still must pass the independent final gate before any provider POST.
    await db.prepare(`INSERT INTO community_delivery_reservations (tenant_id,job_id,activation_id,day_key,created_at)
      SELECT ?,?,?,?,? WHERE
      (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'activation') IS ? AND
      (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'owner') IS ? AND
      (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'contact' AND record_key = ?) IS ? AND
      EXISTS(SELECT 1 FROM community_jobs WHERE tenant_id = ? AND job_id = ? AND revision = ? AND state = 'dispatching') AND
      (SELECT COUNT(*) FROM community_delivery_reservations WHERE tenant_id = ? AND day_key = ?) < ? AND
      (SELECT COUNT(*) FROM community_delivery_reservations WHERE tenant_id = ?) < ? AND
      (SELECT COUNT(*) FROM community_delivery_reservations WHERE tenant_id = ? AND activation_id = ?) < ? ON CONFLICT DO NOTHING`)
      .bind(tenant,job.row.job_id,a.activationId,dayKey,now(),tenant,activation.revision,tenant,job.row.policy_revision,
        tenant,job.row.recipient_hash,job.row.contact_revision,tenant,job.row.job_id,job.row.revision,
        tenant,dayKey,Math.min(policy.dailyLimit,a.dailyLimit),tenant,policy.cumulativeLimit,tenant,a.activationId,a.cumulativeLimit).run();
    const reserved=await db.prepare('SELECT activation_id FROM community_delivery_reservations WHERE tenant_id = ? AND job_id = ?').bind(tenant,job.row.job_id).first();
    if (reserved?.activation_id!==a.activationId) throw communityFailure('COMMUNITY_DELIVERY_LIMIT_OR_STATE_CHANGED',409);
  }
  async function claimDeliveryContact(job,contact,activation) {
    const tenant=job.row.tenant_id;
    const value={...contact.value,lastContactAt:now(),deliveryJobId:job.row.job_id,deliveryLeaseUntil:now()+60000};
    const r={tenant_id:tenant,kind:'contact',record_key:job.row.recipient_hash,revision:randomUUID(),updated_at:now()};
    const payload=await sealString(await key,JSON.stringify(value),recordAad(r));
    changed(await db.prepare(`UPDATE community_records SET revision = ?, updated_at = ?, payload = ? WHERE tenant_id = ? AND kind = 'contact' AND record_key = ? AND revision = ?
      AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'owner') IS ?
      AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'activation') IS ?
      AND EXISTS(SELECT 1 FROM community_jobs WHERE tenant_id = ? AND job_id = ? AND revision = ? AND state = 'dispatching')
      AND EXISTS(SELECT 1 FROM community_delivery_reservations WHERE tenant_id = ? AND job_id = ? AND activation_id = ?)`)
      .bind(r.revision,r.updated_at,payload,tenant,r.record_key,contact.revision,tenant,job.row.policy_revision,tenant,activation.revision,
        tenant,job.row.job_id,job.row.revision,tenant,job.row.job_id,activation.value.activationId).run());
    return {revision:r.revision,value};
  }
  async function fenceDelivery(job,contactRevision,activationRevision,sessionProof,subjectId,knowledgeGuard=null) {
    if (!sessionProof || !/^[A-Za-z0-9_-]{43}$/.test(sessionProof.id??'')) throw communityFailure('COMMUNITY_SESSION_FENCE_REQUIRED',503);
    const r={...job.row,revision:randomUUID(),updated_at:now()};
    const payload=await sealString(await key,JSON.stringify(job.value),jobAad(r));
    const knowledge = knowledgeFence(r.tenant_id,knowledgeGuard);
    // Dispatch linearizes here. A mute, support contact, pause, activation
    // change, knowledge publication or durable logout that lands before this statement prevents POST.
    // No asynchronous authorization work follows this successfully landed CAS.
    changed(await db.prepare(`UPDATE community_jobs SET revision = ?, updated_at = ?, payload = ? WHERE tenant_id = ? AND job_id = ? AND revision = ? AND state = 'dispatching' AND lease_until > ?
      AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'owner') IS ?
      AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'contact' AND record_key = ?) IS ?
      AND (SELECT revision FROM community_records WHERE tenant_id = ? AND kind = 'policy' AND record_key = 'activation') IS ?
      AND EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ? AND s.account_id = ? AND s.unetwork_subject = ?
        AND s.expires_at > ? AND s.access_expires_at > ? AND a.status = 'active' AND a.unetwork_subject = ? AND a.wallet_address = lower(s.wallet_address))${knowledge.sql}`)
      .bind(r.revision,r.updated_at,payload,r.tenant_id,r.job_id,job.row.revision,now(),r.tenant_id,r.policy_revision,
        r.tenant_id,r.recipient_hash,contactRevision,r.tenant_id,activationRevision,sessionProof.id,r.tenant_id,subjectId,now(),now()+30000,subjectId,...knowledge.bindings).run());
    return {row:r,value:job.value};
  }
  // Re-key keeps revision/updated_at untouched, so every revision fence above
  // still holds; the AAD builders are the same ones the reads use.
  const rekeying = rekeyMethods(db, [
    createRekeyTarget({ db, name: 'community_records', table: 'community_records', key: () => key, columns: [{ name: 'payload', aad: recordAad }] }),
    createRekeyTarget({ db, name: 'community_jobs', table: 'community_jobs', key: () => key, columns: [{ name: 'payload', aad: jobAad }] }),
  ]);
  return Object.freeze({ loadRecord, saveRecord, saveActivation, loadJob, putJob, recipientStatus, transition, claimReview, list, metrics, reserveModel, planTenants, findPlan,
    findDelivery,deliveryCandidate,reserveDelivery,claimDeliveryContact,fenceDelivery, ...rekeying });
}
