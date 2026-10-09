import { createD1GoogleOCRStore } from './storage/d1-google-ocr.mjs';
import { ACCOUNT_DISCLOSURE } from '../src/lib/account-disclosure.mjs';
import { ProviderError } from './provider-http.mjs';
export const OWNER_BETA_OCR_ACCOUNT = 'acct_16cf963c3e7d43ec9c9fb174de9b232c';
export const OWNER_CANONICAL_OCR_ACCOUNT = 'acct_0a61587b405e4210b9fce96dbf3b498b';
const fail = (code, status = 409) => { throw new ProviderError(code, status); };
export const primaryOCR = db => typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
export const ocrDigest = async value => Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))).toString('hex');
const UUID = /^[a-f0-9-]{36}$/;

// Used in both dispatch and result persistence. The receipt is not authority by
// itself: its current job, audited consent, session and testing window must join.
export function betaOCRFence(tenant, receiptId, revision, now = Date.now()) {
  if (tenant !== OWNER_BETA_OCR_ACCOUNT || !UUID.test(receiptId ?? '') || typeof revision !== 'string'
    || !Number.isSafeInteger(now)) fail('OWNER_BETA_OCR_PROOF_INVALID', 403);
  return { sql: `EXISTS(SELECT 1 FROM owner_beta_ocr_receipts r
    JOIN sessions s ON s.id=r.session_id AND s.account_id=r.beta_account_id
    JOIN accounts a ON a.id=s.account_id
    JOIN account_acceptance c ON c.account_id=a.id AND c.subject_id=s.unetwork_subject
    JOIN owner_beta_testing t ON t.beta_account_id=a.id
    WHERE r.id=? AND r.beta_account_id=? AND r.job_revision=? AND r.phase='dispatched' AND r.expires_at>?
    AND s.origin='https://beta.unetworknodes.io' AND s.expires_at>? AND s.access_expires_at>?
    AND a.status='active' AND a.unetwork_subject=s.unetwork_subject AND a.wallet_address=lower(s.wallet_address)
    AND s.updated_at=r.session_updated_at AND s.unetwork_subject=r.subject_id AND lower(s.wallet_address)=r.wallet_address AND s.chain_id=r.chain_id
    AND EXISTS(SELECT 1 FROM organizations o JOIN organization_members m ON m.organization_id=o.id WHERE o.account_id=a.id AND m.account_id=a.id AND m.role='owner' AND m.subject_id=s.unetwork_subject AND m.wallet_address=lower(s.wallet_address))
    AND c.revision=r.acceptance_revision AND c.google_decision='accepted' AND c.action IN ('accept_terms','accept_google')
    AND c.terms_version=? AND c.privacy_version=? AND c.google_version=?
    AND EXISTS(SELECT 1 FROM account_acceptance_events e WHERE e.account_id=c.account_id AND e.subject_id=c.subject_id
      AND e.revision=c.revision AND e.terms_version=c.terms_version AND e.privacy_version=c.privacy_version
      AND e.google_version=c.google_version AND e.google_decision='accepted' AND e.action=c.action
      AND e.accepted_at=c.accepted_at AND e.recorded_at=c.updated_at)
    AND t.enabled=1 AND t.revision=r.testing_revision AND t.expires_at>?)`,
    values: [receiptId, tenant, revision, now, now, now + 30000,
      ACCOUNT_DISCLOSURE.termsVersion, ACCOUNT_DISCLOSURE.privacyVersion, ACCOUNT_DISCLOSURE.googleVersion, now] };
}

