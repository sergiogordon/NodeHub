import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";
import { PASS_MIGRATION, assertPassLedgerPreserved, assertPassMigrationInventory, assertPassMigrationDigest, passRowsDigest, assertPassApplyPrerequisites, assertZeroCounts, assertPassSchemaObjects } from "./license-pass-schema.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { runLicensePassFreezeAcceptance } from "./license-pass-freeze-acceptance.mjs";
const migrations = readMigrations();
// Synthetic ledger fixtures reconstructed from the read-only Cloudflare audit.
// Its retained production summary says canonical migrations through 0024 are
// present except proposed 0016; it does not preserve every earlier row by
// name, so 0001–0005, 0008–0014, and 0017–0018 below are inferred from the
// canonical source sequence. The release runner re-reads the live inventory
// and verifies every prerequisite before it can apply anything.
const productionLedger = [
  "0001_init.sql", "0002_fleet_scan_jobs.sql", "0003_account_foreign_keys.sql",
  "0004_license_index.sql", "0005_license_index_chunk_ceiling.sql", "0006_license_pass.sql",
  "0007_license_pass_operations.sql", "0008_support_brain.sql", "0009_support_decision_safety.sql",
  "0010_message_scans.sql", "0011_dashboard_layouts.sql", "0011_license_index_coordination.sql",
  "0012_reward_review_automation.sql", "0013_automation_message_cursor.sql",
  "0014_correct_incomplete_message_scans.sql", "0015_license_pass_token_lookup.sql",
  "0017_support_runs.sql", "0018_support_ai_settings.sql", "0019_messaging_outbox.sql",
  "0020_luna_knowledge.sql", "0021_luna_guides.sql", "0022_google_vision_reservations.sql",
  "0023_broadcast_community.sql", "0024_community_delivery_reservations.sql",
];
const betaPrivateLedger = [
  "0025_account_acceptance.sql", "0026_beta_workflow_tests.sql", "0027_account_acceptance_action.sql",
  "0029_owner_beta_schedules.sql", "0030_owner_beta_testing.sql", "0031_message_draft_batches.sql",
  "0032_owner_beta_community_tickets.sql", "0033_owner_beta_ocr_receipts.sql", "0034_owner_beta_context_consent.sql",
];
test("reconstructed ledgers isolate 0016 and report 0025 wallet inventory as a separate follow-on migration", () => {
  for (const ledger of [productionLedger, [...productionLedger, ...betaPrivateLedger]]) {
    assert.equal(ledger.includes(PASS_MIGRATION), false);
    assert.equal(ledger.includes("0028_owner_beta_executor_cutover.sql"), false);
    assert.ok(ledger.includes("0019_messaging_outbox.sql"));
    assert.ok(ledger.includes("0024_community_delivery_reservations.sql"));
    const inventory = assertPassMigrationInventory(ledger.map(name => ({ name })), migrations);
    assert.equal(inventory.applied, false);
    const betaSource = migrations.some(row => row.name === "0025_account_acceptance.sql");
    const privatePending = !betaSource ? [] : ledger.length === productionLedger.length
      ? ["0025_account_acceptance.sql", "0026_beta_workflow_tests.sql", "0027_account_acceptance_action.sql", "0028_owner_beta_executor_cutover.sql", "0029_owner_beta_schedules.sql", "0030_owner_beta_testing.sql", "0031_message_draft_batches.sql", "0033_owner_beta_ocr_receipts.sql"]
      : ["0028_owner_beta_executor_cutover.sql"];
    const expectedUnrelated = [...privatePending, "0025_wallet_scoped_license_pass_inventory.sql", "0026_license_pass_reservation_license_lookup.sql", "0026_ulo_reply_automation.sql", "0027_grok_broadcast_automation.sql", "0028_grok_broadcast_scale.sql", "0029_grok_broadcast_mass_audience_cache.sql", "0030_ulo_reply_manual_grok.sql", "0037_lease_extension_actions.sql", "0038_integration_tokens.sql", "0039_early_match_inventory.sql", "0040_license_pass_live_bound.sql", "0041_grok_broadcast_delivery_recovery.sql", "0042_subscription_cancel_at_period_end.sql", "0043_stripe_checkout_reservations.sql", "0044_grok_hmac_replay_guard.sql", "0045_wallet_auth_security.sql", "0046_ai_run_reservations.sql", "0047_stripe_live_checkout_reservations.sql", "0048_grok_broadcast_mass_send.sql", "0049_license_pass_ready_leases.sql", "0050_grok_lease_extend.sql", "0051_license_pass_ready_create_cooldown.sql", "0052_license_pass_ready_operations.sql", "0053_license_pass_bulk_operations.sql", "0054_provider_session_refresh_lock.sql", "0055_license_pass_revocations.sql", "0056_license_pass_create_hardening.sql", "0057_license_pass_safe_revoke.sql", "0058_operator_revoke.sql", "0059_license_pass_reconcile_scheduler.sql", "0060_license_pass_reissue.sql", "0061_license_pass_admin_terms.sql", "0062_license_pass_bulk_item_ledger.sql", "0063_grok_stale_lease_revoke.sql", "0064_grok_bulk_stale_lease_report.sql", "0065_license_pass_widget_overlap.sql", "0066_agent.sql", "0067_agent_lease_review.sql", "0068_community_workflows.sql", "0069_community_phase5.sql"];
    assert.deepEqual(inventory.unrelatedPending, expectedUnrelated, "private pending SQL is reported but never enters the isolated 0016 directory");
    const applied = assertPassMigrationInventory([...ledger, PASS_MIGRATION].map(name => ({ name })), migrations);
    assert.equal(applied.applied, true);
    assert.deepEqual(applied.unrelatedPending, expectedUnrelated);
  }
  const unexpected = assertPassMigrationInventory(productionLedger.map(name => ({ name })), migrations.concat({ name: "0035_unreviewed.sql", sql: "-- synthetic" }));
  assert.deepEqual(unexpected.unrelatedPending, [...assertPassMigrationInventory(productionLedger.map(name => ({ name })), migrations).unrelatedPending, "0035_unreviewed.sql"]);
  assert.throws(() => assertPassMigrationInventory(productionLedger.slice(1).map(name => ({ name })), migrations), /PREREQUISITE/);
  assert.throws(() => assertPassMigrationInventory([...productionLedger, { name: "0016_other.sql" }].map(name => typeof name === "string" ? { name } : name), migrations), /PREREQUISITE/);
});
test("SQL changes, missing drain receipts and missing recovery bookmarks refuse apply", () => {
  const sql = readFileSync(new URL(`../docs/release-migrations/${PASS_MIGRATION}`, import.meta.url), "utf8"); assertPassMigrationDigest(sql);
  assert.throws(() => assertPassMigrationDigest(sql + "\n"), /HASH_MISMATCH/);
  const nowMs = Date.parse("2026-10-03T12:00:00Z");
  const receipt = { nowMs, freezeVerifiedAt: "2026-10-03T11:50:00Z", recoveryBookmark: "synthetic-bookmark" }; assertPassApplyPrerequisites(receipt);
  for (const bad of [{ freezeVerifiedAt: undefined }, { freezeVerifiedAt: "2026-10-03T11:51:00Z" }, { freezeVerifiedAt: "2026-10-02T11:49:00Z" }, { recoveryBookmark: "" }]) assert.throws(() => assertPassApplyPrerequisites({ ...receipt, ...bad }));
});
test("preservation digest ignores new columns/order but detects old code/terms/history changes", () => {
  const rows = [{ id: "a", code: "encrypted-fixture-a", state: "issued" }, { id: "b", code: null, state: "reserved" }], columns = ["id", "code", "state"];
  const digest = passRowsDigest(rows, columns);
  assert.equal(passRowsDigest([...rows].reverse().map(row => ({ ...row, widget_id: "added" })), columns), digest);
  assert.notEqual(passRowsDigest([{ ...rows[0], code: "changed" }, rows[1]], columns), digest);
  for (const bad of [[], [{ n: 1 }], [{ n: null }], [{ n: 0 }, { n: 0 }], [{}]]) assert.throws(() => assertZeroCounts(bad));
  assertZeroCounts([{ n: 0 }]);
});
test("staging gate checks repeated writes and fails if a single route escapes the freeze", async () => {
  for (const [includeMultipass, escapedPath] of [[false, null], [false, "/api/public/license-pass/claim"], [true, null], [true, "/api/license-pass/passes"]]) {
    const results = [];
    const calls = [];
    await runLicensePassFreezeAcceptance({ includeMultipass, record: (name, ok) => results.push({ name, ok }), call: async (path, options = {}) => {
      calls.push([path, options.method ?? "GET"]);
      if (options.method === "POST") return { status: path === escapedPath ? 200 : 503, json: { error: { code: "LICENSE_PASS_WRITES_FROZEN" } } };
      if (path.endsWith("passes")) return { status: 200, json: { data: { maintenance: { passWritesFrozen: true }, passes: [] } } };
      return path.endsWith("config") ? { status: 200, json: { maintenance: { passWritesFrozen: true } } } : { status: 200 };
    } });
    assert.equal(results.some(result => !result.ok), escapedPath !== null); assert.equal(results.length, includeMultipass ? 15 : 12);
    assert.equal(calls.filter(([path, method]) => path === "/api/license-pass/passes" && method === "POST").length, includeMultipass ? 2 : 0);
  }
});
test("real SQLite schema must match the pinned table and all four indexes", async t => {
  const db = createSqliteD1(); t.after(() => db.close());
  // This assertion is pinned to the original 0016 table/index contract. The
  // additive 0025 migration is tested separately by the wallet-scoped store
  // integration tests and must not rewrite this legacy schema expectation.
  db.exec(migrations.filter(row => !row.name.startsWith("0025_") && !row.name.startsWith("0040_") && !row.name.startsWith("0049_") && !row.name.startsWith("0051_") && !row.name.startsWith("0052_") && !row.name.startsWith("0053_") && !row.name.startsWith("0056_") && !row.name.startsWith("0059_license_pass_reconcile_scheduler") && !row.name.startsWith("0060_") && !row.name.startsWith("0061_") && !row.name.startsWith("0062_") && !row.name.startsWith("0065_")).map(row => row.sql).join("\n"));
  if (!migrations.some(row => row.name === PASS_MIGRATION)) db.exec(readFileSync(new URL(`../docs/release-migrations/${PASS_MIGRATION}`, import.meta.url), "utf8"));
  const rows = (await db.prepare("SELECT name, sql FROM sqlite_master WHERE name IN ('license_pass_definitions','license_pass_definitions_widget','license_pass_definitions_token','license_pass_pool_by_pass','license_pass_reservations_budget')").all()).results;
  assertPassSchemaObjects(rows);
  assert.throws(() => assertPassSchemaObjects(rows.slice(1)), /OBJECT_MISMATCH/);
  assert.throws(() => assertPassSchemaObjects(rows.map((row, index) => index ? row : { ...row, sql: row.sql.replace("STRICT", "") })), /OBJECT_MISMATCH/);
});

