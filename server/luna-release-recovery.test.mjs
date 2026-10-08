import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrations } from "./storage/migration-fixtures.mjs";
import { createD1GoogleOCRStore } from "./storage/d1-google-ocr.mjs";
import { createD1KnowledgeStore } from "./storage/d1-luna-knowledge.mjs";

test("file backup restores pre-migration schema and encrypted post-migration knowledge", async () => {
  const dir = mkdtempSync(join(tmpdir(), "luna-release-"));
  const path = join(dir, "live.sqlite");
  let db = createSqliteD1({ filePath: path });
  try {
    const migrations = readMigrations();
    for (const m of migrations.filter((m) => m.name < "0020")) db.exec(m.sql);
    const tenant = "acct_" + "a".repeat(32);
    await db.prepare("INSERT INTO accounts(id,unetwork_subject,wallet_address,plan_id,created_at,updated_at) VALUES(?,?,?,?,?,?)")
      .bind(tenant, "synthetic-release-owner", "0x" + "a".repeat(40), "synthetic", "2026-10-05", "2026-10-05").run();
    await db.prepare("VACUUM INTO ?").bind(join(dir, "before.sqlite")).run();
    for (const m of migrations.filter((m) => m.name >= "0020")) db.exec(m.sql);
    const key = "ab".repeat(32);
    const value = { revision: "synthetic-revision", jobs: [], draft: "Synthetic private recovery evidence." };
    const store = createD1KnowledgeStore({ db, storageKey: key });
    await store.save(tenant, null, value);
    // An uncertain dispatched attempt must remain charged after recovery.
    const reservation = { project: "synthetic-project", tenant, attempt: "synthetic-attempt", digest: "synthetic-digest", units: 2, rateMicros: 1500, globalUnits: 100, globalMicros: 150000, tenantUnits: 100, tenantMicros: 150000 };
    const ocr = createD1GoogleOCRStore({ db });
    await ocr.reserve(reservation);
    await ocr.dispatch(reservation.project, tenant, reservation.attempt, { revision: value.revision }, reservation);
    await db.prepare("VACUUM INTO ?").bind(join(dir, "after.sqlite")).run();
    await db.prepare("UPDATE luna_knowledge SET payload = ? WHERE tenant_id = ?").bind("[]", tenant).run();
    await assert.rejects(store.load(tenant));
    db.close();
    copyFileSync(join(dir, "after.sqlite"), path);
    db = createSqliteD1({ filePath: path });
    assert.deepEqual(await createD1KnowledgeStore({ db, storageKey: key }).load(tenant), value);
    const restoredOCR = createD1GoogleOCRStore({ db });
    assert.deepEqual({ ...await restoredOCR.usage(reservation.project, tenant) }, { units: 2, reservedMicros: 3000 });
    await assert.rejects(restoredOCR.reserve(reservation), /OCR_ATTEMPT_UNCERTAIN/);
    await assert.rejects(createD1KnowledgeStore({ db, storageKey: "cd".repeat(32) }).load(tenant));
    db.close();
    copyFileSync(join(dir, "before.sqlite"), path);
    db = createSqliteD1({ filePath: path });
    assert.equal((await db.prepare("SELECT count(*) AS n FROM accounts WHERE id=?").bind(tenant).first()).n, 1);
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='luna_knowledge'").first(), null);
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='luna_guide_jobs'").first(), null);
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE name='luna_ocr_reservations'").first(), null);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
