const TENANT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const LICENSE_ID = /^[A-Za-z0-9_-]{8,180}$/;
const PAGE_SIZE = 100;

function invalid(code = "EARLY_MATCH_INVENTORY_STORAGE_INVALID") {
  return Object.assign(new Error(code), { code, status: 500 });
}

function assertTenant(tenantId) {
  if (!TENANT_ID.test(tenantId ?? "")) throw invalid();
}

function licenseId(value) {
  return typeof value === "string" && LICENSE_ID.test(value) ? value : null;
}

function textOrNull(value, max = 80) {
  if (value == null || value === "") return null;
  if (typeof value !== "string" || value.length > max) return null;
  return value;
}

function shareText(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return String(value);
}

function shareNumber(value) {
  if (typeof value !== "string" || value.length === 0) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function projectLicense(row) {
  const id = licenseId(row?.id ?? row?.license_id);
  if (!id) return null;
  const isLeased = row?.isLeased === true || row?.is_leased === 1 ? true : row?.isLeased === false || row?.is_leased === 0 ? false : null;
  return {
    id,
    leaseUserId: textOrNull(row?.leaseUserId ?? row?.lease_user_id),
    leaseId: textOrNull(row?.leaseId ?? row?.lease_id),
    isLeased,
    leaseSharePercentage: typeof row?.leaseSharePercentage === "number" ? row.leaseSharePercentage : shareNumber(row?.lease_share),
    leaseFrom: textOrNull(row?.leaseFrom ?? row?.lease_from, 40),
    leaseTo: textOrNull(row?.leaseTo ?? row?.lease_to, 40),
  };
}

function projectAudience(row) {
  const license = licenseId(row?.licenseId ?? row?.license_id);
  const lease = textOrNull(row?.leaseId ?? row?.lease_id);
  const user = textOrNull(row?.uloUserId ?? row?.ulo_user_id);
  if (!license || !lease || !user) return null;
  return { licenseId: license, leaseId: lease, uloUserId: user };
}

function snapshotFrom(meta, licenses, audience) {
  if (!meta?.published_generation || !meta.published_at) return null;
  const identities = [];
  const rows = [];
  for (const row of licenses) {
    const projected = projectLicense(row);
    if (!projected) continue;
    rows.push(projected);
    if (projected.isLeased != null) identities.push({ id: projected.id, isLeased: projected.isLeased });
  }
  return {
    tenantId: meta.tenant_id,
    observedAt: meta.published_at,
    generation: meta.published_generation,
    licenses: rows,
    identities,
    audience: audience.map(projectAudience).filter(Boolean),
  };
}

export function createMemoryEarlyMatchInventoryStore() {
  const states = new Map();
  const licenses = new Map();
  const audience = new Map();
  const key = (tenantId, generation) => `${tenantId}:${generation}`;
  return Object.freeze({
    kind: "memory",
    async hydrate() {},
    async flush() {},
    async progress(tenantId) {
      assertTenant(tenantId);
      return states.get(tenantId) ?? null;
    },
    async readPublished(tenantId) {
      assertTenant(tenantId);
      const state = states.get(tenantId);
      if (!state?.publishedGeneration) return null;
      return snapshotFrom(
        { tenant_id: tenantId, published_generation: state.publishedGeneration, published_at: state.publishedAt },
        licenses.get(key(tenantId, state.publishedGeneration)) ?? [],
        audience.get(key(tenantId, state.publishedGeneration)) ?? [],
      );
    },
    async readPublishedPassCandidates(tenantId) {
      assertTenant(tenantId);
      const state = states.get(tenantId);
      if (!state?.publishedGeneration) return null;
      const licenseIds = [];
      for (const row of licenses.get(key(tenantId, state.publishedGeneration)) ?? []) {
        const projected = projectLicense(row);
        if (!projected || projected.isLeased !== false || projected.leaseUserId) continue;
        licenseIds.push(projected.id);
      }
      return { generation: state.publishedGeneration, licenseIds };
    },
    async readPublishedPassGeneration(tenantId) {
      assertTenant(tenantId);
      const generation = states.get(tenantId)?.publishedGeneration ?? null;
      return Number.isSafeInteger(generation) && generation >= 1 ? generation : null;
    },
    async beginBuild(tenantId, at) {
      assertTenant(tenantId);
      if (!Number.isSafeInteger(at) || at <= 0) throw invalid();
      const state = states.get(tenantId) ?? { publishedGeneration: null, publishedAt: null, buildingGeneration: null, buildingOffset: 0, updatedAt: at };
      if (!state.buildingGeneration) {
        state.buildingGeneration = (state.publishedGeneration ?? 0) + 1;
        state.buildingOffset = 0;
      }
      state.updatedAt = at;
      states.set(tenantId, state);
      return { generation: state.buildingGeneration, offset: state.buildingOffset };
    },
    async appendLicenses(tenantId, generation, rows) {
      assertTenant(tenantId);
      const bucket = licenses.get(key(tenantId, generation)) ?? [];
      const byId = new Map(bucket.map(row => [row.id, row]));
      for (const row of rows) {
        const projected = projectLicense(row);
        if (!projected) continue;
        const current = byId.get(projected.id);
        byId.set(projected.id, current ? { ...current, ...projected, isLeased: projected.isLeased ?? current.isLeased } : projected);
      }
      licenses.set(key(tenantId, generation), [...byId.values()]);
    },
    async markProgress(tenantId, generation, offset) {
      assertTenant(tenantId);
      const state = states.get(tenantId);
      if (!state || state.buildingGeneration !== generation) throw invalid();
      state.buildingOffset = offset;
      state.updatedAt = Date.now();
    },
    async readGeneration(tenantId, generation) {
      assertTenant(tenantId);
      return licenses.get(key(tenantId, generation)) ?? [];
    },
    async finishBuild(tenantId, generation, { observedAt, licenses: rows, audience: audienceRows }) {
      assertTenant(tenantId);
      if (!Number.isSafeInteger(observedAt) || observedAt <= 0) throw invalid();
      const projected = [];
      const seen = new Set();
      for (const row of rows) {
        const next = projectLicense(row);
        if (!next || seen.has(next.id)) continue;
        seen.add(next.id);
        projected.push(next);
      }
      licenses.set(key(tenantId, generation), projected);
      audience.set(key(tenantId, generation), (audienceRows ?? []).map(projectAudience).filter(Boolean));
      const state = states.get(tenantId) ?? { publishedGeneration: null, publishedAt: null, buildingGeneration: generation, buildingOffset: 0, updatedAt: observedAt };
      const previous = state.publishedGeneration;
      state.publishedGeneration = generation;
      state.publishedAt = observedAt;
      state.buildingGeneration = null;
      state.buildingOffset = 0;
      state.updatedAt = observedAt;
      states.set(tenantId, state);
      if (previous && previous !== generation) {
        licenses.delete(key(tenantId, previous));
        audience.delete(key(tenantId, previous));
      }
    },
  });
}

export function createD1EarlyMatchInventoryStore({ db } = {}) {
  if (!db?.prepare || typeof db.batch !== "function") throw invalid();
  const first = (sql, ...params) => db.prepare(sql).bind(...params).first();
  const all = async (sql, ...params) => {
    const result = await db.prepare(sql).bind(...params).all();
    if (!result?.results) throw invalid();
    return result.results;
  };
  // Page the snapshot. A truncated `.all()` must not look like a complete wallet.
  async function readPages(sql, ...params) {
    const rows = [];
    const page = 1000;
    for (let offset = 0; offset < 250_000; offset += page) {
      const batch = await all(`${sql} LIMIT ? OFFSET ?`, ...params, page, offset);
      rows.push(...batch);
      if (batch.length < page) return rows;
    }
    throw invalid();
  }
  const run = (sql, ...params) => db.prepare(sql).bind(...params).run();
  async function writeLicenses(tenantId, generation, rows) {
    const chunk = [];
    for (const row of rows) {
      const projected = projectLicense(row);
      if (!projected) continue;
      chunk.push(db.prepare(
        `INSERT INTO early_match_license_rows
          (tenant_id, generation, license_id, is_leased, lease_user_id, lease_id, lease_share, lease_from, lease_to)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (tenant_id, generation, license_id) DO UPDATE SET
           is_leased = COALESCE(excluded.is_leased, early_match_license_rows.is_leased),
           lease_user_id = COALESCE(excluded.lease_user_id, early_match_license_rows.lease_user_id),
           lease_id = COALESCE(excluded.lease_id, early_match_license_rows.lease_id),
           lease_share = COALESCE(excluded.lease_share, early_match_license_rows.lease_share),
           lease_from = COALESCE(excluded.lease_from, early_match_license_rows.lease_from),
           lease_to = COALESCE(excluded.lease_to, early_match_license_rows.lease_to)`,
      ).bind(
        tenantId,
        generation,
        projected.id,
        projected.isLeased == null ? null : projected.isLeased ? 1 : 0,
        projected.leaseUserId,
        projected.leaseId,
        shareText(projected.leaseSharePercentage),
        projected.leaseFrom,
        projected.leaseTo,
      ));
      if (chunk.length === 50) {
        await db.batch(chunk.splice(0, chunk.length));
      }
    }
    if (chunk.length) await db.batch(chunk);
  }
  return Object.freeze({
    kind: "d1",
    pageSize: PAGE_SIZE,
    async hydrate() {},
    async flush() {},
    async progress(tenantId) {
      assertTenant(tenantId);
      const row = await first("SELECT * FROM early_match_snapshots WHERE tenant_id = ?", tenantId);
      if (!row) return null;
      return {
        publishedGeneration: row.published_generation ?? null,
        publishedAt: row.published_at ?? null,
        buildingGeneration: row.building_generation ?? null,
        buildingOffset: row.building_offset ?? 0,
        updatedAt: row.updated_at,
      };
    },
    async readPublished(tenantId) {
      assertTenant(tenantId);
      const meta = await first("SELECT * FROM early_match_snapshots WHERE tenant_id = ?", tenantId);
      if (!meta?.published_generation) return null;
      const [licenseRows, audienceRows] = await Promise.all([
        readPages("SELECT * FROM early_match_license_rows WHERE tenant_id = ? AND generation = ? ORDER BY license_id", tenantId, meta.published_generation),
        readPages("SELECT * FROM early_match_audience_rows WHERE tenant_id = ? AND generation = ? ORDER BY license_id, lease_id", tenantId, meta.published_generation),
      ]);
      return snapshotFrom(meta, licenseRows, audienceRows);
    },
    async readPublishedPassCandidates(tenantId) {
      assertTenant(tenantId);
      const meta = await first("SELECT published_generation FROM early_match_snapshots WHERE tenant_id = ?", tenantId);
      if (!meta?.published_generation) return null;
      const rows = await readPages(
        "SELECT license_id FROM early_match_license_rows WHERE tenant_id = ? AND generation = ? AND is_leased = 0 AND (lease_user_id IS NULL OR lease_user_id = '') ORDER BY license_id",
        tenantId,
        meta.published_generation,
      );
      const licenseIds = [];
      for (const row of rows) {
        const id = licenseId(row.license_id);
        if (id) licenseIds.push(id);
      }
      return { generation: meta.published_generation, licenseIds };
    },
    async readPublishedPassGeneration(tenantId) {
      assertTenant(tenantId);
      const meta = await first("SELECT published_generation FROM early_match_snapshots WHERE tenant_id = ?", tenantId);
      const generation = meta?.published_generation ?? null;
      return Number.isSafeInteger(generation) && generation >= 1 ? generation : null;
    },
    async beginBuild(tenantId, at) {
      assertTenant(tenantId);
      if (!Number.isSafeInteger(at) || at <= 0) throw invalid();
      const current = await first("SELECT published_generation, building_generation, building_offset FROM early_match_snapshots WHERE tenant_id = ?", tenantId);
      const generation = current?.building_generation ?? (current?.published_generation ?? 0) + 1;
      const offset = current?.building_generation ? current.building_offset ?? 0 : 0;
      await run(
        `INSERT INTO early_match_snapshots (tenant_id, published_generation, published_at, building_generation, building_offset, page_size, updated_at)
         VALUES (?, ?, NULL, ?, ?, 100, ?)
         ON CONFLICT (tenant_id) DO UPDATE SET
           building_generation = excluded.building_generation,
           building_offset = excluded.building_offset,
           updated_at = excluded.updated_at`,
        tenantId,
        current?.published_generation ?? null,
        generation,
        offset,
        at,
      );
      return { generation, offset };
    },
    async appendLicenses(tenantId, generation, rows) {
      assertTenant(tenantId);
      if (!Number.isSafeInteger(generation) || generation <= 0) throw invalid();
      await writeLicenses(tenantId, generation, rows);
    },
    async markProgress(tenantId, generation, offset) {
      assertTenant(tenantId);
      if (!Number.isSafeInteger(offset) || offset < 0) throw invalid();
      await run(
        "UPDATE early_match_snapshots SET building_offset = ?, updated_at = ? WHERE tenant_id = ? AND building_generation = ?",
        offset,
        Date.now(),
        tenantId,
        generation,
      );
    },
    async readGeneration(tenantId, generation) {
      assertTenant(tenantId);
      const rows = await readPages("SELECT * FROM early_match_license_rows WHERE tenant_id = ? AND generation = ? ORDER BY license_id", tenantId, generation);
      return rows.map(projectLicense).filter(Boolean);
    },
    async finishBuild(tenantId, generation, { observedAt, licenses: rows, audience: audienceRows }) {
      assertTenant(tenantId);
      if (!Number.isSafeInteger(generation) || generation <= 0 || !Number.isSafeInteger(observedAt) || observedAt <= 0) throw invalid();
      await run("DELETE FROM early_match_license_rows WHERE tenant_id = ? AND generation = ?", tenantId, generation);
      await writeLicenses(tenantId, generation, rows);
      await run("DELETE FROM early_match_audience_rows WHERE tenant_id = ? AND generation = ?", tenantId, generation);
      const audienceChunk = [];
      for (const row of audienceRows ?? []) {
        const projected = projectAudience(row);
        if (!projected) continue;
        audienceChunk.push(db.prepare(
          `INSERT INTO early_match_audience_rows (tenant_id, generation, license_id, lease_id, ulo_user_id)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (tenant_id, generation, license_id, lease_id) DO UPDATE SET ulo_user_id = excluded.ulo_user_id`,
        ).bind(tenantId, generation, projected.licenseId, projected.leaseId, projected.uloUserId));
        if (audienceChunk.length === 50) await db.batch(audienceChunk.splice(0, audienceChunk.length));
      }
      if (audienceChunk.length) await db.batch(audienceChunk);
      const previous = await first("SELECT published_generation FROM early_match_snapshots WHERE tenant_id = ?", tenantId);
      await run(
        `UPDATE early_match_snapshots
         SET published_generation = ?, published_at = ?, building_generation = NULL, building_offset = 0, updated_at = ?
         WHERE tenant_id = ?`,
        generation,
        observedAt,
        observedAt,
        tenantId,
      );
      if (previous?.published_generation && previous.published_generation !== generation) {
        await run("DELETE FROM early_match_license_rows WHERE tenant_id = ? AND generation = ?", tenantId, previous.published_generation);
        await run("DELETE FROM early_match_audience_rows WHERE tenant_id = ? AND generation = ?", tenantId, previous.published_generation);
      }
    },
  });
}
