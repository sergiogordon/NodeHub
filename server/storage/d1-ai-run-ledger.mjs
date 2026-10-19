import { PLAN_ALIASES, PLAN_DEFINITIONS, canonicalPlanId } from "../entitlements.mjs";

export const AI_RUN_RESERVATION_MICRO_USD = 100_000;
// Hard deployment-wide ceiling for platform-funded usage in a UTC month.
// BYOK reservations share each tenant's run quota but do not consume this cap.
export const AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD = 25_000_000;
const PURPOSES = new Set([
  "support_run",
  "support_brain_draft",
  "ulo_scheduled_draft",
  "openai_visual_extraction",
  "community_generation",
]);
const PROVIDERS = new Set(["openai-responses"]);
const FUNDING_MODES = new Set(["platform", "byok"]);

const FREE_MONTHLY_RUNS = PLAN_DEFINITIONS.free.limits.monthlyAiRuns;
const ACCOUNT_MONTHLY_RUN_LIMIT_SQL = Object.entries(PLAN_DEFINITIONS)
  .filter(([, plan]) => Number.isSafeInteger(plan.limits.monthlyAiRuns) && plan.limits.monthlyAiRuns > 0)
  .map(([planId, plan]) => {
    const storedIds = [planId, ...Object.keys(PLAN_ALIASES).filter(alias => canonicalPlanId(alias) === planId)];
    const match = `a.plan_id IN (${storedIds.map(id => `'${id}'`).join(",")})`;
    const limit = plan.requiresActiveSubscription
      ? `CASE WHEN s.account_id IS NOT NULL AND s.status NOT IN ('not_configured','active','trialing') THEN ${FREE_MONTHLY_RUNS} ELSE ${plan.limits.monthlyAiRuns} END`
      : String(plan.limits.monthlyAiRuns);
    return `WHEN ${match} THEN ${limit}`;
  })
  .join(" ");

// The allowance is computed from the account and its current subscription in
// the same D1 statement that inserts a reservation. The request's maxRuns is
// only a stricter cap (for the legacy pilot); a warm isolate cannot raise a
// downgraded tenant's limit by passing a stale plan value.
const ACCOUNT_MONTHLY_RUN_LIMIT = `CASE ${ACCOUNT_MONTHLY_RUN_LIMIT_SQL} WHEN a.plan_id = 'pilot' THEN 50 ELSE 0 END`;

function failure(code, status = 503) {
  return Object.assign(new Error(code), { code, status });
}

function monthFor(now) {
  const time = typeof now === "function" ? now() : now;
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) throw failure("AI_RUN_TIME_INVALID");
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function stampFor(now) {
  const time = typeof now === "function" ? now() : now;
  const date = new Date(time);
  if (!Number.isFinite(date.getTime())) throw failure("AI_RUN_TIME_INVALID");
  return date.toISOString();
}

