import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import {
  AI_RUN_MIGRATION,
  STRIPE_LIVE_CHECKOUT_MIGRATION,
  assertStripeExpectedHead,
  assertStripeMigrationDefinition,
  assertStripeMigrationInventory,
  parseStripePendingMigrationList,
} from "./stripe-billing-schema.mjs";
import { readMigrations } from "../server/storage/migration-fixtures.mjs";

const workflow = readFileSync(new URL("../.github/workflows/stripe-billing-schema.yml", import.meta.url), "utf8");
const migrationSql = readFileSync(new URL("../migrations/0047_stripe_live_checkout_reservations.sql", import.meta.url), "utf8");

test("Stripe migration workflow uses executable GitHub expressions and an in-script exact-main recheck", () => {
  const expressionStart = "${{";
  assert.equal(workflow.includes("\\" + expressionStart), false);
  assert.ok(workflow.includes("GH_TOKEN: " + expressionStart + " github.token }}"));
  assert.ok(workflow.includes("STRIPE_SCHEMA_EXPECTED_HEAD: " + expressionStart + " inputs.expected_head }}"));
  assert.match(workflow, /node scripts\/stripe-billing-schema\.mjs/);
});

test("Stripe migration source only adds the nullable live-session column", () => {
  assert.equal(assertStripeMigrationDefinition(migrationSql), true);
  assert.throws(
    () => assertStripeMigrationDefinition(migrationSql.replace("ADD COLUMN", "DROP COLUMN")),
    /STRIPE_MIGRATION_DEFINITION_MISMATCH/,
  );
});

test("Stripe migration inventory allows only reviewed 0047 and requires AI ledger 0046", () => {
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
    () => assertStripeMigrationInventory([{}]),
    /STRIPE_MIGRATION_INVENTORY_INVALID/,
  );
});

test("Stripe migration list parser handles pending, empty, and invalid results", () => {
  const pendingOutput = [
    "Migrations to be applied:",
    "┌────────────────────────────────────────────────┐",
    "│ Name                                           │",
    "├────────────────────────────────────────────────┤",
    "│ 0047_stripe_live_checkout_reservations.sql     │",
    "└────────────────────────────────────────────────┘",
  ].join("\n");
  assert.deepEqual(parseStripePendingMigrationList(pendingOutput), [STRIPE_LIVE_CHECKOUT_MIGRATION]);
  assert.deepEqual(parseStripePendingMigrationList("✅ No migrations to apply!"), []);
  assert.throws(
    () => parseStripePendingMigrationList("Wrangler output changed"),
    /STRIPE_MIGRATION_LIST_UNRECOGNIZED/,
  );
  assert.throws(
    () => parseStripePendingMigrationList(
      pendingOutput.replace(STRIPE_LIVE_CHECKOUT_MIGRATION, "9999_unreviewed.sql"),
    ),
    /STRIPE_MIGRATION_LIST_UNRECOGNIZED/,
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
