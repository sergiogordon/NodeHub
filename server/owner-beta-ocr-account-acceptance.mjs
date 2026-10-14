import { ACCOUNT_DISCLOSURE } from "./owner-beta-ocr-disclosure.mjs";
import { ProviderError } from "./provider-http.mjs";
const fail = (code, status = 503) => new ProviderError(code, status);
const current = r => r?.terms_version === ACCOUNT_DISCLOSURE.termsVersion && r?.privacy_version === ACCOUNT_DISCLOSURE.privacyVersion && r?.google_version === ACCOUNT_DISCLOSURE.googleVersion;

/** Private OCR read-only acceptance adapter; proof/fence separately join its beta audit.
 * No hydration/backfill and no browser cache is an authorization source. */
export function createAccountAcceptance({ db, now = Date.now } = {}) {
  async function load(s) {
    if (!db?.prepare || !s?.tenantId || !s?.subjectId) throw fail("ACCOUNT_ACCEPTANCE_UNAVAILABLE");
    try { return await db.prepare("SELECT * FROM account_acceptance WHERE account_id=? AND subject_id=?").bind(s.tenantId, s.subjectId).first(); }
    catch { throw fail("ACCOUNT_ACCEPTANCE_UNAVAILABLE"); }
  }
  async function requireGoogle(s) {
    const r = await load(s);
    if (!current(r) || r.google_decision !== "accepted") throw fail("ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED", 403);
    return { revision: r.revision, actor: s.subjectId, acceptedAt: r.accepted_at,
      termsVersion: r.terms_version, privacyVersion: r.privacy_version, googleVersion: r.google_version };
  }
  return Object.freeze({ requireGoogle });
}