async function keyHash(purpose, key) {
  if (!globalThis.crypto?.subtle || typeof globalThis.crypto.randomUUID !== "function") throw failure("AI_RUN_CRYPTO_UNAVAILABLE");
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${purpose}\u0000${key}`)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function validate(input) {
  if (!input || typeof input.tenantId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(input.tenantId)
    || typeof input.idempotencyKey !== "string" || input.idempotencyKey.length < 1 || input.idempotencyKey.length > 320
    || !PURPOSES.has(input.purpose) || !PROVIDERS.has(input.provider) || !FUNDING_MODES.has(input.fundingMode)
    || !Number.isSafeInteger(input.maxRuns) || input.maxRuns < 1 || input.maxRuns > 10_000) {
    throw failure("AI_RUN_RESERVATION_INVALID", 400);
  }
}

/** Durable per-tenant AI run ledger. A successful INSERT is the quota
 * linearization point; only a reservation that has not crossed the dispatch
 * boundary may be released. The full $0.10 platform bound is held for every
 * dispatched platform-funded run. BYOK uses the same monthly run quota but
 * records zero platform cost. */
export function createD1AiRunLedger({ db, now = Date.now } = {}) {
  if (!db?.prepare) throw failure("AI_RUN_LEDGER_UNAVAILABLE");

  return Object.freeze({
    async reserve(input) {
      validate(input);
      const period = monthFor(now);
      const stamp = stampFor(now);
      const id = globalThis.crypto.randomUUID();
      const hash = await keyHash(input.purpose, input.idempotencyKey);
      const cost = input.fundingMode === "platform" ? AI_RUN_RESERVATION_MICRO_USD : 0;
      const inserted = await db.prepare(`
        WITH current_limit AS (
          SELECT a.id AS tenant_id, MIN(${ACCOUNT_MONTHLY_RUN_LIMIT}, ?) AS max_runs
          FROM accounts AS a
          LEFT JOIN subscriptions AS s ON s.account_id=a.id
          WHERE a.id=? AND a.status='active'
        )
        INSERT INTO ai_run_reservations (
          tenant_id, reservation_id, utc_month, idempotency_key_hash, purpose,
          provider, funding_mode, reserved_micro_usd, phase, created_at, updated_at
        )
        SELECT ?,?,?,?,?,?,?,?,'reserved',?,? FROM current_limit
        WHERE (SELECT COUNT(*) FROM ai_run_reservations WHERE tenant_id=current_limit.tenant_id AND utc_month=?) < current_limit.max_runs
        AND (SELECT COALESCE(SUM(reserved_micro_usd),0) FROM ai_run_reservations WHERE tenant_id=current_limit.tenant_id AND utc_month=?) + ? <= current_limit.max_runs * ${AI_RUN_RESERVATION_MICRO_USD}
        AND (? = 0 OR (SELECT COALESCE(SUM(reserved_micro_usd),0) FROM ai_run_reservations WHERE utc_month=? AND funding_mode='platform') + ? <= ${AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD})
        ON CONFLICT(tenant_id, utc_month, idempotency_key_hash) DO NOTHING
      `).bind(
        input.maxRuns, input.tenantId,
        input.tenantId, id, period, hash, input.purpose, input.provider,
        input.fundingMode, cost, stamp, stamp,
        period, period, cost, cost, period, cost,
      ).run();

      if (inserted.meta?.changes === 1) return Object.freeze({
        reservationId: id,
        tenantId: input.tenantId,
        utcMonth: period,
        purpose: input.purpose,
        provider: input.provider,
        fundingMode: input.fundingMode,
        reservedMicroUsd: cost,
        phase: "reserved",
      });

      const prior = await db.prepare(`
        SELECT reservation_id AS reservationId, purpose, provider, funding_mode AS fundingMode,
          reserved_micro_usd AS reservedMicroUsd, phase
        FROM ai_run_reservations
        WHERE tenant_id=? AND utc_month=? AND idempotency_key_hash=?
      `).bind(input.tenantId, period, hash).first();
      if (prior) {
        if (prior.purpose !== input.purpose || prior.provider !== input.provider || prior.fundingMode !== input.fundingMode
          || prior.reservedMicroUsd !== cost) throw failure("AI_RUN_IDEMPOTENCY_CONFLICT", 409);
        // A prior reservation may have been interrupted before its dispatch
        // marker landed. Never replay provider egress for an existing receipt.
        throw failure("AI_RUN_ALREADY_RESERVED", 409);
      }
      const tenantLimit = await db.prepare(`
        SELECT MIN(${ACCOUNT_MONTHLY_RUN_LIMIT}, ?) AS maxRuns
        FROM accounts AS a LEFT JOIN subscriptions AS s ON s.account_id=a.id
        WHERE a.id=? AND a.status='active'
      `).bind(input.maxRuns, input.tenantId).first();
      const tenantUsage = await db.prepare(`SELECT COUNT(*) AS runs,
        COALESCE(SUM(reserved_micro_usd),0) AS reservedMicroUsd
        FROM ai_run_reservations WHERE tenant_id=? AND utc_month=?`).bind(input.tenantId, period).first();
      if (!tenantLimit || !tenantUsage || tenantUsage.runs >= tenantLimit.maxRuns
        || tenantUsage.reservedMicroUsd + cost > tenantLimit.maxRuns * AI_RUN_RESERVATION_MICRO_USD) {
        const account = await db.prepare("SELECT status FROM accounts WHERE id=?").bind(input.tenantId).first();
        if (account?.status === "suspended") throw failure("AI_RUN_ACCOUNT_SUSPENDED", 403);
        throw failure("AI_RUN_MONTHLY_LIMIT_REACHED", 429);
      }
      if (cost > 0) {
        const platformUsage = await db.prepare(`SELECT COALESCE(SUM(reserved_micro_usd),0) AS reservedMicroUsd
          FROM ai_run_reservations WHERE utc_month=? AND funding_mode='platform'`).bind(period).first();
        if (!platformUsage || platformUsage.reservedMicroUsd + cost > AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD) {
          throw failure("AI_RUN_PLATFORM_BUDGET_REACHED", 503);
        }
      }
      throw failure("AI_RUN_MONTHLY_LIMIT_REACHED", 429);
    },

    async dispatch({ tenantId, reservationId }) {
      if (typeof tenantId !== "string" || typeof reservationId !== "string") throw failure("AI_RUN_RESERVATION_INVALID", 400);
      const stamp = stampFor(now);
      const result = await db.prepare(`UPDATE ai_run_reservations
        SET phase='dispatched', dispatched_at=?, updated_at=?
        WHERE tenant_id=? AND reservation_id=? AND phase='reserved'`).bind(stamp, stamp, tenantId, reservationId).run();
      if (result.meta?.changes !== 1) throw failure("AI_RUN_DISPATCH_INVALID", 409);
      return { phase: "dispatched" };
    },

    async release({ tenantId, reservationId }) {
      if (typeof tenantId !== "string" || typeof reservationId !== "string") throw failure("AI_RUN_RESERVATION_INVALID", 400);
      const result = await db.prepare(`DELETE FROM ai_run_reservations
        WHERE tenant_id=? AND reservation_id=? AND phase='reserved'`).bind(tenantId, reservationId).run();
      if (result.meta?.changes === 1) return { phase: "released" };
      const current = await db.prepare("SELECT phase FROM ai_run_reservations WHERE tenant_id=? AND reservation_id=?").bind(tenantId, reservationId).first();
      if (!current) return { phase: "released" };
      if (current.phase !== "reserved") throw failure("AI_RUN_RELEASE_INVALID", 409);
      throw failure("AI_RUN_RELEASE_INVALID", 409);
    },

    async settle({ tenantId, reservationId, outcome = "succeeded" }) {
      if (typeof tenantId !== "string" || typeof reservationId !== "string" || !["succeeded", "failed"].includes(outcome)) throw failure("AI_RUN_SETTLEMENT_INVALID", 400);
      const stamp = stampFor(now);
      const result = await db.prepare(`UPDATE ai_run_reservations
        SET phase='settled', settled_micro_usd=reserved_micro_usd, settlement_outcome=?, settled_at=?, updated_at=?
        WHERE tenant_id=? AND reservation_id=? AND phase IN ('dispatched','uncertain')`).bind(outcome, stamp, stamp, tenantId, reservationId).run();
      if (result.meta?.changes === 1) return { phase: "settled", reservedMicroUsd: (await db.prepare("SELECT reserved_micro_usd AS value FROM ai_run_reservations WHERE tenant_id=? AND reservation_id=?").bind(tenantId, reservationId).first())?.value ?? 0 };
      const current = await db.prepare("SELECT phase, reserved_micro_usd AS reservedMicroUsd FROM ai_run_reservations WHERE tenant_id=? AND reservation_id=?").bind(tenantId, reservationId).first();
      if (current?.phase === "settled") return { phase: "settled", reservedMicroUsd: current.reservedMicroUsd };
      throw failure("AI_RUN_SETTLEMENT_INVALID", 409);
    },

    async markUncertain({ tenantId, reservationId }) {
      if (typeof tenantId !== "string" || typeof reservationId !== "string") throw failure("AI_RUN_RESERVATION_INVALID", 400);
      const stamp = stampFor(now);
      const result = await db.prepare(`UPDATE ai_run_reservations
        SET phase='uncertain', updated_at=?
        WHERE tenant_id=? AND reservation_id=? AND phase IN ('reserved','dispatched')`).bind(stamp, tenantId, reservationId).run();
      if (result.meta?.changes === 1) return { phase: "uncertain" };
      const current = await db.prepare("SELECT phase FROM ai_run_reservations WHERE tenant_id=? AND reservation_id=?").bind(tenantId, reservationId).first();
      if (current?.phase === "uncertain") return { phase: "uncertain" };
      throw failure("AI_RUN_UNCERTAIN_MARK_INVALID", 409);
    },

    async usage(tenantId, period = monthFor(now)) {
      if (typeof tenantId !== "string" || !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw failure("AI_RUN_USAGE_INVALID", 400);
      const row = await db.prepare(`SELECT COUNT(*) AS runs,
        COALESCE(SUM(reserved_micro_usd),0) AS reservedMicroUsd,
        COALESCE(SUM(CASE WHEN funding_mode='platform' THEN 1 ELSE 0 END),0) AS platformRuns,
        COALESCE(SUM(CASE WHEN funding_mode='byok' THEN 1 ELSE 0 END),0) AS byokRuns,
        COALESCE(SUM(CASE WHEN phase IN ('dispatched','settled','uncertain') THEN 1 ELSE 0 END),0) AS dispatchedRuns
        FROM ai_run_reservations WHERE tenant_id=? AND utc_month=?`).bind(tenantId, period).first();
      if (!row || ![row.runs, row.reservedMicroUsd, row.platformRuns, row.byokRuns, row.dispatchedRuns].every(value => Number.isSafeInteger(value) && value >= 0)) throw failure("AI_RUN_USAGE_INVALID");
      return { utcMonth: period, runs: row.runs, reservedMicroUsd: row.reservedMicroUsd, platformRuns: row.platformRuns, byokRuns: row.byokRuns, dispatchedRuns: row.dispatchedRuns };
    },
  });
}

/** Test/local adapter. Cloudflare production always wires the D1 adapter. */
export function createMemoryAiRunLedger({ now = Date.now } = {}) {
  const rows = new Map();
  const byId = new Map();
  const usage = async (tenantId, period = monthFor(now)) => {
    const selected = [...rows.values()].filter(row => row.tenantId === tenantId && row.utcMonth === period);
    return { utcMonth: period, runs: selected.length, reservedMicroUsd: selected.reduce((sum, row) => sum + row.reservedMicroUsd, 0), platformRuns: selected.filter(row => row.fundingMode === "platform").length, byokRuns: selected.filter(row => row.fundingMode === "byok").length, dispatchedRuns: selected.filter(row => ["dispatched", "settled", "uncertain"].includes(row.phase)).length };
  };
  return Object.freeze({
    async reserve(input) {
      validate(input);
      const period = monthFor(now);
      const hash = await keyHash(input.purpose, input.idempotencyKey);
      const key = `${input.tenantId}\u0000${period}\u0000${hash}`;
      const prior = rows.get(key);
      const cost = input.fundingMode === "platform" ? AI_RUN_RESERVATION_MICRO_USD : 0;
      if (prior) {
        if (prior.purpose !== input.purpose || prior.provider !== input.provider || prior.fundingMode !== input.fundingMode || prior.reservedMicroUsd !== cost) throw failure("AI_RUN_IDEMPOTENCY_CONFLICT", 409);
        throw failure("AI_RUN_ALREADY_RESERVED", 409);
      }
      const currentUsage = await usage(input.tenantId, period);
      if (currentUsage.runs >= input.maxRuns || currentUsage.reservedMicroUsd + cost > input.maxRuns * AI_RUN_RESERVATION_MICRO_USD) throw failure("AI_RUN_MONTHLY_LIMIT_REACHED", 429);
      const platformUsage = [...rows.values()].filter(row => row.utcMonth === period && row.fundingMode === "platform")
        .reduce((sum, row) => sum + row.reservedMicroUsd, 0);
      if (cost > 0 && platformUsage + cost > AI_RUN_PLATFORM_MONTHLY_BUDGET_MICRO_USD) throw failure("AI_RUN_PLATFORM_BUDGET_REACHED", 503);
      const row = { reservationId: globalThis.crypto.randomUUID(), tenantId: input.tenantId, utcMonth: period, purpose: input.purpose, provider: input.provider, fundingMode: input.fundingMode, reservedMicroUsd: cost, phase: "reserved", createdAt: stampFor(now) };
      rows.set(key, row); byId.set(`${input.tenantId}\u0000${row.reservationId}`, row);
      return { ...row };
    },
    async dispatch({ tenantId, reservationId }) {
      const row = byId.get(`${tenantId}\u0000${reservationId}`);
      if (!row || row.phase !== "reserved") throw failure("AI_RUN_DISPATCH_INVALID", 409);
      row.phase = "dispatched"; return { phase: row.phase };
    },
    async release({ tenantId, reservationId }) {
      const row = byId.get(`${tenantId}\u0000${reservationId}`);
      if (!row || row.phase === "released") return { phase: "released" };
      if (row.phase !== "reserved") throw failure("AI_RUN_RELEASE_INVALID", 409);
      for (const [key, current] of rows) if (current === row) rows.delete(key);
      byId.delete(`${tenantId}\u0000${reservationId}`);
      row.phase = "released";
      return { phase: "released" };
    },
    async settle({ tenantId, reservationId, outcome = "succeeded" }) {
      if (!["succeeded", "failed"].includes(outcome)) throw failure("AI_RUN_SETTLEMENT_INVALID", 400);
      const row = byId.get(`${tenantId}\u0000${reservationId}`);
      if (!row || !["dispatched", "uncertain", "settled"].includes(row.phase)) throw failure("AI_RUN_SETTLEMENT_INVALID", 409);
      row.phase = "settled"; row.settlementOutcome = outcome; return { phase: row.phase, reservedMicroUsd: row.reservedMicroUsd };
    },
    async markUncertain({ tenantId, reservationId }) {
      const row = byId.get(`${tenantId}\u0000${reservationId}`);
      if (!row || !["reserved", "dispatched", "uncertain"].includes(row.phase)) throw failure("AI_RUN_UNCERTAIN_MARK_INVALID", 409);
      row.phase = "uncertain"; return { phase: row.phase };
    },
    usage,
  });
}
