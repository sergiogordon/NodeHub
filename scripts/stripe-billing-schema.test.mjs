import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  AI_RUN_MIGRATION,
  STRIPE_LIVE_CHECKOUT_MIGRATION,
  assertStripeExpectedHead,
  assertStripeMigrationInventory,
  assertStripeSchemaState,
} from "./stripe-billing-schema.mjs";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

const workflow = readFileSync(new URL("../.github/workflows/stripe-billing-schema.yml", import.meta.url), "utf8");

test("Stripe migration workflow uses executable GitHub expressions and an in-script exact-main recheck", () => {
  const expressionStart = "${{";
  assert.equal(workflow.includes("\\" + expressionStart), false);
  assert.ok(workflow.includes("GH_TOKEN: " + expressionStart + " github.token }}"));
  assert.ok(workflow.includes("STRIPE_SCHEMA_EXPECTED_HEAD: " + expressionStart + " inputs.expected_head }}"));
  assert.match(workflow, /node scripts\/stripe-billing-schema\.mjs/);
});

const baseColumns = [
  "account_id",
  "plan_id",
  "idempotency_key",
  "stripe_session_id",
  "session_expires_at",
  "expires_at",
  "created_at",
].map(name => ({ name, type: name.endsWith("_at") ? "INTEGER" : "TEXT", notnull: 0 }));
const baseSql = [
  "CREATE TABLE stripe_checkout_reservations (",
  "account_id TEXT, plan_id TEXT, idempotency_key TEXT,",
  "stripe_session_id TEXT CHECK (stripe_session_id IS NULL OR stripe_session_id GLOB 'cs_test_*'),",
  "session_expires_at INTEGER, expires_at INTEGER, created_at INTEGER",
  ") STRICT",
].join("\n");

test("Stripe migration inventory allows only the reviewed 0047 migration and requires the AI ledger", () => {
  const baseline = readMigrations().filter(row => row.name !== STRIPE_LIVE_CHECKOUT_MIGRATION).map(row => ({ name: row.name }));
  assert.deepEqual(assertStripeMigrationInventory(baseline), [STRIPE_LIVE_CHECKOUT_MIGRATION]);
  assert.deepEqual(assertStripeMigrationInventory([...baseline, { name: STRIPE_LIVE_CHECKOUT_MIGRATION }]), []);
  assert.throws(
    () => assertStripeMigrationInventory(baseline.filter(row => row.name !== AI_RUN_MIGRATION)),
    /STRIPE_AI_METER_MIGRATION_REQUIRED/,
  );
  assert.throws(
    () => assertStripeMigrationInventory(baseline.slice(1)),
    /STRIPE_UNREVIEWED_PENDING_MIGRATION/,
  );
  assert.throws(
    () => assertStripeMigrationInventory([...baseline, { name: "0099_remote_only.sql" }]),
    /STRIPE_UNKNOWN_APPLIED_MIGRATION/,
  );
  assert.deepEqual(
    assertStripeMigrationInventory([...baseline].reverse()),
    [STRIPE_LIVE_CHECKOUT_MIGRATION],
    "legacy D1 ledger order is preserved while its applied name set stays within the local prefix",
  );
  assert.throws(
    () => assertStripeMigrationInventory([{}]),
    /STRIPE_MIGRATION_INVENTORY_INVALID/,
  );
});

test("Stripe exact-head guard rejects source and main ref drift before apply", () => {
  const expectedHead = "a".repeat(40);
  assert.equal(assertStripeExpectedHead({ expectedHead, actualHead: expectedHead, mainHead: expectedHead }), expectedHead);
  assert.throws(
    () => assertStripeExpectedHead({ expectedHead, actualHead: "b".repeat(40), mainHead: expectedHead }),
    /STRIPE_SCHEMA_SOURCE_HEAD_MISMATCH/,
  );
  assert.throws(
    () => assertStripeExpectedHead({ expectedHead, actualHead: expectedHead, mainHead: "b".repeat(40) }),
    /STRIPE_SCHEMA_MAIN_HEAD_MISMATCH/,
  );
  assert.throws(
    () => assertStripeExpectedHead({ expectedHead: "invalid", actualHead: "invalid", mainHead: "invalid" }),
    /STRIPE_SCHEMA_EXPECTED_HEAD_INVALID/,
  );
});

test("Stripe schema check accepts the original test-only reservation table before 0047", () => {
  assert.deepEqual(assertStripeSchemaState({
    appliedNames: [AI_RUN_MIGRATION],
    tableSql: baseSql,
    columns: baseColumns,
  }), { migrationApplied: false, liveColumnPresent: false });
});

test("Stripe schema check accepts the nullable live session column after 0047 and retains test constraint", () => {
  const tableSql = baseSql.replace(
    ") STRICT",
    ", stripe_live_session_id TEXT CHECK (stripe_live_session_id IS NULL OR stripe_live_session_id GLOB 'cs_live_*')) STRICT",
  );
  const columns = [...baseColumns, { name: "stripe_live_session_id", type: "TEXT", notnull: 0, dflt_value: null }];
  assert.deepEqual(assertStripeSchemaState({
    appliedNames: [AI_RUN_MIGRATION, STRIPE_LIVE_CHECKOUT_MIGRATION],
    tableSql,
    columns,
  }), { migrationApplied: true, liveColumnPresent: true });
});

test("Stripe schema check rejects migration ledger/schema drift and a widened legacy test column", () => {
  assert.throws(() => assertStripeSchemaState({
    appliedNames: [AI_RUN_MIGRATION, STRIPE_LIVE_CHECKOUT_MIGRATION],
    tableSql: baseSql,
    columns: baseColumns,
  }), /STRIPE_CHECKOUT_MIGRATION_STATE_DIVERGED/);
  assert.throws(() => assertStripeSchemaState({
    appliedNames: [AI_RUN_MIGRATION],
    tableSql: baseSql + ", stripe_live_session_id TEXT",
    columns: [...baseColumns, { name: "stripe_live_session_id", type: "TEXT", notnull: 0 }],
  }), /STRIPE_CHECKOUT_MIGRATION_STATE_DIVERGED/);
  assert.throws(() => assertStripeSchemaState({
    appliedNames: [AI_RUN_MIGRATION],
    tableSql: baseSql.replace("'cs_test_*'", "'cs_*'"),
    columns: baseColumns,
  }), /STRIPE_CHECKOUT_BASE_SCHEMA_MISMATCH/);
  const liveSql = baseSql.replace(
    ") STRICT",
    ", stripe_live_session_id TEXT CHECK (stripe_live_session_id IS NULL OR stripe_live_session_id GLOB 'cs_live_*')) STRICT",
  );
  assert.throws(() => assertStripeSchemaState({
    appliedNames: [AI_RUN_MIGRATION, STRIPE_LIVE_CHECKOUT_MIGRATION],
    tableSql: liveSql,
    columns: [...baseColumns, { name: "stripe_live_session_id", type: "TEXT", notnull: 0, dflt_value: "'cs_live_default'" }],
  }), /STRIPE_LIVE_CHECKOUT_COLUMN_MISMATCH/);
});
