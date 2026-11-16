import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readMigrations } from "./migration-fixtures.mjs";

test("reissue pool rebuild preserves data and every pool index and trigger", () => {
  const db = new DatabaseSync(":memory:");
  try {
    const migrations = readMigrations();
    db.exec(migrations.filter(row => row.name < "0060_").map(row => row.sql).join("\n"));
    const before = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'license_pass_pool' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name").all();
    assert.equal(before.length, 7);
    db.prepare(`INSERT INTO license_pass_pool (tenant_id, entry_id, license_id, lease_state, state, added_at, updated_at,
      cooldown_until, quarantined_at, quarantine_reason, create_dispatched_at, create_lease_id_hash, create_start_at, create_end_at,
      reconcile_null_reads, reconcile_first_null_at, reconcile_last_read_at, reconcile_next_at)
      VALUES ('tenant', 'entry-001', 'license', 'unknown', 'cooldown', ?, ?, ?, ?, 'UNCERTAIN_CREATE', ?, ?, ?, ?, 2, ?, ?, ?)`)
      .run(...Array(4).fill("2026-01-01T00:00:00.000Z"), "2026-01-01T00:00:00.000Z", "a".repeat(64), ...Array(5).fill("2026-01-01T00:00:00.000Z"));
    db.exec(`INSERT INTO license_pass_operator_revoke_keys (key_hash, target_hash, created_at, result_status, result_json) VALUES ('key', 'target', '2026-01-01T00:00:00.000Z', 'revoked', '{}');
      INSERT INTO license_pass_operator_revoke_audit (audit_id, actor_label, target_type, dry_run, status, started_at) VALUES ('audit', 'operator', 'unknown', 1, 'dry_run', '2026-01-01T00:00:00.000Z')`);
    const rowBefore = db.prepare("SELECT * FROM license_pass_pool").get();
    db.exec(migrations.find(row => row.name.startsWith("0060_")).sql);
    const rowAfter = db.prepare("SELECT * FROM license_pass_pool").get();
    assert.equal(db.prepare("SELECT result_status FROM license_pass_operator_revoke_keys WHERE key_hash = 'key'").get().result_status, "revoked");
    assert.equal(db.prepare("SELECT status FROM license_pass_operator_revoke_audit WHERE audit_id = 'audit'").get().status, "dry_run");
    db.exec("UPDATE license_pass_operator_revoke_keys SET result_status = 'reissued' WHERE key_hash = 'key'; UPDATE license_pass_operator_revoke_audit SET status = 'reissued' WHERE audit_id = 'audit'");
    for (const [key, value] of Object.entries(rowBefore)) assert.equal(rowAfter[key], value, key);
    const after = db.prepare("SELECT type, name, sql FROM sqlite_master WHERE tbl_name = 'license_pass_pool' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name").all();
    assert.deepEqual(after, before);
    assert.throws(() => db.exec("UPDATE license_pass_pool SET state = 'reissuing'"));
    db.exec("UPDATE license_pass_pool SET state = 'reissuing', reissue_id = 'request', reissue_phase = 'acquired', reissue_lock_until = '2026-01-01T00:00:00.000Z', reissue_old_allocation_id = 'reservation'");
    assert.equal(db.prepare("SELECT count(*) AS n FROM license_pass_pool WHERE state = 'available' AND lease_state = 'not_leased'").get().n, 0);
  } finally { db.close(); }
});
