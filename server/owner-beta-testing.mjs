import { ProviderError } from './provider-http.mjs';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fail = (code, status = 409) => { throw new ProviderError(code, status); };
export const OWNER_BETA_TEST_WINDOW_MS = 60 * 60_000;
const primary = db => typeof db.withSession === 'function' ? db.withSession('first-primary') : db;
const clock = now => { const value = now(); if (!Number.isSafeInteger(value) || value < 0 || value > 4_102_358_400_000) fail('OWNER_BETA_CLOCK_INVALID', 503); return value; };

// A missing row is paused. Missing schema, malformed state and read failures
// deny work rather than granting access. No timer, cron or production flag write.
export async function readOwnerBetaTesting(db, betaAccountId, now = Date.now) {
  let row;
  try { row = await primary(db).prepare('SELECT * FROM owner_beta_testing WHERE beta_account_id=?').bind(betaAccountId).first(); }
  catch { fail('OWNER_BETA_TESTING_UNAVAILABLE', 503); }
  const instant = clock(now);
  if (!row) return { paused: true, revision: null, expiresAt: null };
  if (!UUID.test(row.revision) || ![0,1].includes(row.enabled) || !Number.isSafeInteger(row.expires_at)
    || row.expires_at < 0 || !Number.isSafeInteger(row.updated_at) || row.updated_at > instant
    || row.expires_at > row.updated_at + OWNER_BETA_TEST_WINDOW_MS) fail('OWNER_BETA_TESTING_UNAVAILABLE', 503);
  return { paused: row.enabled !== 1 || row.expires_at <= instant, revision: row.revision,
    expiresAt: row.enabled === 1 ? new Date(row.expires_at).toISOString() : null };
}
export async function assertOwnerBetaTesting(db, betaAccountId, revision = null, now = Date.now) {
  const state = await readOwnerBetaTesting(db, betaAccountId, now);
  if (state.paused) fail('OWNER_BETA_PAUSED', 423);
  if (revision !== null && state.revision !== revision) fail('OWNER_BETA_TESTING_CHANGED', 409);
  return state;
}

// Caller must prove the fixed canonical owner and a current origin-bound beta
// session. The write fences that exact durable proof/session in the same SQL.
export async function changeOwnerBetaTesting(db, proof, command, now = Date.now) {
  if (!command || typeof command !== 'object' || Array.isArray(command)
    || Object.keys(command).sort().join(',') !== 'expectedRevision,mutationId,paused'
    || typeof command.paused !== 'boolean' || !UUID.test(command.mutationId ?? '')
    || command.expectedRevision !== null && !UUID.test(command.expectedRevision ?? '')) fail('OWNER_BETA_TESTING_INVALID', 400);
  const currentDb = primary(db), instant = clock(now);
  const old = await currentDb.prepare('SELECT * FROM owner_beta_testing WHERE beta_account_id=?').bind(proof.betaAccountId).first();
  if (old?.mutation_id === command.mutationId && old.previous_revision === command.expectedRevision) {
    if (old.enabled !== Number(!command.paused)) fail('OWNER_BETA_MUTATION_CONFLICT');
    return readOwnerBetaTesting(db, proof.betaAccountId, now);
  }
  if ((old?.revision ?? null) !== command.expectedRevision) fail('OWNER_BETA_TESTING_CHANGED');
  const revision = crypto.randomUUID(), expires = command.paused ? 0 : instant + OWNER_BETA_TEST_WINDOW_MS;
  const fence = `EXISTS(SELECT 1 FROM sessions s JOIN accounts a ON a.id=s.account_id
    JOIN account_acceptance c ON c.account_id=s.account_id AND c.subject_id=s.unetwork_subject
    WHERE s.id=? AND s.account_id=? AND s.origin='https://beta.unetworknodes.io'
    AND s.unetwork_subject=? AND lower(s.wallet_address)=? AND s.expires_at>? AND s.access_expires_at>?
    AND s.updated_at=? AND c.revision=? AND a.status='active' AND a.unetwork_subject=s.unetwork_subject AND a.wallet_address=lower(s.wallet_address)
    AND EXISTS(SELECT 1 FROM organization_members m WHERE m.account_id=a.id AND m.subject_id=s.unetwork_subject AND m.wallet_address=lower(s.wallet_address) AND m.role='owner'))`;
  const values = [proof.sessionId, proof.betaAccountId, proof.subjectId, proof.walletAddress, instant, instant+30_000, proof.sessionUpdatedAt, proof.acceptanceRevision];
  const statement = old
    ? currentDb.prepare(`UPDATE owner_beta_testing SET enabled=?,revision=?,previous_revision=?,mutation_id=?,expires_at=?,updated_at=? WHERE beta_account_id=? AND revision=? AND ${fence}`).bind(Number(!command.paused), revision, old.revision, command.mutationId, expires, instant, proof.betaAccountId, old.revision, ...values)
    : currentDb.prepare(`INSERT INTO owner_beta_testing(beta_account_id,enabled,revision,previous_revision,mutation_id,expires_at,updated_at) SELECT ?,?,?,NULL,?,?,? WHERE ${fence} ON CONFLICT(beta_account_id) DO NOTHING`).bind(proof.betaAccountId, Number(!command.paused), revision, command.mutationId, expires, instant, ...values);
  await statement.run();
  const landed = await currentDb.prepare('SELECT revision,previous_revision,mutation_id,enabled FROM owner_beta_testing WHERE beta_account_id=?').bind(proof.betaAccountId).first();
  if (landed?.revision !== revision && !(landed?.mutation_id === command.mutationId && landed?.previous_revision === command.expectedRevision && landed?.enabled === Number(!command.paused))) fail('OWNER_BETA_TESTING_CHANGED');
  return readOwnerBetaTesting(db, proof.betaAccountId, now);
}
