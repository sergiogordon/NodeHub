import { ownerBetaRpcCall } from './owner-beta-rpc.mjs';
import { createAccountAcceptance } from './account-acceptance.mjs';
import { assertOwnerBetaTesting } from './owner-beta-testing.mjs';
import { ProviderError } from './provider-http.mjs';
import { createBetaOCRReceiptStore, OWNER_BETA_OCR_ACCOUNT, ocrDigest, primaryOCR } from './owner-beta-ocr-store.mjs';
const fail = (code, status = 403) => { throw new ProviderError(code, status); };
const consentOf = c => ({ ocrProvider: c?.ocrProvider, ocrTermsVersion: c?.ocrTermsVersion, ocrConfigurationId: c?.ocrConfigurationId });
export function createOwnerBetaOCRClient({ env, walletSessions, flushStorage = async () => {}, now = Date.now } = {}) {
  if (env.OWNER_BETA_OCR_ENABLED !== '1' || env.NODEHUB_RELEASE_CHANNEL !== 'beta'
    || env.UNETWORK_ALLOWED_ORIGINS !== 'https://beta.unetworknodes.io' || !env.DB?.prepare
    || typeof env.OWNER_BETA_OCR?.extract !== 'function') fail('OWNER_BETA_OCR_NOT_CONNECTED', 503);
  const receipts = createBetaOCRReceiptStore({ db: env.DB, now });
  const acceptance = createAccountAcceptance({ db: primaryOCR(env.DB), now });
  async function credentials(session) {
    if (session?.tenantId !== OWNER_BETA_OCR_ACCOUNT || session.origin !== 'https://beta.unetworknodes.io') fail('OWNER_BETA_OCR_OWNER_REQUIRED');
    await flushStorage();
    const { id } = walletSessions.tenantSessionProof(session.tenantId, session);
    return { sessionId: id, accessToken: session.accessToken };
  }
  return Object.freeze({
    profile: async s => ownerBetaRpcCall(env.OWNER_BETA_OCR, 'profile', await credentials(s)),
    authorize: async (s, consent) => {
      // Reject a paused visual import before creating a queued job or invoking
      // the private provider capability; native text imports remain local.
      await assertOwnerBetaTesting(env.DB, s.tenantId, null, now);
      await ownerBetaRpcCall(env.OWNER_BETA_OCR, 'authorize', await credentials(s), consentOf(consent));
      return { acceptance: await acceptance.requireGoogle(s) };
    },
    extract: async ({ session, image, mime, pageCount, consent, attemptId, guide = false, signal, deadline,
      assertSession, onDispatch = async () => {} }) => {
      if (typeof assertSession !== 'function' || typeof image !== 'string' || image.length > 2796204
        || typeof attemptId !== 'string' || attemptId.length > 150) fail('OWNER_BETA_OCR_INPUT_INVALID', 400);
      const check = async () => { if (signal?.aborted) fail('GOOGLE_OCR_CANCELLED', 409); return assertSession(); };
      if (!Number.isSafeInteger(deadline) || deadline <= now() || deadline > now()+30000) fail('OWNER_BETA_OCR_LEASE_CHANGED', 409);
      await check();
      const creds = await credentials(session), accepted = await acceptance.requireGoogle(session);
      const testing = await assertOwnerBetaTesting(env.DB, session.tenantId, null, now);
      // The beta job records uncertainty before issuing a persistent remote call.
      await onDispatch();
      const job = await check();
      if (!job?.id || !job.revision || !Number.isFinite(Date.parse(job.expiresAt)) || Date.parse(job.expiresAt) <= now() || !Number.isFinite(Date.parse(job.leaseExpiresAt)) || Date.parse(job.leaseExpiresAt) <= now() || deadline <= now()) fail('OWNER_BETA_OCR_LEASE_CHANGED', 409);
      await flushStorage();
      const digest = await ocrDigest(image), units = mime === 'application/pdf' ? pageCount : 1;
      const attempt = await ocrDigest(JSON.stringify([session.tenantId,guide ? 'guide' : 'knowledge',job.id,job.revision,attemptId,digest,mime,units,consent?.ocrConfigurationId]));
      // Deterministic ID makes lost preparation replies replay the same receipt.
      const receiptId = `${attempt.slice(0,8)}-${attempt.slice(8,12)}-${attempt.slice(12,16)}-${attempt.slice(16,20)}-${attempt.slice(20,32)}`;
      const durable = await primaryOCR(env.DB).prepare('SELECT updated_at,unetwork_subject,wallet_address,chain_id FROM sessions WHERE id=? AND account_id=?').bind(creds.sessionId,session.tenantId).first();
      if (!durable) fail('OWNER_BETA_OCR_SESSION_REQUIRED', 401);
      const r = await receipts.prepare({ id: receiptId, beta_account_id: session.tenantId, kind: guide ? 'guide' : 'knowledge',
        job_id: job.id, job_revision: job.revision, attempt_id: attempt, input_digest: digest, mime, units,
        session_id: creds.sessionId, session_updated_at: durable.updated_at, subject_id: durable.unetwork_subject, wallet_address: durable.wallet_address.toLowerCase(), chain_id: durable.chain_id, acceptance_revision: accepted.revision, testing_revision: testing.revision,
        configuration_id: consent.ocrConfigurationId, expires_at: Math.min(now()+25000, deadline, Date.parse(job.leaseExpiresAt), Date.parse(job.expiresAt)) });
      await check();
      const result = await ownerBetaRpcCall(env.OWNER_BETA_OCR, 'extract', creds,
        { receiptId: r.id, image, mime, pageCount: units, consent: consentOf(consent) });
      await check();
      await acceptance.requireGoogle(session);
      await assertOwnerBetaTesting(env.DB, session.tenantId, testing.revision, now);
      if (result?.betaOCRProof !== r.id || typeof result.text !== 'string' || result.text.length > 40000) fail('OWNER_BETA_OCR_RESULT_INVALID', 502);
      return result;
    },
  });
}
