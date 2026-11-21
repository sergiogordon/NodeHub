import { randomUUID } from "node:crypto";
import {
  parseStorageKey,
  deriveStorageKey,
  sealString,
  openString,
} from "./cloudflare-crypto.mjs";
import { createRekeyTarget, rekeyMethods } from "./d1-rekey.mjs";
const fail = (code, status = 409) =>
  Object.assign(new Error(code), { code, status });
export function createD1GuideStore({ db, storageKey } = {}) {
  if (!db?.prepare || !db?.batch) throw fail("GUIDE_STORAGE_UNAVAILABLE", 503);
  const key = deriveStorageKey(parseStorageKey(storageKey), "luna-guides-v1");
  const aad = (tenant, kind, id) =>
    JSON.stringify(["luna-guides-v1", tenant, kind, id]);
  async function seal(tenant, kind, id, value) {
    const raw = JSON.stringify(value),
      parts = [];
    for (let start = 0; start < raw.length;) {
      let end = Math.min(start + 10000, raw.length);
      if (
        end < raw.length &&
        raw.charCodeAt(end - 1) >= 0xd800 &&
        raw.charCodeAt(end - 1) <= 0xdbff
      )
        end--;
      parts.push(
        await sealString(
          await key,
          raw.slice(start, end),
          aad(tenant, kind, id) + ":" + parts.length,
        ),
      );
      start = end;
    }
    return JSON.stringify(parts);
  }
  async function open(tenant, kind, id, payload) {
    const parts = JSON.parse(payload);
    if (!Array.isArray(parts) || parts.length > 100)
      throw fail("GUIDE_STORAGE_INVALID", 503);
    let raw = "";
    for (let i = 0; i < parts.length; i++)
      raw += await openString(
        await key,
        parts[i],
        aad(tenant, kind, id) + ":" + i,
      );
    return JSON.parse(raw);
  }
  const prepare = (sql, ...args) => db.prepare(sql).bind(...args);
  const store = {
    async list(tenant) {
      const rows = await prepare(
        "SELECT id,revision,payload FROM luna_guide_jobs WHERE tenant_id=? ORDER BY created_at DESC",
        tenant,
      ).all();
      return Promise.all(
        (rows.results ?? []).map((row) =>
          open(tenant, "job", row.id + ":" + row.revision, row.payload),
        ),
      );
    },
    async load(tenant, id) {
      const row = await prepare(
        "SELECT revision,payload FROM luna_guide_jobs WHERE tenant_id=? AND id=?",
        tenant,
        id,
      ).first();
      return row
        ? open(tenant, "job", id + ":" + row.revision, row.payload)
        : null;
    },
    async budget(tenant) {
      return (
        (
          await prepare(
            "SELECT reserved_cents FROM luna_guide_budget WHERE tenant_id=?",
            tenant,
          ).first()
        )?.reserved_cents ?? 0
      );
    },
    async create(tenant, job) {
      const payload = await seal(
        tenant,
        "job",
        job.id + ":" + job.revision,
        job,
      );
      const result = await prepare(
        `INSERT INTO luna_guide_jobs(tenant_id,id,revision,payload,file_bytes,page_count,expires_at,created_at)
    SELECT ?,?,?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM luna_guide_jobs WHERE tenant_id=?)<10
    AND COALESCE((SELECT SUM(file_bytes) FROM luna_guide_jobs WHERE tenant_id=? AND purged=0),0)+?<=33554432
    AND COALESCE((SELECT SUM(page_count) FROM luna_guide_jobs WHERE tenant_id=?),0)+?<=300 RETURNING id`,
        tenant,
        job.id,
        job.revision,
        payload,
        job.fileBytes,
        job.pageCount ?? 0,
        job.expiresAt,
        job.createdAt,
        tenant,
        tenant,
        job.fileBytes,
        tenant,
        job.pageCount ?? 0,
      ).all();
      if (result.results?.length !== 1) throw fail("GUIDE_STORAGE_QUOTA", 429);
    },
    async putFile(tenant, id, base64) {
      for (
        let start = 0, index = 0;
        start < base64.length;
        start += 45000, index++
      ) {
        const payload = await seal(
          tenant,
          "file",
          id + ":" + index,
          base64.slice(start, start + 45000),
        );
        await prepare(
          "INSERT INTO luna_guide_files(tenant_id,job_id,chunk_index,payload) VALUES(?,?,?,?) ON CONFLICT DO NOTHING",
          tenant,
          id,
          index,
          payload,
        ).run();
      }
    },
    async file(tenant, id) {
      const job = await store.load(tenant, id);
      if (!job || job.purged || Date.now() >= Date.parse(job.expiresAt))
        throw fail("GUIDE_FILE_EXPIRED", 410);
      const rows = await prepare(
        "SELECT chunk_index,payload FROM luna_guide_files WHERE tenant_id=? AND job_id=? ORDER BY chunk_index",
        tenant,
        id,
      ).all();
      let data = "";
      if (rows.results?.length !== Math.ceil(job.base64Length / 45000))
        throw fail("GUIDE_FILE_INCOMPLETE", 503);
      for (let i = 0; i < rows.results.length; i++) {
        const row = rows.results[i];
        if (row.chunk_index !== i) throw fail("GUIDE_FILE_INCOMPLETE", 503);
        data += await open(tenant, "file", id + ":" + i, row.payload);
      }
      return data;
    },
    async save(tenant, old, next, { pages = [], reservation = 0 } = {}) {
      if (reservation && reservation !== 10) throw fail("GUIDE_BUDGET_INVALID");
      await prepare(
        "INSERT INTO luna_guide_budget(tenant_id,reserved_cents) VALUES(?,0) ON CONFLICT DO NOTHING",
        tenant,
      ).run();
      const payload = await seal(
        tenant,
        "job",
        next.id + ":" + next.revision,
        next,
      );
      const size = (value) =>
        new TextEncoder().encode(JSON.stringify(value)).length;
      const pageBytes = pages.reduce((n, p) => n + size(p), 0),
        sectionBytes = pages.reduce(
          (n, p) => n + p.sections.reduce((m, v) => m + size(v), 0),
          0,
        );
      const statements = [
        prepare(
          `UPDATE luna_guide_jobs SET revision=?,payload=?,page_count=?,purged=? WHERE tenant_id=? AND id=? AND revision=?
    AND (SELECT reserved_cents FROM luna_guide_budget WHERE tenant_id=?) + ? <=400
    AND COALESCE((SELECT SUM(page_count) FROM luna_guide_jobs WHERE tenant_id=? AND id<>?),0)+?<=300
    AND COALESCE((SELECT SUM(source_bytes) FROM luna_guide_pages WHERE tenant_id=?),0)+?<=16777216
    AND COALESCE((SELECT SUM(source_bytes) FROM luna_guide_sections WHERE tenant_id=?),0)+?<=16777216
    RETURNING id`,
          next.revision,
          payload,
          next.pageCount ?? 0,
          next.purged ? 1 : 0,
          tenant,
          next.id,
          old,
          tenant,
          reservation,
          tenant,
          next.id,
          next.pageCount ?? 0,
          tenant,
          pageBytes,
          tenant,
          sectionBytes,
        ),
      ];
      if (reservation)
        statements.push(
          prepare(
            `UPDATE luna_guide_budget SET reserved_cents=reserved_cents+? WHERE tenant_id=? AND EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=?)`,
            reservation,
            tenant,
            tenant,
            next.id,
            next.revision,
          ),
        );
      for (const page of pages) {
        const pagePayload = await seal(tenant, "page", page.revision, page);
        statements.push(
          prepare(
            `INSERT INTO luna_guide_pages(tenant_id,revision,job_id,page_number,payload,source_bytes) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=?)`,
            tenant,
            page.revision,
            next.id,
            page.page,
            pagePayload,
            size(page),
            tenant,
            next.id,
            next.revision,
          ),
        );
        for (let ordinal = 0; ordinal < page.sections.length; ordinal++) {
          const section = page.sections[ordinal];
          statements.push(
            prepare(
              `INSERT INTO luna_guide_sections(tenant_id,page_revision,ordinal,payload,source_bytes) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM luna_guide_jobs WHERE tenant_id=? AND id=? AND revision=?)`,
              tenant,
              page.revision,
              ordinal,
              await seal(
                tenant,
                "section",
                page.revision + ":" + ordinal,
                section,
              ),
              size(section),
              tenant,
              next.id,
              next.revision,
            ),
          );
        }
      }
      if (statements.length > 100) throw fail("GUIDE_BATCH_LIMIT", 429);
      const result = await db.batch(statements);
      if (result[0].results?.length !== 1) {
        if ((await store.budget(tenant)) + reservation > 400)
          throw fail("GUIDE_BUDGET_EXHAUSTED", 429);
        if ((await store.load(tenant, next.id))?.revision === old)
          throw fail("GUIDE_STORAGE_QUOTA", 429);
        throw fail("GUIDE_CHANGED", 409);
      }
    },
    async page(tenant, revision) {
      const row = await prepare(
        "SELECT payload FROM luna_guide_pages WHERE tenant_id=? AND revision=?",
        tenant,
        revision,
      ).first();
      if (!row) throw fail("GUIDE_PAGE_NOT_FOUND", 404);
      return open(tenant, "page", revision, row.payload);
    },
    async sections(tenant, refs) {
      const output = [];
      // Chunked IN reads stay below D1 parameter/subrequest limits even when
      // snapshot guards reload a tenant's complete 300-page publication.
      for (let start = 0; start < refs.length; start += 40) {
        const group = refs.slice(start, start + 40),
          rows = await prepare(
            `SELECT page_revision,ordinal,payload FROM luna_guide_sections WHERE tenant_id=? AND page_revision IN (${group.map(() => "?").join(",")}) ORDER BY page_revision,ordinal`,
            tenant,
            ...group.map((r) => r.revision),
          ).all();
        for (const ref of group) {
          const sections = (rows.results ?? []).filter(
            (r) => r.page_revision === ref.revision,
          );
          if (
            sections.length !== ref.sectionCount ||
            sections.some((r, i) => r.ordinal !== i)
          )
            throw fail("GUIDE_SECTION_MISSING", 503);
          for (const row of sections)
            output.push(
              await open(
                tenant,
                "section",
                ref.revision + ":" + row.ordinal,
                row.payload,
              ),
            );
        }
      }
      return output;
    },
    async purgeExpired(clock = Date.now()) {
      if (
        !(await db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name='luna_guide_jobs'",
          )
          .first())
      )
        return;
      const rows = await prepare(
        "SELECT tenant_id,id FROM luna_guide_jobs WHERE expires_at<=? AND purged=0 LIMIT 25",
        new Date(clock).toISOString(),
      ).all();
      for (const row of rows.results ?? []) {
        const job = await store.load(row.tenant_id, row.id);
        const old = job.revision;
        job.revision = randomUUID();
        job.purged = true;
        if (!["ready", "cancelled"].includes(job.state)) job.state = "expired";
        try {
          await store.save(row.tenant_id, old, job);
        } catch (e) {
          if (e.code === "GUIDE_CHANGED") continue;
          throw e;
        }
        await prepare(
          "DELETE FROM luna_guide_files WHERE tenant_id=? AND job_id=?",
          row.tenant_id,
          row.id,
        ).run();
      }
    },
  };
  // The same (kind, id) identities `seal()` is called with for each table.
  const guideTarget = (table, kind, id, maxPageSize) => createRekeyTarget({ db, name: table, table, key: () => key, maxPageSize,
    columns: [{ name: "payload", chunked: true, aad: (row, index) => aad(row.tenant_id, kind, id(row)) + ":" + index }] });
  Object.assign(store, rekeyMethods(db, [
    guideTarget("luna_guide_jobs", "job", row => row.id + ":" + row.revision, 10),
    guideTarget("luna_guide_files", "file", row => row.job_id + ":" + row.chunk_index, 5),
    guideTarget("luna_guide_pages", "page", row => row.revision, 10),
    guideTarget("luna_guide_sections", "section", row => row.page_revision + ":" + row.ordinal, 10),
  ]));
  return Object.freeze(store);
}