test("scoped apply preserves every existing ledger row including beta private entries", () => {
  const before = [...productionLedger, ...betaPrivateLedger].map((name, index) => ({ id: index + 1, name, applied_at: "synthetic-time" }));
  const after = [...before, { id: before.length + 1, name: PASS_MIGRATION, applied_at: "synthetic-later" }];
  assertPassLedgerPreserved(before, after);
  assert.throws(() => assertPassLedgerPreserved(before, after.filter(row => !row.name.startsWith("0034_"))), /LEDGER_CHANGED/);
  assert.throws(() => assertPassLedgerPreserved(before, after.map((row, index) => index ? row : { ...row, applied_at: "changed" })), /LEDGER_CHANGED/);
  assert.throws(() => assertPassLedgerPreserved(before, after.concat({ id: 99, name: "0028_unapproved.sql" })), /LEDGER_CHANGED/);
});

test("hosted schema workflow is inspect-only and local receipt is emitted after postflight", () => {
  const workflow = readFileSync(new URL("../.github/workflows/license-pass-schema.yml", import.meta.url), "utf8");
  assert.match(workflow, /PASS_SCHEMA_OPERATION: inspect/);
  assert.doesNotMatch(workflow, /inputs\.operation|options: \[inspect, apply\]/);
  const runner = readFileSync(new URL("./license-pass-schema.mjs", import.meta.url), "utf8");
  assert.ok(runner.indexOf("assertReceiptOutputAvailable(process.env.PASS_SCHEMA_RECEIPT_OUTPUT)") < runner.indexOf('wrangler(config, ["migrations", "apply"'));
  assert.ok(runner.indexOf("writeLocalApplyReceipt(process.env.PASS_SCHEMA_RECEIPT_OUTPUT") > runner.indexOf("assertImported(q); assertPreserved(q, before); checkIntegrity(q); await assertFreeze(target)"));
});

test("secret-bearing License Pass schema workflow uses trusted main and a protected environment", () => {
  const workflow = readFileSync(new URL("../.github/workflows/license-pass-schema.yml", import.meta.url), "utf8");
  const checkout = workflow.match(/- uses: actions\/checkout@[a-f0-9]+\n[ ]{8}with:\n([\s\S]*?)(?=\n[ ]{6}- )/)?.[1] ?? "";
  assert.match(workflow, /^[ ]{4}if: github\.ref == 'refs\/heads\/main'$/m);
  assert.match(workflow, /^[ ]{4}environment: license-pass-schema$/m);
  assert.match(checkout, /^\s+ref: main$/m);
  assert.doesNotMatch(checkout, /inputs\.expected_head/);
  assert.match(workflow, /Pin reviewed target source[\s\S]*?test "\$\(git rev-parse HEAD\)" = "\$EXPECTED_HEAD"/);
  assert.doesNotMatch(workflow, /GITHUB_SHA/);
});
