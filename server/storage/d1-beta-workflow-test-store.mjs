import { deriveStorageKey, parseStorageKey, openString, sealString } from './cloudflare-crypto.mjs';
import { emptyBetaTestState, applyBetaTestCommand } from '../beta-workflow-tests.mjs';
import { ProviderError } from '../provider-http.mjs';

// This store has no provider, queue, cron or production workflow capability.
// The account/revision AAD prevents ciphertext replay across tenants or versions.
export function createD1BetaWorkflowTestStore({ db, storageKey, now = Date.now }) {
  const key = deriveStorageKey(parseStorageKey(storageKey), 'beta-workflow-tests');
  const aad = (id, revision) => `beta-workflow-tests:${id}:${revision}`;
  async function read(accountId) {
    const row = await db.prepare('SELECT revision, state_enc FROM beta_workflow_tests WHERE account_id = ?').bind(accountId).first();
    if (!row) return { state: emptyBetaTestState(), receipts: [] };
    const record = JSON.parse(await openString(await key, row.state_enc, aad(accountId, row.revision)));
    if (record.state?.version !== 1 || record.state.mode !== 'synthetic' || record.state.revision !== row.revision || !Array.isArray(record.receipts)) throw new ProviderError('BETA_TEST_STORAGE_INVALID', 503);
    return record;
  }
  async function load(accountId) { return (await read(accountId)).state; }
  async function mutate(accountId, command) {
    const current = await read(accountId);
    const fingerprint = JSON.stringify([command.module, command.command, command.expectedRevision]);
    const prior = current.receipts.find(r => r.id === command.mutationId);
    if (prior) {
      if (prior.fingerprint !== fingerprint) throw new ProviderError('BETA_TEST_MUTATION_REUSED', 409);
      return current.state;
    }
    if (current.state.revision !== command.expectedRevision) throw new ProviderError('BETA_TEST_STATE_CHANGED', 409);
    const state = applyBetaTestCommand(current.state, command, now());
    const receipts = [...current.receipts, { id: command.mutationId, fingerprint }].slice(-16);
    const plaintext = JSON.stringify({ state, receipts });
    if (new TextEncoder().encode(plaintext).byteLength > 60000) throw new ProviderError('BETA_TEST_LIMIT_REACHED', 409);
    const enc = await sealString(await key, plaintext, aad(accountId, state.revision));
    const result = command.expectedRevision === 0
      ? await db.prepare('INSERT INTO beta_workflow_tests (account_id, revision, state_enc, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(account_id) DO NOTHING').bind(accountId, state.revision, enc, new Date(now()).toISOString()).run()
      : await db.prepare('UPDATE beta_workflow_tests SET revision = ?, state_enc = ?, updated_at = ? WHERE account_id = ? AND revision = ?').bind(state.revision, enc, new Date(now()).toISOString(), accountId, command.expectedRevision).run();
    if (result.success === false || !Number.isInteger(result.meta?.changes)) throw new ProviderError('BETA_TEST_SAVE_FAILED', 503);
    if (result.meta.changes === 0) {
      const winner = await read(accountId);
      const replay = winner.receipts.find(r => r.id === command.mutationId);
      if (!replay || replay.fingerprint !== fingerprint) throw new ProviderError('BETA_TEST_STATE_CHANGED', 409);
      return winner.state;
    }
    return state;
  }
  return { load, mutate };
}
