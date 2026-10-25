import { ProviderError } from "./provider-http.mjs";

const ACTOR = "grok-bot";
const STALE_RESERVED_MS = 120_000;

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function iso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function publicRecord(row) {
  return Object.freeze({
    tenantId: row.tenantId,
    licenseId: row.licenseId,
    durationMonths: row.durationMonths,
    status: row.status,
    previousLeaseEndAt: row.previousLeaseEndAt,
    leaseEndAt: row.nextLeaseEndAt,
    cost: Object.freeze({
      reported: row.costReported === true,
      micros: row.costMicros,
      zero: row.costMicros === "0",
    }),
    actor: ACTOR,
    resultState: row.resultState,
    errorCode: row.errorCode,
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  });
}

function assertReserve(input) {
  if (!input || typeof input.tenantId !== "string" || typeof input.idempotencyKey !== "string" || typeof input.licenseId !== "string") {
    throw new ProviderError("LEASE_EXTEND_STORE_INVALID", 500);
  }
  if (!Number.isInteger(input.durationMonths) || typeof input.previousLeaseEndAt !== "string" || !Number.isFinite(input.now)) {
    throw new ProviderError("LEASE_EXTEND_STORE_INVALID", 500);
  }
}

async function identity(input) {
  return {
    id: await sha256(`${input.tenantId}\n${input.idempotencyKey}`),
    licenseHash: await sha256(input.licenseId),
  };
}

function classify(existing, licenseHash, now) {
  if (existing.licenseHash !== licenseHash) throw new ProviderError("LEASE_EXTEND_IDEMPOTENCY_CONFLICT", 409);
  if (existing.status === "reserved" && now - existing.updatedAt > STALE_RESERVED_MS) return { state: "takeover", row: existing };
  if (existing.status === "reserved" || existing.status === "submitting") return { state: "in-progress", record: publicRecord(existing) };
  return { state: "replay", record: publicRecord(existing) };
}

export function createMemoryGrokLeaseExtendStore() {
  const rows = new Map();
  let chain = Promise.resolve();
  const exclusive = fn => {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  };
  return {
    async reserve(input) {
      assertReserve(input);
      const ids = await identity(input);
      return exclusive(() => {
        const existing = rows.get(ids.id);
        if (existing) {
          const outcome = classify(existing, ids.licenseHash, input.now);
          if (outcome.state !== "takeover") return outcome;
          existing.updatedAt = input.now;
          existing.durationMonths = input.durationMonths;
          existing.previousLeaseEndAt = input.previousLeaseEndAt;
          return { state: "reserved", id: ids.id };
        }
        rows.set(ids.id, {
          id: ids.id,
          tenantId: input.tenantId,
          licenseId: input.licenseId,
          licenseHash: ids.licenseHash,
          durationMonths: input.durationMonths,
          status: "reserved",
          previousLeaseEndAt: input.previousLeaseEndAt,
          nextLeaseEndAt: null,
          costReported: input.costReported === true,
          costMicros: String(input.costMicros ?? "0"),
          actor: ACTOR,
          resultState: null,
          errorCode: null,
          createdAt: input.now,
          updatedAt: input.now,
        });
        return { state: "reserved", id: ids.id };
      });
    },
    async markSubmitting(id, now) {
      const row = rows.get(id);
      if (!row || row.status !== "reserved") return false;
      row.status = "submitting";
      row.updatedAt = now;
      return true;
    },
    async finish(id, patch, now) {
      const row = rows.get(id);
      if (!row || (row.status !== "submitting" && row.status !== "reserved")) throw new ProviderError("LEASE_EXTEND_STORE_INVALID", 500);
      row.status = patch.status;
      row.resultState = patch.resultState ?? patch.status;
      row.nextLeaseEndAt = patch.leaseEndAt ?? null;
      row.errorCode = patch.errorCode ?? null;
      row.costReported = patch.costReported === true;
      row.costMicros = String(patch.costMicros ?? row.costMicros);
      row.updatedAt = now;
      return publicRecord(row);
    },
    async read({ tenantId, idempotencyKey = null, licenseId = null }) {
      if (idempotencyKey) {
        const id = await sha256(`${tenantId}\n${idempotencyKey}`);
        const row = rows.get(id);
        if (!row || row.tenantId !== tenantId) return null;
        return publicRecord(row);
      }
      let latest = null;
      for (const row of rows.values()) {
        if (row.tenantId !== tenantId || row.licenseId !== licenseId) continue;
        if (!latest || row.updatedAt >= latest.updatedAt) latest = row;
      }
      return latest ? publicRecord(latest) : null;
    },
  };
}