export function createBetaOCRReceiptStore({ db, now = Date.now } = {}) {
  const current = () => primaryOCR(db);
  async function read(id) {
    const r = await current().prepare('SELECT * FROM owner_beta_ocr_receipts WHERE id=? AND beta_account_id=?')
      .bind(id, OWNER_BETA_OCR_ACCOUNT).first();
    if (!r) fail('OWNER_BETA_OCR_RECEIPT_REQUIRED', 403);
    return r;
  }
  const jobFence = r => r.kind === 'guide'
    ? { sql: 'EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=? AND purged=0 AND expires_at>?)',
      values: [r.beta_account_id, r.job_id, r.job_revision, new Date(now()).toISOString()] }
    : { sql: 'EXISTS(SELECT 1 FROM luna_knowledge WHERE tenant_id=? AND revision=?)', values: [r.beta_account_id, r.job_revision] };
  return Object.freeze({ read,
    async assertLease(r) {
      const job = jobFence(r);
      const row = await current().prepare(`SELECT id FROM owner_beta_ocr_receipts WHERE id=? AND expires_at>? AND ${job.sql}`)
        .bind(r.id,now(),...job.values).first();
      if (!row) fail('OWNER_BETA_OCR_LEASE_CHANGED');
    },
    async prepare(r) {
      if (r.beta_account_id !== OWNER_BETA_OCR_ACCOUNT || !UUID.test(r.id) || !['knowledge','guide'].includes(r.kind)
        || !/^[a-f0-9]{64}$/.test(r.input_digest) || !/^[a-f0-9]{64}$/.test(r.attempt_id)
        || !Number.isSafeInteger(r.expires_at) || r.expires_at <= now() || r.expires_at > now()+60000) fail('OWNER_BETA_OCR_RECEIPT_INVALID', 400);
      const columns = ['id','beta_account_id','kind','job_id','job_revision','attempt_id','input_digest','mime','units',
        'session_id','session_updated_at','subject_id','wallet_address','chain_id','acceptance_revision','testing_revision','configuration_id','expires_at'];
      const job = jobFence(r);
      await current().prepare(`INSERT INTO owner_beta_ocr_receipts(${columns.join(',')},phase) SELECT ${columns.map(()=>'?').join(',')},'prepared'
        WHERE ${job.sql} AND (SELECT count(*) FROM owner_beta_ocr_receipts WHERE beta_account_id=?)<1000 ON CONFLICT DO NOTHING`).bind(...columns.map(k=>r[k]),...job.values,r.beta_account_id).run();
      const saved = await read(r.id);
      if (columns.some(k => k !== 'expires_at' && saved[k] !== r[k]) || saved.expires_at <= now() || saved.phase !== 'prepared') fail('OWNER_BETA_OCR_ATTEMPT_UNCERTAIN');
      return saved;
    },
    async dispatch(r, proof) {
      const job = jobFence(r);
      // Change phase inside the same beta statement that checks current consent.
      // r.phase in the helper refers to the resulting value only for result saves;
      // replace that fixed predicate here to check the prepared predecessor.
      const fence = betaOCRFence(r.beta_account_id, r.id, r.job_revision, now());
      const changed = await current().prepare(`UPDATE owner_beta_ocr_receipts SET phase='dispatched' WHERE id=? AND phase='prepared'
        AND ${job.sql} AND ${fence.sql.replace("r.phase='dispatched'", "r.phase='prepared'")}
        AND EXISTS(SELECT 1 FROM sessions WHERE id=? AND updated_at=? AND unetwork_subject=? AND lower(wallet_address)=? AND chain_id=?)`)
        .bind(r.id,...job.values,...fence.values,proof.sessionId,proof.sessionUpdatedAt,proof.subjectId,proof.walletAddress,proof.chainId).run();
      if (changed.meta?.changes !== 1) fail('OWNER_BETA_OCR_DISPATCH_DENIED', 403);
    },
  });
}

// This path does not modify direct production OCR's job/lease/session SQL.
// The only canonical writes are irreversible reservations, phase and audit.
export function createCanonicalBetaOCRLedger({ db, current, owner } = {}) {
  const store = createD1GoogleOCRStore({ db });
  return { usage: store.usage, reserve: store.reserve, complete: store.complete,
    async dispatch(project, tenant, attempt, guard, caps) {
      await current();
      if (tenant !== OWNER_CANONICAL_OCR_ACCOUNT || !attempt.startsWith('owner-beta-ocr:') || guard.acceptance?.actor !== owner?.subjectId) fail('OWNER_BETA_OCR_OWNER_REQUIRED', 403);
      const audit = JSON.stringify({ ...guard.acceptance, betaAccountId: OWNER_BETA_OCR_ACCOUNT, receiptId: guard.id });
      const result = await db.prepare(`UPDATE luna_ocr_reservations SET phase='dispatched',dispatch_acceptance_json=?
        WHERE project_id=? AND tenant_id=? AND attempt_id=? AND phase='reserved'
        AND EXISTS(SELECT 1 FROM accounts a JOIN organizations o ON o.account_id=a.id JOIN organization_members m ON m.account_id=a.id AND m.organization_id=o.id
          WHERE a.id=? AND a.unetwork_subject=? AND a.wallet_address=? AND a.status='active' AND m.role='owner' AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address)
        AND (SELECT coalesce(sum(units),0) FROM luna_ocr_reservations WHERE project_id=?)<=?
        AND (SELECT coalesce(sum(reserved_micros),0) FROM luna_ocr_reservations WHERE project_id=?)<=?
        AND (SELECT coalesce(sum(units),0) FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?)<=?
        AND (SELECT coalesce(sum(reserved_micros),0) FROM luna_ocr_reservations WHERE project_id=? AND tenant_id=?)<=?`)
        .bind(audit,project,tenant,attempt,tenant,owner.subjectId,owner.walletAddress,project,caps.globalUnits,project,caps.globalMicros,
          project,tenant,caps.tenantUnits,project,tenant,caps.tenantMicros).run();
      if (result.meta?.changes !== 1) fail('OCR_ATTEMPT_UNCERTAIN');
      // No refunds if the beta fence fails next. A dispatched attempt is spent.
    },
  };
}
