import { ACCOUNT_DISCLOSURE } from '../src/lib/account-disclosure.mjs';
import { ProviderError } from './provider-http.mjs';

const BETA_ORIGIN = 'https://beta.unetworknodes.io';
const SESSION_ID = /^[A-Za-z0-9_-]{43}$/;
const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const SUBJECT_ID = /^[^\u0000-\u001F\u007F]{1,320}$/;
const WALLET = /^0x[0-9a-f]{40}$/;
const REVISION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const CLOCK_MARGIN_MS = 30_000;
const USER_TIMEOUT_MS = 10_000;
const USER_MAX_BYTES = 65_536;
const fail = (code, status = 401) => new ProviderError(code, status);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;

// No encrypted provider token or storage key is read. Consent and its exact
// audit action are joined into the same fresh durable snapshot as the session.
const SELECT = `SELECT s.id AS session_id, s.account_id AS beta_account_id,
 s.unetwork_subject AS session_subject, s.wallet_address AS session_wallet,
 s.chain_id, s.origin, s.access_expires_at, s.expires_at, s.updated_at AS session_updated_at,
 a.unetwork_subject AS owner_subject, a.wallet_address AS owner_wallet, a.status AS account_status,
 c.revision, c.terms_version, c.privacy_version, c.google_version, c.google_decision,
 c.accepted_at, c.updated_at AS acceptance_updated_at, c.action,
 e.id AS audit_id, e.account_id AS audit_account_id, e.subject_id AS audit_subject,
 e.revision AS audit_revision, e.terms_version AS audit_terms, e.privacy_version AS audit_privacy,
 e.google_version AS audit_google, e.google_decision AS audit_decision,
 e.accepted_at AS audit_accepted_at, e.recorded_at AS audit_recorded_at, e.action AS audit_action,
 t.id AS terms_audit_id, t.revision AS terms_audit_revision, t.account_id AS terms_audit_account_id,
 t.subject_id AS terms_audit_subject, t.terms_version AS terms_audit_terms,
 t.privacy_version AS terms_audit_privacy, t.google_version AS terms_audit_google,
 t.google_decision AS terms_audit_decision, t.accepted_at AS terms_audit_accepted_at,
 t.recorded_at AS terms_audit_recorded_at, t.action AS terms_audit_action
 FROM sessions s JOIN accounts a ON a.id=s.account_id
 LEFT JOIN account_acceptance c ON c.account_id=s.account_id AND c.subject_id=s.unetwork_subject
 LEFT JOIN account_acceptance_events e ON e.account_id=c.account_id AND e.subject_id=c.subject_id AND e.revision=c.revision
 LEFT JOIN account_acceptance_events t ON t.id=(
  SELECT affirmed.id FROM account_acceptance_events affirmed
  WHERE affirmed.account_id=c.account_id AND affirmed.subject_id=c.subject_id
   AND affirmed.terms_version=c.terms_version AND affirmed.privacy_version=c.privacy_version
   AND affirmed.google_version=c.google_version AND affirmed.action IN ('accept_terms','accept_google')
   AND affirmed.recorded_at<=c.updated_at
  ORDER BY affirmed.recorded_at DESC, affirmed.id DESC LIMIT 1)
 WHERE s.id=? LIMIT 1`;

// Identity-only schedule metadata access never reads receipt/audit state. Its
// private receipt purpose cannot be upgraded to native execution authority.
const IDENTITY_SELECT = `SELECT s.id AS session_id, s.account_id AS beta_account_id,
 s.unetwork_subject AS session_subject, s.wallet_address AS session_wallet,
 s.chain_id, s.origin, s.access_expires_at, s.expires_at, s.updated_at AS session_updated_at,
 a.unetwork_subject AS owner_subject, a.wallet_address AS owner_wallet, a.status AS account_status
 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.id=? LIMIT 1`;

function canonical(owner) {
  if (!object(owner) || typeof owner.tenantId !== 'string' || !ACCOUNT_ID.test(owner.tenantId)
    || typeof owner.subjectId !== 'string' || !SUBJECT_ID.test(owner.subjectId)
    || typeof owner.walletAddress !== 'string' || !WALLET.test(owner.walletAddress)
    || (owner.chainId !== undefined && (!Number.isSafeInteger(owner.chainId) || owner.chainId < 1))) throw fail('OWNER_BETA_OWNER_INVALID');
  return { tenantId: owner.tenantId, subjectId: owner.subjectId, walletAddress: owner.walletAddress,
    ...(owner.chainId === undefined ? {} : { chainId: owner.chainId }) };
}

