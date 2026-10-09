import { createGoogleVision } from './owner-beta-ocr-google-vision.mjs';
import { createOwnerBetaSessionProof } from './owner-beta-ocr-session-proof.mjs';
import { createAccountAcceptance } from './owner-beta-ocr-account-acceptance.mjs';
import { assertOwnerBetaTesting } from './owner-beta-testing.mjs';
import { createProviderHttp, ProviderError } from './owner-beta-ocr-provider-http.mjs';
import { betaReadOnlyFetch } from './beta-policy.mjs';
import { ownerBetaSafeFetch } from './owner-beta-safe-fetch.mjs';
import { createBetaOCRReceiptStore, createCanonicalBetaOCRLedger, OWNER_CANONICAL_OCR_ACCOUNT,
  OWNER_BETA_OCR_ACCOUNT, ocrDigest, primaryOCR } from './owner-beta-ocr-store.mjs';
const fail = (code, status = 403) => { throw new ProviderError(code, status); };
const shape = (v, keys) => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).sort().join(',') === [...keys].sort().join(',');
const consentKeys = ['ocrProvider','ocrTermsVersion','ocrConfigurationId'];

/** Private in-place production capability. Never expose a generic extraction,
 * URL, tenant, database or provider configuration argument. */
export function createOwnerBetaOCRApi({ env, fetchImpl = fetch, now = Date.now } = {}) {
  if (env.OWNER_BETA_OCR_ENABLED !== '1' || env.NODE_ENV !== 'production' || env.BFF_MODE !== 'live'
    || env.NODEHUB_DEPLOYMENT !== 'cloudflare-workers' || env.UNETWORK_ALLOWED_ORIGINS !== 'https://manage.unetworknodes.io'
    || !env.DB?.prepare || !env.BETA_PROOF_DB?.prepare || env.DB === env.BETA_PROOF_DB
    || env.GOOGLE_VISION_PROJECT_ID !== 'gen-lang-client-0699133718'
    || Number(env.GOOGLE_VISION_GLOBAL_MAX_UNITS) !== 100 || Number(env.GOOGLE_VISION_GLOBAL_MAX_MICROS) !== 150000)
    fail('OWNER_BETA_OCR_NOT_CONNECTED', 503);
  let tenantApproval;
  try { tenantApproval = JSON.parse(env.GOOGLE_VISION_TENANT_APPROVALS)[OWNER_CANONICAL_OCR_ACCOUNT]; } catch { /* fail closed */ }
  if (tenantApproval?.maxUnits !== 100 || tenantApproval?.maxMicros !== 150000) fail('OWNER_BETA_OCR_NOT_CONNECTED', 503);
  const safeFetch = ownerBetaSafeFetch(fetchImpl);
  const proofs = createOwnerBetaSessionProof({ db: env.BETA_PROOF_DB, now,
    requestUser: createProviderHttp({ redactTransportErrors: true, fetchImpl: betaReadOnlyFetch(safeFetch), maxBytes: 65536 }) });
  async function owner() {
    const row = await primaryOCR(env.DB).prepare(`SELECT a.id,a.unetwork_subject,a.wallet_address FROM accounts a
      WHERE a.id=? AND a.status='active' AND EXISTS(SELECT 1 FROM organizations o JOIN organization_members m ON m.organization_id=o.id
      WHERE o.account_id=a.id AND m.account_id=a.id AND m.role='owner' AND m.subject_id=a.unetwork_subject AND m.wallet_address=a.wallet_address)`)
      .bind(OWNER_CANONICAL_OCR_ACCOUNT).first();
    if (!row || typeof row.unetwork_subject !== 'string' || !/^0x[0-9a-f]{40}$/.test(row.wallet_address)) fail('OWNER_BETA_OCR_OWNER_REQUIRED');
    return { tenantId: row.id, subjectId: row.unetwork_subject, walletAddress: row.wallet_address };
  }
  async function operation(credentials, command, requireOCR = true) {
    const canonical = await owner(), proof = await (requireOCR ? proofs.authorizeOCR : proofs.authorize)(credentials, canonical);
    if (proof.betaAccountId !== OWNER_BETA_OCR_ACCOUNT) fail('OWNER_BETA_OCR_OWNER_REQUIRED');
    const betaSession = { ...canonical, tenantId: proof.betaAccountId };
    const acceptance = createAccountAcceptance({ db: primaryOCR(env.BETA_PROOF_DB), now });
    const receipts = createBetaOCRReceiptStore({ db: env.BETA_PROOF_DB, now });
    let receipt, testing;
    const current = async () => {
      if (JSON.stringify(await owner()) !== JSON.stringify(canonical)) fail('OWNER_BETA_OCR_OWNER_CHANGED', 409);
      await (requireOCR ? proofs.assertCurrentOCR : proofs.assertCurrent)(proof, canonical);
      if (requireOCR) await acceptance.requireGoogle(betaSession);
      if (testing) await assertOwnerBetaTesting(env.BETA_PROOF_DB, proof.betaAccountId, testing.revision, now);
      if (receipt) {
        await receipts.assertLease(receipt);
        const fresh = await receipts.read(receipt.id);
        if (fresh.job_revision !== receipt.job_revision || fresh.expires_at <= now()) fail('OWNER_BETA_OCR_LEASE_CHANGED', 409);
      }
      return { id: receipt?.id, revision: receipt?.job_revision };
    };
    const providerFetch = async (url, init) => {
      if (!['https://oauth2.googleapis.com/token','https://vision.googleapis.com/v1/images:annotate','https://vision.googleapis.com/v1/files:annotate'].includes(String(url))
        || init?.method !== 'POST' || init?.redirect !== 'manual') fail('OWNER_BETA_OCR_TRANSPORT_DENIED');
      return safeFetch(url, init);
    };
    const google = createGoogleVision({ env, now, fetchImpl: providerFetch, reservationStore: createCanonicalBetaOCRLedger({ db: primaryOCR(env.DB), current, owner: canonical }),
      accountAcceptance: { requireGoogle: async () => { await current(); return acceptance.requireGoogle(betaSession); } },
      sessionProof: () => ({ id: proof.sessionId }),
      beforeProvider: async () => {
        await current();
        if (!receipt || !testing) fail('OWNER_BETA_OCR_RECEIPT_REQUIRED');
        // OAuth already completed, canonical claim already irreversible. This is
        // the final authorization linearization point, immediately before Vision.
        await receipts.dispatch(receipt, proof);
      },
    });
    const result = await command({ canonical, proof, betaSession, receipts, google, current,
      setReceipt: r => { receipt = r; }, setTesting: value => { testing = value; } });
    await current();
    return result;
  }
  return Object.freeze({
    profile: credentials => operation(credentials, c => c.google.profile(c.canonical), false),
    authorize: async (credentials, consent) => {
      if (!shape(consent, consentKeys)) fail('OWNER_BETA_OCR_INPUT_INVALID', 400);
      return operation(credentials, async c => { await c.google.authorize(c.canonical, consent); return { authorized: true }; });
    },
    extract: async (credentials, body) => {
      if (!shape(body, ['receiptId','image','mime','pageCount','consent']) || !shape(body.consent, consentKeys)
        || !/^[a-f0-9-]{36}$/.test(body.receiptId ?? '') || typeof body.image !== 'string' || !body.image.length || body.image.length > 2796204
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.image)
        || !['image/png','image/jpeg','application/pdf'].includes(body.mime)
        || !Number.isSafeInteger(body.pageCount) || body.pageCount < 1 || body.pageCount > 5
        || body.mime !== 'application/pdf' && body.pageCount !== 1) fail('OWNER_BETA_OCR_INPUT_INVALID', 400);
      return operation(credentials, async c => {
        const r = await c.receipts.read(body.receiptId);
        if (r.phase !== 'prepared' || r.session_id !== c.proof.sessionId || r.acceptance_revision !== c.proof.acceptanceRevision
          || r.session_updated_at !== c.proof.sessionUpdatedAt || r.subject_id !== c.proof.subjectId || r.wallet_address !== c.proof.walletAddress || r.chain_id !== c.proof.chainId
          || r.configuration_id !== body.consent.ocrConfigurationId || r.mime !== body.mime || r.units !== body.pageCount
          || r.input_digest !== await ocrDigest(body.image) || !/^[a-f0-9]{64}$/.test(r.attempt_id)) fail('OWNER_BETA_OCR_ATTEMPT_CHANGED', 409);
        const testing = await assertOwnerBetaTesting(env.BETA_PROOF_DB, c.proof.betaAccountId, r.testing_revision, now);
        c.setReceipt(r); c.setTesting(testing);
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 25000);
        try {
          const result = await c.google.extract({ session: c.canonical, image: body.image, mime: body.mime, pageCount: body.pageCount,
            consent: body.consent, attemptId: 'owner-beta-ocr:' + r.attempt_id, guide: r.kind === 'guide',
            assertSession: c.current, signal: controller.signal });
          return { ...result, betaOCRProof: r.id };
        } finally { clearTimeout(timer); }
      });
    },
  });
}
