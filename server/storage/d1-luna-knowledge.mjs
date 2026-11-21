import {
  parseStorageKey,
  deriveStorageKey,
  sealString,
  openString,
} from "./cloudflare-crypto.mjs";
import { randomUUID } from "node:crypto";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";
const fail = (code, status = 503) =>
  Object.assign(new Error(code), { code, status });
export function createD1KnowledgeStore({ db, storageKey } = {}) {
  if (!db?.prepare) throw fail("KNOWLEDGE_STORAGE_UNAVAILABLE");
  const key = deriveStorageKey(
    parseStorageKey(storageKey),
    "luna-knowledge-v1",
  );
  const aad = (tenant, revision) =>
    JSON.stringify(["luna-knowledge-v1", tenant, revision]);
  const store = {
    async load(tenant) {
      const row = await db
        .prepare(
          "SELECT revision,payload FROM luna_knowledge WHERE tenant_id = ?",
        )
        .bind(tenant)
        .first();
      if (!row) return null;
      const chunks = JSON.parse(row.payload);
      if (!Array.isArray(chunks) || chunks.length > 120)
        throw fail("KNOWLEDGE_STORAGE_INVALID");
      const value = JSON.parse(
        (
          await Promise.all(
            chunks.map(async (chunk, i) =>
              openString(await key, chunk, aad(tenant, row.revision) + ":" + i),
            ),
          )
        ).join(""),
      );
      if (value.revision !== row.revision)
        throw fail("KNOWLEDGE_STORAGE_INVALID");
      return value;
    },
    async save(tenant, previous, value, { guideGuard } = {}) {
      const content = JSON.stringify(value);
      if (new TextEncoder().encode(content).length > 1400000)
        throw fail("KNOWLEDGE_STORAGE_LIMIT", 429);
      const chunks = [];
      for (let start = 0; start < content.length;) {
        let end = Math.min(start + 12000, content.length);
        if (
          end < content.length &&
          content.charCodeAt(end - 1) >= 0xd800 &&
          content.charCodeAt(end - 1) <= 0xdbff
        )
          end--;
        chunks.push(content.slice(start, end));
        start = end;
      }
      const payload = JSON.stringify(
        await Promise.all(
          chunks.map(async (chunk, i) =>
            sealString(await key, chunk, aad(tenant, value.revision) + ":" + i),
          ),
        ),
      );
      const due =
        value.jobs
          .filter((j) => j.image)
          .map((j) => j.expiresAt)
          .sort()[0] ?? null;
      const result =
        previous === null
          ? await db
              .prepare(
                "INSERT INTO luna_knowledge (tenant_id,revision,payload,updated_at,purge_due_at) SELECT ?,?,?,?,? WHERE " +
                  (guideGuard
                    ? "EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=?)"
                    : "1") +
                  " ON CONFLICT(tenant_id) DO NOTHING",
              )
              .bind(
                tenant,
                value.revision,
                payload,
                new Date().toISOString(),
                due,
                ...(guideGuard
                  ? [tenant, guideGuard.id, guideGuard.revision]
                  : []),
              )
              .run()
          : await db
              .prepare(
                "UPDATE luna_knowledge SET revision = ?,payload = ?,updated_at = ?,purge_due_at = ? WHERE tenant_id = ? AND revision = ?" +
                  (guideGuard
                    ? " AND EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=?)"
                    : ""),
              )
              .bind(
                value.revision,
                payload,
                new Date().toISOString(),
                due,
                tenant,
                previous,
                ...(guideGuard
                  ? [tenant, guideGuard.id, guideGuard.revision]
                  : []),
              )
              .run();
      if (result?.success === false || result?.meta?.changes !== 1)
        throw fail("KNOWLEDGE_CHANGED", 409);
    },
    async purgeExpired(clock = Date.now()) {
      // Existing cron must remain operational before the separately applied schema.
      if (
        !(await db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'luna_knowledge'",
          )
          .first())
      )
        return;
      const rows = await db
        .prepare(
          "SELECT tenant_id FROM luna_knowledge WHERE purge_due_at <= ? ORDER BY purge_due_at LIMIT 25",
        )
        .bind(new Date(clock).toISOString())
        .all();
      for (const row of rows.results ?? []) {
        const value = await store.load(row.tenant_id);
        const old = value.revision;
        for (const job of value.jobs)
          if (clock >= Date.parse(job.expiresAt)) {
            job.image = null;
            if (["queued", "running"].includes(job.state))
              job.state = "expired";
          }
        value.revision = randomUUID();
        try {
          await store.save(row.tenant_id, old, value);
        } catch (error) {
          if (error.code !== "KNOWLEDGE_CHANGED") throw error;
        }
      }
    },
  };
  // One row can hold up to 120 sealed chunks (~1.4 MB), so one row per page.
  Object.assign(store, rekeyMethods(db, [createRekeyTarget({ db, name: "luna_knowledge", table: "luna_knowledge", key: () => key, maxPageSize: 1,
    columns: [{ name: "payload", chunked: true, aad: (row, index) => aad(row.tenant_id, row.revision) + ":" + index }] })]));
  return Object.freeze(store);
}
