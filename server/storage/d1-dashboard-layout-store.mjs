import { assertLayoutRevision, emptyLayoutRecord } from "../dashboard-layouts.mjs";
import { validateLayouts } from "../../src/lib/dashboard-schema.mjs";
import { ProviderError } from "../provider-http.mjs";

// No whole-account-table hydration: every read is fresh and tenant-scoped.
// Each immutable staged operation owns a result ticket, so overlapping request
// flushes cannot return another request's success or lose a concurrent write.
export function createD1DashboardLayoutStore({ db }) {
  const pending = [];
  let tail = Promise.resolve();
  async function load(accountId) {
    const row = await db.prepare("SELECT revision, config_json, mutation_id, updated_at FROM dashboard_layouts WHERE account_id = ?").bind(accountId).first();
    if (!row) return emptyLayoutRecord();
    return { revision: row.revision, config: validateLayouts(JSON.parse(row.config_json), { allowUnknown: true }), mutationId: row.mutation_id, updatedAt: row.updated_at };
  }
  async function commit({ accountId, command, ticket }) {
    try {
      const current = await load(accountId);
      if (assertLayoutRevision(current, command)) { ticket.result = current; return; }
      const next = { revision: command.expectedRevision + 1, config: command.config, mutationId: command.mutationId, updatedAt: new Date().toISOString() };
      const values = [accountId, next.revision, JSON.stringify(next.config), next.mutationId, next.updatedAt];
      // Both initial insert and subsequent updates are guarded in SQL, not by
      // the isolate's earlier read. An unknown commit outcome is safe to retry
      // with the same mutation ID; a later writer yields a conflict.
      const result = command.expectedRevision === 0
        ? await db.prepare("INSERT INTO dashboard_layouts (account_id, revision, config_json, mutation_id, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(account_id) DO NOTHING").bind(...values).run()
        : await db.prepare("UPDATE dashboard_layouts SET revision = ?, config_json = ?, mutation_id = ?, updated_at = ? WHERE account_id = ? AND revision = ?")
          .bind(next.revision, values[2], next.mutationId, next.updatedAt, accountId, command.expectedRevision).run();
      if (result.success === false || !Number.isInteger(result.meta?.changes)) throw new ProviderError("DASHBOARD_SAVE_FAILED", 503);
      if (result.meta.changes === 0) {
        const winner = await load(accountId);
        if (!assertLayoutRevision(winner, command)) throw new ProviderError("DASHBOARD_LAYOUT_CONFLICT", 409);
        ticket.result = winner;
      } else ticket.result = structuredClone(next);
    } catch (error) { ticket.error = error; }
  }
  return {
    async hydrate() {},
    load,
    stage(accountId, command) {
      const ticket = {};
      pending.push({ accountId, command: structuredClone(command), ticket });
      return ticket;
    },
    flush() {
      const batch = pending.splice(0);
      tail = tail.catch(() => {}).then(async () => { for (const operation of batch) await commit(operation); });
      return tail;
    },
  };
}
