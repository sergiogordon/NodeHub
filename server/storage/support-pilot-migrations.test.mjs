import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSqliteD1 } from "./d1-sqlite-shim.mjs";
import { readMigrations } from "./migration-fixtures.mjs";
import { createD1SupportBrainStore } from "./d1-support-brain-store.mjs";

const multipassName = "0016_license_pass_definitions.sql";
const reservedPr39 = readMigrations().find(item => item.name === multipassName)?.sql
  ?? readFileSync(new URL("../fixtures/reserved-pr39/0016_license_pass_definitions.sql", import.meta.url), "utf8");

for (const order of ["reserved-0016-then-support-0017", "support-0017-then-later-reserved-0016"]) {
  test(`migration replay preserves existing pass records and support reservations: ${order}`, async () => {
    const db = createSqliteD1();
    try {
      const migrations = readMigrations();
      assert.equal(migrations.some(item => item.name === "0016_support_runs.sql"), false);
      const support = migrations.find(item => item.name === "0017_support_runs.sql");
      const walletInventory = migrations.find(item => item.name === "0025_wallet_scoped_license_pass_inventory.sql");
      const liveBound = migrations.find(item => item.name === "0040_license_pass_live_bound.sql");
      const readyLeases = migrations.find(item => item.name === "0049_license_pass_ready_leases.sql");
      const readyCreateCooldown = migrations.find(item => item.name === "0051_license_pass_ready_create_cooldown.sql");
      const readyOperations = migrations.find(item => item.name === "0052_license_pass_ready_operations.sql");
      const bulkOperations = migrations.find(item => item.name === "0053_license_pass_bulk_operations.sql");
      const createHardening = migrations.find(item => item.name === "0056_license_pass_create_hardening.sql");
      const reconcileScheduler = migrations.find(item => item.name === "0059_license_pass_reconcile_scheduler.sql");
      assert.ok(reconcileScheduler);
      const reissue = migrations.find(item => item.name === "0060_license_pass_reissue.sql");
      const widgetOverlap = migrations.find(item => item.name === "0065_license_pass_widget_overlap.sql");
      assert.ok(widgetOverlap);
      assert.ok(reissue);
      assert.ok(createHardening);
      assert.ok(support);
      assert.ok(walletInventory);
      assert.ok(liveBound);
      assert.ok(readyLeases);
      assert.ok(readyCreateCooldown);
      for (const migration of migrations.filter(item => item !== support && item !== walletInventory && item !== liveBound && item !== readyLeases && item !== readyCreateCooldown && item !== readyOperations && item !== bulkOperations && item !== createHardening && item !== reconcileScheduler && item !== reissue && item !== widgetOverlap && item.name !== multipassName)) db.exec(migration.sql);
      db.exec(`INSERT INTO license_pass_configs (tenant_id,widget_id,name,terms,state,created_at,updated_at,share_percentage,duration_months,min_uptime_percentage)
        VALUES ('migration-tenant','widget-one','Existing pass','Existing terms','open','2026-10-02T00:00:00.000Z','2026-10-02T00:00:00.000Z',45,2,60);
        INSERT INTO license_pass_pool (tenant_id,entry_id,license_id,lease_state,state,added_at,updated_at)
        VALUES ('migration-tenant','entry-one','license-one','not_leased','available','2026-10-02T00:00:00.000Z','2026-10-02T00:00:00.000Z');
        INSERT INTO license_pass_reservations (tenant_id,reservation_id,widget_id,entry_id,license_id,claim_hash,state,created_at,expires_at,updated_at)
        VALUES ('migration-tenant','reservation-one','widget-one','entry-one','license-one','${"a".repeat(64)}','expired','2026-10-02T00:00:00.000Z','2026-10-02T00:15:00.000Z','2026-10-02T00:00:00.000Z');`);
      if (order.startsWith("reserved")) { db.exec(reservedPr39); db.exec(walletInventory.sql); }
      db.exec(support.sql);
      const store = createD1SupportBrainStore({ db, storageKey: "ab".repeat(32) });
      const run = { tenantId: "migration-tenant", runId: "run-one", scopeId: "scope-one", idempotencyKey: "key-one", conversationId: "conversation-one", licenseId: "license-one", createdAt: "2026-10-02T10:00:00.000Z", updatedAt: "2026-10-02T10:00:00.000Z" };
      await store.claimRun(run);
      if (order.startsWith("support")) { db.exec(reservedPr39); db.exec(walletInventory.sql); }
      db.exec(liveBound.sql);
      db.exec(readyLeases.sql);
      db.exec(readyCreateCooldown.sql);
      db.exec(readyOperations.sql);
      db.exec(bulkOperations.sql);
      db.exec(createHardening.sql);
      db.exec(reconcileScheduler.sql);
      db.exec(reissue.sql);
      db.exec(widgetOverlap.sql);
      const oldConfig = await db.prepare("SELECT state,share_percentage FROM license_pass_configs").bind().first();
      assert.deepEqual({ ...oldConfig }, { state: "open", share_percentage: 45 });
      const definition = await db.prepare("SELECT state,share_percentage,legacy FROM license_pass_definitions").bind().first();
      assert.deepEqual({ ...definition }, { state: "closed", share_percentage: 45, legacy: 1 });
      assert.equal((await db.prepare("SELECT widget_id FROM license_pass_pool").bind().first()).widget_id, "widget-one");
      const terms = JSON.parse((await db.prepare("SELECT terms_json FROM license_pass_reservations").bind().first()).terms_json);
      assert.equal(terms.sharePercentage, 45); assert.equal(terms.minUptimePercentage, 60);
      assert.equal((await createD1SupportBrainStore({ db, storageKey: "ab".repeat(32) }).getRun(run.tenantId, run.runId)).runId, run.runId);
      await assert.rejects(db.prepare("UPDATE license_pass_definitions SET share_percentage = 101").bind().run(), /constraint/i);
    } finally { db.close(); }
  });
}