function rowFromDb(row) {
  return {
    tenantId: row.tenant_id,
    licenseId: row.license_id,
    licenseHash: row.license_hash,
    durationMonths: row.duration_months,
    status: row.status,
    previousLeaseEndAt: row.previous_lease_end_at,
    nextLeaseEndAt: row.next_lease_end_at,
    costReported: row.cost_reported === 1,
    costMicros: row.cost_micros,
    actor: row.actor,
    resultState: row.result_state,
    errorCode: row.error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createD1GrokLeaseExtendStore({ db } = {}) {
  if (!db || typeof db.prepare !== "function") throw new Error("GROK_LEASE_EXTEND_D1_REQUIRED");
  return {
    async reserve(input) {
      assertReserve(input);
      const ids = await identity(input);
      const inserted = await db.prepare(`INSERT INTO grok_lease_extend_requests (
        idempotency_hash, tenant_id, license_id, license_hash, duration_months, status,
        previous_lease_end_at, next_lease_end_at, cost_reported, cost_micros, actor,
        result_state, error_code, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'reserved', ?, NULL, ?, ?, 'grok-bot', NULL, NULL, ?, ?)
      ON CONFLICT(idempotency_hash) DO NOTHING
      RETURNING idempotency_hash`).bind(
        ids.id, input.tenantId, input.licenseId, ids.licenseHash, input.durationMonths,
        input.previousLeaseEndAt, input.costReported === true ? 1 : 0, String(input.costMicros ?? "0"),
        input.now, input.now,
      ).first();
      if (inserted) return { state: "reserved", id: ids.id };
      const existing = rowFromDb(await db.prepare(`SELECT * FROM grok_lease_extend_requests WHERE idempotency_hash = ?`).bind(ids.id).first());
      const outcome = classify(existing, ids.licenseHash, input.now);
      if (outcome.state !== "takeover") return outcome;
      const stolen = await db.prepare(`UPDATE grok_lease_extend_requests
        SET status = 'reserved', duration_months = ?, previous_lease_end_at = ?, updated_at = ?
        WHERE idempotency_hash = ? AND status = 'reserved'
        RETURNING idempotency_hash`).bind(input.durationMonths, input.previousLeaseEndAt, input.now, ids.id).first();
      if (!stolen) return { state: "in-progress", record: publicRecord(existing) };
      return { state: "reserved", id: ids.id };
    },
    async markSubmitting(id, now) {
      const updated = await db.prepare(`UPDATE grok_lease_extend_requests
        SET status = 'submitting', updated_at = ?
        WHERE idempotency_hash = ? AND status = 'reserved'
        RETURNING idempotency_hash`).bind(now, id).first();
      return Boolean(updated);
    },
    async finish(id, patch, now) {
      const updated = await db.prepare(`UPDATE grok_lease_extend_requests
        SET status = ?, result_state = ?, next_lease_end_at = ?, error_code = ?,
            cost_reported = ?, cost_micros = ?, updated_at = ?
        WHERE idempotency_hash = ? AND status IN ('reserved', 'submitting')
        RETURNING *`).bind(
        patch.status,
        patch.resultState ?? patch.status,
        patch.leaseEndAt ?? null,
        patch.errorCode ?? null,
        patch.costReported === true ? 1 : 0,
        String(patch.costMicros ?? "0"),
        now,
        id,
      ).first();
      if (!updated) throw new ProviderError("LEASE_EXTEND_STORE_INVALID", 500);
      return publicRecord(rowFromDb(updated));
    },
    async read({ tenantId, idempotencyKey = null, licenseId = null }) {
      if (idempotencyKey) {
        const id = await sha256(`${tenantId}\n${idempotencyKey}`);
        const row = await db.prepare(`SELECT * FROM grok_lease_extend_requests WHERE idempotency_hash = ? AND tenant_id = ?`).bind(id, tenantId).first();
        return row ? publicRecord(rowFromDb(row)) : null;
      }
      const row = await db.prepare(`SELECT * FROM grok_lease_extend_requests
        WHERE tenant_id = ? AND license_id = ?
        ORDER BY updated_at DESC LIMIT 1`).bind(tenantId, licenseId).first();
      return row ? publicRecord(rowFromDb(row)) : null;
    },
  };
}