function validate(row, owner, nowMs, requireConsent = true) {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs > Number.MAX_SAFE_INTEGER - CLOCK_MARGIN_MS) throw fail('OWNER_BETA_CLOCK_INVALID', 503);
  if (!row || !SESSION_ID.test(row.session_id ?? '') || !ACCOUNT_ID.test(row.beta_account_id ?? '')
    || row.origin !== BETA_ORIGIN || row.account_status !== 'active'
    || row.session_subject !== owner.subjectId || row.owner_subject !== owner.subjectId
    || row.owner_wallet !== owner.walletAddress || typeof row.session_wallet !== 'string'
    || row.session_wallet.toLowerCase() !== owner.walletAddress
    || !Number.isSafeInteger(row.chain_id) || row.chain_id < 1
    || (owner.chainId !== undefined && row.chain_id !== owner.chainId)
    || !Number.isSafeInteger(row.access_expires_at) || row.access_expires_at <= nowMs + CLOCK_MARGIN_MS
    || !Number.isSafeInteger(row.expires_at) || row.expires_at <= nowMs + CLOCK_MARGIN_MS
    || !date(row.session_updated_at) || Date.parse(row.session_updated_at) > nowMs) throw fail('OWNER_BETA_SESSION_REQUIRED');
  if (!requireConsent) return row;
  if (!REVISION.test(row.revision ?? '')
    || row.terms_version !== ACCOUNT_DISCLOSURE.termsVersion
    || row.privacy_version !== ACCOUNT_DISCLOSURE.privacyVersion
    || row.google_version !== ACCOUNT_DISCLOSURE.googleVersion
    || !['accepted', 'declined', 'revoked'].includes(row.google_decision)
    || !['accept_terms', 'accept_google', 'decline_google', 'revoke_google'].includes(row.action)
    || (row.action === 'accept_google' && row.google_decision !== 'accepted')
    || (row.action === 'decline_google' && row.google_decision !== 'declined')
    || (row.action === 'revoke_google' && row.google_decision !== 'revoked')
    || !date(row.accepted_at) || !date(row.acceptance_updated_at)
    || Date.parse(row.accepted_at) > Date.parse(row.acceptance_updated_at) || Date.parse(row.acceptance_updated_at) > nowMs
    || !REVISION.test(row.audit_id ?? '') || row.audit_account_id !== row.beta_account_id
    || row.audit_subject !== owner.subjectId || row.audit_revision !== row.revision
    || row.audit_terms !== row.terms_version || row.audit_privacy !== row.privacy_version
    || row.audit_google !== row.google_version || row.audit_decision !== row.google_decision
    || row.audit_accepted_at !== row.accepted_at || row.audit_recorded_at !== row.acceptance_updated_at
    || row.audit_action !== row.action
    || !REVISION.test(row.terms_audit_id ?? '') || !REVISION.test(row.terms_audit_revision ?? '')
    || row.terms_audit_account_id !== row.beta_account_id || row.terms_audit_subject !== owner.subjectId
    || row.terms_audit_terms !== row.terms_version || row.terms_audit_privacy !== row.privacy_version
    || row.terms_audit_google !== row.google_version
    || !['accept_terms', 'accept_google'].includes(row.terms_audit_action)
    || !['accepted', 'declined', 'revoked'].includes(row.terms_audit_decision)
    || (row.terms_audit_action === 'accept_google' && row.terms_audit_decision !== 'accepted')
    || !date(row.terms_audit_accepted_at) || row.terms_audit_accepted_at !== row.terms_audit_recorded_at
    || Date.parse(row.terms_audit_recorded_at) > Date.parse(row.acceptance_updated_at)) throw fail('OWNER_BETA_ACCEPTANCE_REQUIRED', 403);
  return row;
}

function pin(row) {
  // Provider refresh/replacement, account changes and audit changes all require
  // a newly authorized proof; a prior receipt cannot silently change scope.
  return JSON.stringify(row);
}

/** Internal broker boundary. Credentials come only from a transient RPC or an
 * existing beta session reader. The canonical owner is resolved independently
 * by the rewards adapter. No caller-supplied identity/consent is accepted here.
 * requestUser uses the reviewed bounded provider transport signature; this
 * module also applies a 10s deadline and a 64KiB JSON identity schema bound.
 * Native replies require affirmative current Terms, not Google OCR permission:
 * a later audited Google opt-out keeps native access but invalidates old proof. */
