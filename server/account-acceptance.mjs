import { ACCOUNT_DISCLOSURE } from "../src/lib/account-disclosure.mjs";
import { ProviderError } from "./provider-http.mjs";
export const ACCOUNT_ACCEPTANCE_ROUTE = "/api/account/acceptance";
const fail = (code, status = 503) => new ProviderError(code, status);
const scope = s => JSON.stringify([s.tenantId, s.subjectId]);
const current = r => r?.terms_version === ACCOUNT_DISCLOSURE.termsVersion && r?.privacy_version === ACCOUNT_DISCLOSURE.privacyVersion && r?.google_version === ACCOUNT_DISCLOSURE.googleVersion;

/** Fresh scoped reads, with consent and its audit event committed together.
 * No hydration/backfill and no browser cache is an authorization source. */
export function createAccountAcceptance({ db, now = Date.now } = {}) {
  async function load(s) {
    if (!db?.prepare || !s?.tenantId || !s?.subjectId) throw fail("ACCOUNT_ACCEPTANCE_UNAVAILABLE");
    try { return await db.prepare("SELECT * FROM account_acceptance WHERE account_id=? AND subject_id=?").bind(s.tenantId, s.subjectId).first(); }
    catch { throw fail("ACCOUNT_ACCEPTANCE_UNAVAILABLE"); }
  }
  function present(s, r) {
    return { scope: scope(s), revision: r?.revision ?? null, ...ACCOUNT_DISCLOSURE,
      current: current(r), googleAccepted: current(r) && r.google_decision === "accepted",
      decision: r?.google_decision ?? null, acceptedAt: r?.accepted_at ?? null };
  }
  async function requireGoogle(s) {
    const r = await load(s);
    if (!current(r) || r.google_decision !== "accepted") throw fail("ACCOUNT_GOOGLE_ACCEPTANCE_REQUIRED", 403);
    return { revision: r.revision, actor: s.subjectId, acceptedAt: r.accepted_at,
      termsVersion: r.terms_version, privacyVersion: r.privacy_version, googleVersion: r.google_version };
  }
  async function command(s, body, { assertSession = () => {} } = {}) {
    const keys = ["scope", "revision", "mutationId", "action", "termsVersion", "privacyVersion", "googleVersion"];
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length || keys.some(k => !Object.hasOwn(body, k)) ||
      body.scope !== scope(s) || !["accept_terms", "accept_google", "decline_google", "revoke_google"].includes(body.action) ||
      !/^[a-f0-9-]{36}$/.test(body.mutationId ?? "") || (body.revision !== null && !/^[a-f0-9-]{36}$/.test(body.revision ?? ""))) throw fail("ACCOUNT_ACCEPTANCE_INVALID", 400);
    if (body.termsVersion !== ACCOUNT_DISCLOSURE.termsVersion || body.privacyVersion !== ACCOUNT_DISCLOSURE.privacyVersion || body.googleVersion !== ACCOUNT_DISCLOSURE.googleVersion) throw fail("ACCOUNT_ACCEPTANCE_OUTDATED", 409);
    await assertSession();
    const old = await load(s);
    // Normal terms acceptance includes the disclosed optional extraction processing.
    // An earlier explicit opt-out remains sticky until a separate owner restoration.
    const decision = body.action === "accept_terms"
      ? ["declined", "revoked"].includes(old?.google_decision) ? old.google_decision : "accepted"
      : { accept_google: "accepted", decline_google: "declined", revoke_google: "revoked" }[body.action];
    if (old?.mutation_id === body.mutationId && old.previous_revision === body.revision && old.google_decision === decision && old.action === body.action && current(old)) return present(s, old);
    if ((old?.revision ?? null) !== body.revision) throw fail("ACCOUNT_ACCEPTANCE_CHANGED", 409);
    if (body.action === "revoke_google" && !old) throw fail("ACCOUNT_ACCEPTANCE_INVALID", 400);
    const revision = crypto.randomUUID(), at = new Date(now()).toISOString();
    const terms = body.action === "revoke_google" ? old.terms_version : body.termsVersion;
    const privacy = body.action === "revoke_google" ? old.privacy_version : body.privacyVersion;
    const acceptedAt = body.action === "revoke_google" ? old.accepted_at : at;
    const proof = await assertSession();
    if (!/^[A-Za-z0-9_-]{43}$/.test(proof?.id ?? "")) throw fail("SIGN_IN_REQUIRED", 401);
    const fence = "EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id WHERE s.id=? AND s.account_id=? AND s.unetwork_subject=? AND s.expires_at>? AND s.access_expires_at>? AND a.status='active' AND a.unetwork_subject=? AND a.wallet_address=lower(s.wallet_address))";
    const fenceValues = [proof.id, s.tenantId, s.subjectId, now(), now(), s.subjectId];
    try {
      const write = old
        ? db.prepare("UPDATE account_acceptance SET revision=?, previous_revision=?, mutation_id=?, terms_version=?, privacy_version=?, google_version=?, google_decision=?, accepted_at=?, updated_at=?, action=? WHERE account_id=? AND subject_id=? AND revision=? AND " + fence).bind(revision, body.revision, body.mutationId, terms, privacy, body.googleVersion, decision, acceptedAt, at, body.action, s.tenantId, s.subjectId, body.revision, ...fenceValues)
        : db.prepare("INSERT INTO account_acceptance(account_id,subject_id,revision,previous_revision,mutation_id,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action) SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE " + fence + " ON CONFLICT DO NOTHING").bind(s.tenantId, s.subjectId, revision, null, body.mutationId, terms, privacy, body.googleVersion, decision, acceptedAt, at, body.action, ...fenceValues);
      await db.batch([write, db.prepare("INSERT INTO account_acceptance_events(id,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,recorded_at,action) SELECT ?,account_id,subject_id,revision,terms_version,privacy_version,google_version,google_decision,accepted_at,updated_at,action FROM account_acceptance WHERE account_id=? AND subject_id=? AND revision=?").bind(crypto.randomUUID(), s.tenantId, s.subjectId, revision)]);
    } catch { throw fail("ACCOUNT_ACCEPTANCE_UNAVAILABLE"); }
    await assertSession();
    const saved = await load(s);
    if (saved?.revision !== revision) throw fail("ACCOUNT_ACCEPTANCE_CHANGED", 409);
    return present(s, saved);
  }
  return { status: async s => present(s, await load(s)), command, requireGoogle };
}
