const TOKEN_ID = /^[0-9a-f]{32}$/;
const TOKEN_HASH = /^[0-9a-f]{64}$/;
const TENANT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;

function invalid(code = "INTEGRATION_TOKEN_STORAGE_INVALID") {
  return Object.assign(new Error(code), { code, status: 500 });
}

function assertRecord(record) {
  if (!record || !TOKEN_ID.test(record.tokenId) || !TOKEN_HASH.test(record.tokenHash) || !TENANT_ID.test(record.tenantId)) throw invalid();
  if (typeof record.label !== "string" || record.label.length < 1 || record.label.length > 60) throw invalid();
  if (typeof record.tokenPrefix !== "string" || record.tokenPrefix.length < 8 || record.tokenPrefix.length > 12) throw invalid();
  if (!Number.isSafeInteger(record.createdAt) || record.createdAt <= 0) throw invalid();
}

function view(row) {
  if (!row) return null;
  return {
    tokenId: row.token_id,
    tokenHash: row.token_hash,
    tenantId: row.tenant_id,
    label: row.label,
    tokenPrefix: row.token_prefix,
    createdAt: row.created_at,
    revokedAt: row.revoked_at ?? null,
    lastUsedAt: row.last_used_at ?? null,
  };
}

export function createMemoryIntegrationTokenStore() {
  const rows = new Map();
  return Object.freeze({
    kind: "memory",
    async hydrate() {},
    async flush() {},
    async insert(record) {
      assertRecord(record);
      if ([...rows.values()].some(row => row.token_hash === record.tokenHash)) throw invalid("INTEGRATION_TOKEN_CONFLICT");
      rows.set(record.tokenId, {
        token_id: record.tokenId,
        token_hash: record.tokenHash,
        tenant_id: record.tenantId,
        label: record.label,
        token_prefix: record.tokenPrefix,
        created_at: record.createdAt,
        revoked_at: null,
        last_used_at: null,
      });
    },
    async findByHash(tokenHash) {
      if (!TOKEN_HASH.test(tokenHash ?? "")) return null;
      return view([...rows.values()].find(row => row.token_hash === tokenHash) ?? null);
    },
    async listByTenant(tenantId) {
      if (!TENANT_ID.test(tenantId ?? "")) return [];
      return [...rows.values()].filter(row => row.tenant_id === tenantId).sort((left, right) => right.created_at - left.created_at).map(view);
    },
    async revoke({ tenantId, tokenId, revokedAt }) {
      const row = rows.get(tokenId);
      if (!row || row.tenant_id !== tenantId) return false;
      if (row.revoked_at == null) row.revoked_at = revokedAt;
      return true;
    },
    async touch({ tokenHash, usedAt }) {
      const row = [...rows.values()].find(candidate => candidate.token_hash === tokenHash);
      if (!row || row.revoked_at != null) return;
      row.last_used_at = usedAt;
    },
    async listActiveTenantIds() {
      return [...new Set([...rows.values()].filter(row => row.revoked_at == null).map(row => row.tenant_id))];
    },
  });
}

export function createD1IntegrationTokenStore({ db } = {}) {
  if (!db?.prepare) throw invalid();
  const first = (sql, ...params) => db.prepare(sql).bind(...params).first();
  const all = async (sql, ...params) => {
    const result = await db.prepare(sql).bind(...params).all();
    if (!result?.results) throw invalid();
    return result.results;
  };
  const run = (sql, ...params) => db.prepare(sql).bind(...params).run();
  return Object.freeze({
    kind: "d1",
    async hydrate() {},
    async flush() {},
    async insert(record) {
      assertRecord(record);
      await run(
        `INSERT INTO integration_tokens (token_id, token_hash, tenant_id, label, token_prefix, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        record.tokenId, record.tokenHash, record.tenantId, record.label, record.tokenPrefix, record.createdAt,
      );
    },
    async findByHash(tokenHash) {
      if (!TOKEN_HASH.test(tokenHash ?? "")) return null;
      return view(await first("SELECT * FROM integration_tokens WHERE token_hash = ?", tokenHash));
    },
    async listByTenant(tenantId) {
      if (!TENANT_ID.test(tenantId ?? "")) return [];
      return (await all("SELECT * FROM integration_tokens WHERE tenant_id = ? ORDER BY created_at DESC", tenantId)).map(view);
    },
    async revoke({ tenantId, tokenId, revokedAt }) {
      if (!TENANT_ID.test(tenantId ?? "") || !TOKEN_ID.test(tokenId ?? "") || !Number.isSafeInteger(revokedAt)) return false;
      const existing = await first("SELECT revoked_at FROM integration_tokens WHERE token_id = ? AND tenant_id = ?", tokenId, tenantId);
      if (!existing) return false;
      if (existing.revoked_at == null) await run("UPDATE integration_tokens SET revoked_at = ? WHERE token_id = ? AND tenant_id = ? AND revoked_at IS NULL", revokedAt, tokenId, tenantId);
      return true;
    },
    async touch({ tokenHash, usedAt }) {
      if (!TOKEN_HASH.test(tokenHash ?? "")) return;
      await run("UPDATE integration_tokens SET last_used_at = ? WHERE token_hash = ? AND revoked_at IS NULL", usedAt, tokenHash);
    },
    async listActiveTenantIds() {
      const rows = await all("SELECT DISTINCT tenant_id FROM integration_tokens WHERE revoked_at IS NULL");
      return rows.map(row => row.tenant_id).filter(tenantId => TENANT_ID.test(tenantId ?? ""));
    },
  });
}