export function createOwnerBetaSessionProof({ db, requestUser, now = Date.now } = {}) {
  if (!db?.prepare || typeof requestUser !== 'function' || typeof now !== 'function') throw fail('OWNER_BETA_PROOF_UNAVAILABLE', 503);
  const issued = new WeakMap();
  async function read(sessionId, owner, purpose = 'native') {
    let row;
    try {
      // Every read starts at primary, rather than carrying a replica bookmark
      // between RPC/dispatch/completion. Native SQLite has no Sessions API.
      // https://developers.cloudflare.com/d1/worker-api/d1-database/#withsession
      const currentDb = typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
      row = await currentDb.prepare(purpose === 'identity' ? IDENTITY_SELECT : SELECT).bind(sessionId).first();
    }
    catch { throw fail('OWNER_BETA_PROOF_UNAVAILABLE', 503); }
    const validated = validate(row, owner, now(), purpose !== 'identity');
    if (purpose === 'ocr' && validated.google_decision !== 'accepted') throw fail('ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED', 403);
    return validated;
  }
  async function provider(token, owner) {
    const controller = new AbortController();
    let timer;
    try {
      const user = await Promise.race([
        Promise.resolve().then(() => requestUser('/auth/v1/user', { method: 'GET', accessToken: token, signal: controller.signal })),
        new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(fail('OWNER_BETA_PROVIDER_UNAVAILABLE', 503)); }, USER_TIMEOUT_MS); }),
      ]);
      if (!object(user) || new TextEncoder().encode(JSON.stringify(user)).byteLength > USER_MAX_BYTES
        || user.id !== owner.subjectId || !Array.isArray(user.identities) || user.identities.length < 1 || user.identities.length > 16
        || user.identities.some(identity => !object(identity))) throw fail('OWNER_BETA_IDENTITY_UNVERIFIED');
      const sub = `web3:ethereum:${owner.walletAddress}`;
      if (!user.identities.some(identity => identity.provider === 'web3' && identity.user_id === user.id
        && identity.id === sub && identity.identity_data?.sub === sub)) throw fail('OWNER_BETA_IDENTITY_UNVERIFIED');
    } catch (cause) {
      if (cause instanceof ProviderError && ['OWNER_BETA_PROVIDER_UNAVAILABLE', 'OWNER_BETA_IDENTITY_UNVERIFIED'].includes(cause.code)) throw fail(cause.code, cause.code === 'OWNER_BETA_PROVIDER_UNAVAILABLE' ? 503 : 401);
      // Never forward provider/SQL messages, tokens or caller-shaped errors.
      throw fail('OWNER_BETA_IDENTITY_UNVERIFIED');
    } finally { clearTimeout(timer); }
  }
  async function authorizeForPurpose(credentials, canonicalOwner, purpose) {
    if (!object(credentials) || Object.keys(credentials).sort().join(',') !== 'accessToken,sessionId'
      || typeof credentials.sessionId !== 'string' || !SESSION_ID.test(credentials.sessionId) || typeof credentials.accessToken !== 'string'
      || !/^[\x21-\x7E]{16,8192}$/.test(credentials.accessToken)) throw fail('OWNER_BETA_CREDENTIALS_INVALID');
    const owner = canonical(canonicalOwner);
    const initial = await read(credentials.sessionId, owner, purpose);
    await provider(credentials.accessToken, owner);
    const current = await read(credentials.sessionId, owner, purpose);
    if (pin(current) !== pin(initial)) throw fail('OWNER_BETA_PROOF_CHANGED', 409);
    const proof = Object.freeze({ ...owner, chainId: current.chain_id,
      betaAccountId: current.beta_account_id, sessionId: current.session_id, sessionUpdatedAt: current.session_updated_at,
      ...(purpose !== 'identity' ? { acceptanceRevision: current.revision } : {}) });
    issued.set(proof, { owner, pin: pin(current), token: credentials.accessToken, purpose });
    return proof;
  }
  async function assertForPurpose(proof, canonicalOwner, options, purpose) {
    const receipt = object(proof) ? issued.get(proof) : null;
    if (!receipt) throw fail('OWNER_BETA_PROOF_REQUIRED');
    if (receipt.purpose !== purpose) throw fail('OWNER_BETA_PROOF_PURPOSE_INVALID', 403);
    if (!object(options) || Object.keys(options).some(key => key !== 'verifyProvider')
      || (options.verifyProvider !== undefined && typeof options.verifyProvider !== 'boolean')) throw fail('OWNER_BETA_PROOF_OPTIONS_INVALID', 400);
    const owner = canonical(canonicalOwner);
    if (JSON.stringify(owner) !== JSON.stringify(receipt.owner)) throw fail('OWNER_BETA_OWNER_CHANGED', 409);
    const initial = await read(proof.sessionId, owner, purpose);
    if (pin(initial) !== receipt.pin) throw fail('OWNER_BETA_PROOF_CHANGED', 409);
    if (options.verifyProvider !== false) {
      await provider(receipt.token, owner);
      const current = await read(proof.sessionId, owner, purpose);
      if (pin(current) !== receipt.pin) throw fail('OWNER_BETA_PROOF_CHANGED', 409);
    }
    return proof;
  }
  return Object.freeze({
    authorize: (credentials, owner) => authorizeForPurpose(credentials, owner, 'native'),
    assertCurrent: (proof, owner, options = {}) => assertForPurpose(proof, owner, options, 'native'),
    authorizeOCR: (credentials, owner) => authorizeForPurpose(credentials, owner, 'ocr'),
    assertCurrentOCR: (proof, owner, options = {}) => assertForPurpose(proof, owner, options, 'ocr'),
    authorizeIdentity: (credentials, owner) => authorizeForPurpose(credentials, owner, 'identity'),
    assertCurrentIdentity: (proof, owner, options = {}) => assertForPurpose(proof, owner, options, 'identity'),
  });
}
