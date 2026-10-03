// Fresh reads plus compare-and-swap: no per-isolate entitlement cache or lock.
export function createD1PlanStore({ db } = {}) {
  if (!db?.prepare) throw new Error("PLAN_STORE_INVALID");
  const decode = row => row ? { revision: row.revision, state: JSON.parse(row.state_json) } : null;
  return Object.freeze({
    async read(accountId) { return decode(await db.prepare("SELECT revision, state_json FROM nodehub_plan_accounts WHERE account_id = ?").bind(accountId).first()); },
    async admit(state) {
      await db.prepare("INSERT INTO nodehub_plan_accounts (account_id, owner_subject, owner_wallet, trial_started_at, trial_ends_at, state_json) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING")
        .bind(state.accountId, state.owner.subjectId, state.owner.walletAddress, state.trialStartedAt, state.trialEndsAt, JSON.stringify(state)).run();
      const record = await this.read(state.accountId);
      if (!record) throw Object.assign(new Error("TRIAL_IDENTITY_CONFLICT"), { code: "TRIAL_IDENTITY_CONFLICT", status: 409 });
      return record;
    },
    async compareAndSwap(accountId, revision, state) {
      try {
        const result = await db.prepare("UPDATE nodehub_plan_accounts SET state_json = ?, revision = revision + 1 WHERE account_id = ? AND revision = ?")
          .bind(JSON.stringify(state), accountId, revision).run();
        return result.meta.changes === 1;
      } catch (error) {
        if (/UNIQUE constraint failed/.test(error.message)) throw Object.assign(new Error("PLAN_BILLING_IDENTITY_CONFLICT"), { code: "PLAN_BILLING_IDENTITY_CONFLICT", status: 409 });
        throw error;
      }
    },
  });
}
