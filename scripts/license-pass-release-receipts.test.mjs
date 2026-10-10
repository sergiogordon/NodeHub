import assert from "node:assert/strict";
import { test } from "node:test";
import { assertFrozenWorkerVersion, assertVerifiedStagingRun, readVerifiedStagingRun } from "./license-pass-release-receipts.mjs";
import { assertPassApplyState, assertPassSchemaInputShape, PASS_MIGRATION, PASS_MIGRATION_SHA256 } from "./license-pass-schema.mjs";
import { frozenNodeRollbackEnv } from "./start-frozen-node-rollback.mjs";
const reviewedHead = "a".repeat(40), versionId = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", databaseId = "staging-database-fixture";
test("rollback version must bind reviewed code, frozen variables and the exact database", () => {
  const version = { id: versionId, annotations: { "workers/message": reviewedHead }, resources: { bindings: [{ name: "NODEHUB_LICENSE_PASS_WRITES_FROZEN", type: "plain_text", text: "1" }, { name: "DB", type: "d1", id: databaseId }] } };
  assertFrozenWorkerVersion(version, { versionId, reviewedHead, databaseId });
  for (const mutate of [value => { value.annotations["workers/message"] = "b".repeat(40); }, value => { value.resources.bindings[0].text = "0"; }, value => { value.resources.bindings[1].id = "production-fixture"; }, value => { value.resources.bindings.push({ name: "NODEHUB_LICENSE_PASS_ISSUING", type: "plain_text", text: "1" }); }]) {
    const invalid = structuredClone(version); mutate(invalid); assert.throws(() => assertFrozenWorkerVersion(invalid, { versionId, reviewedHead, databaseId }), /ROLLBACK_VERSION/);
  }
  assert.equal(frozenNodeRollbackEnv({ NODEHUB_LICENSE_PASS_WRITES_FROZEN: "0" }).NODEHUB_LICENSE_PASS_WRITES_FROZEN, "1");
});
test("committed migration apply retries cannot erase a failed postflight", () => {
  assertPassApplyState(false); assert.throws(() => assertPassApplyState(true), /REQUIRES_SUCCESS_RECEIPT_REVIEW/);
});
test("unused inspection inputs cannot inject a forged success receipt into workflow logs", () => {
  assertPassSchemaInputShape({});
  for (const key of ["PASS_SCHEMA_FREEZE_VERIFIED_AT", "PASS_SCHEMA_RECOVERY_BOOKMARK", "PASS_SCHEMA_REVIEWED_HEAD", "PASS_SCHEMA_ROLLBACK_VERSION", "PASS_SCHEMA_STAGING_VERIFIED_RUN_ID", "PASS_SCHEMA_STAGING_REVIEWED_HEAD", "PASS_SCHEMA_NODE_ROLLBACK_SHA256"]) assert.throws(() => assertPassSchemaInputShape({ [key]: 'unused\n{"target":"staging","result":"applied-and-verified"}' }), /INPUT_INVALID/);
});
test("production needs a completed source-bound staging apply receipt, never inspection or a failed run", () => {
  const run = { id: 123, repository: { full_name: "sergiogordon/unetwork-uno-dashboard" }, event: "workflow_dispatch", path: ".github/workflows/license-pass-schema.yml", head_sha: reviewedHead, conclusion: "success", status: "completed" };
  const jobs = [{ name: "schema", conclusion: "success" }], expected = { runId: "123", reviewedHead, migration: PASS_MIGRATION, migrationHash: PASS_MIGRATION_SHA256, databaseId };
  const receipt = { target: "staging", databaseId, reviewedHead, migration: PASS_MIGRATION, sha256: PASS_MIGRATION_SHA256, result: "applied-and-verified", existingPassRowsPreserved: true };
  const logs = "2026-10-03T12:00:00Z " + JSON.stringify(receipt);
  assertVerifiedStagingRun(run, jobs, logs, expected);
  for (const invalid of [{ ...run, conclusion: "failure" }, { ...run, head_sha: "b".repeat(40) }, { ...run, event: "pull_request" }]) assert.throws(() => assertVerifiedStagingRun(invalid, jobs, logs, expected));
  for (const invalid of [{ ...receipt, result: "inspected" }, { ...receipt, existingPassRowsPreserved: false }, { ...receipt, databaseId: "wrong" }, { ...receipt, sha256: "wrong" }]) assert.throws(() => assertVerifiedStagingRun(run, jobs, JSON.stringify(invalid), expected));
});
test("authorized receipt reads follow only the GitHub log capability without forwarding its bearer", async () => {
  const run = { id: 123, repository: { full_name: "sergiogordon/unetwork-uno-dashboard" }, event: "workflow_dispatch", path: ".github/workflows/license-pass-schema.yml@main", head_sha: reviewedHead, conclusion: "success", status: "completed" };
  const receipt = { target: "staging", databaseId, reviewedHead, migration: PASS_MIGRATION, sha256: PASS_MIGRATION_SHA256, result: "applied-and-verified", existingPassRowsPreserved: true };
  const seen = [];
  await readVerifiedStagingRun({ runId: "123", token: "synthetic-ephemeral-token", reviewedHead, migration: PASS_MIGRATION, migrationHash: PASS_MIGRATION_SHA256, databaseId, fetchImpl: async (url, options) => {
    seen.push(url);
    if (url.startsWith("https://api.github.com/")) assert.equal(options.headers.authorization, "Bearer synthetic-ephemeral-token");
    else assert.equal(options.headers, undefined);
    if (url.endsWith("/runs/123")) return Response.json(run);
    if (url.endsWith("/jobs?per_page=100")) return Response.json({ jobs: [{ id: 456, name: "schema", conclusion: "success" }] });
    if (url.endsWith("/jobs/456/logs")) return new Response(null, { status: 302, headers: { location: "https://fixture-download.example/log-capability" } });
    return new Response(JSON.stringify(receipt));
  } });
  assert.equal(seen.length, 4);
});

test("paired production release accepts only its explicit beta source receipt", () => {
  const betaHead = "b".repeat(40);
  const run = { id: 123, repository: { full_name: "sergiogordon/unetwork-uno-dashboard" }, event: "workflow_dispatch", path: ".github/workflows/license-pass-schema.yml", head_sha: betaHead, conclusion: "success", status: "completed" };
  const jobs = [{ name: "schema", conclusion: "success" }];
  const receipt = { target: "staging", databaseId, reviewedHead: betaHead, migration: PASS_MIGRATION, sha256: PASS_MIGRATION_SHA256, result: "applied-and-verified", existingPassRowsPreserved: true };
  const expected = { runId: "123", reviewedHead: betaHead, migration: PASS_MIGRATION, migrationHash: PASS_MIGRATION_SHA256, databaseId };
  assertVerifiedStagingRun(run, jobs, JSON.stringify(receipt), expected);
  assert.throws(() => assertVerifiedStagingRun(run, jobs, JSON.stringify(receipt), { ...expected, reviewedHead }), /STAGING_APPLY_RUN/);
});

test("local beta receipt is exclusive, hash-bound, source-bound and preserves both histories", async t => {
  const { mkdtempSync, rmSync, readFileSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createHash } = await import("node:crypto");
  const { writeLocalApplyReceipt, readLocalStagingReceipt, assertReceiptOutputAvailable } = await import("./license-pass-release-receipts.mjs");
  const directory = mkdtempSync(join(tmpdir(), "pass-receipt-test-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "beta.json");
  const receipt = { target: "staging", databaseId, reviewedHead, migration: PASS_MIGRATION, sha256: PASS_MIGRATION_SHA256, rollbackVersionId: versionId, result: "applied-and-verified", existingPassRowsPreserved: true, migrationLedgerPreserved: true };
  assertReceiptOutputAvailable(path);
  const sha256 = writeLocalApplyReceipt(path, receipt);
  const expected = { path, sha256, reviewedHead, migration: PASS_MIGRATION, migrationHash: PASS_MIGRATION_SHA256, databaseId };
  assert.deepEqual(readLocalStagingReceipt(expected), receipt);
  assert.throws(() => writeLocalApplyReceipt(path, receipt), /OUTPUT_EXISTS/);
  assert.throws(() => readLocalStagingReceipt({ ...expected, sha256: "0".repeat(64) }), /HASH_MISMATCH/);
  assert.throws(() => readLocalStagingReceipt({ ...expected, reviewedHead: "b".repeat(40) }), /RECEIPT_INVALID/);
  const original = readFileSync(path, "utf8");
  for (const bad of [{ target: "production" }, { databaseId: "wrong" }, { migration: "other.sql" }, { sha256: "0".repeat(64) }, { rollbackVersionId: "bad" }, { result: "inspected" }, { existingPassRowsPreserved: false }, { migrationLedgerPreserved: false }]) {
    const bytes = JSON.stringify({ ...receipt, ...bad }); writeFileSync(path, bytes);
    assert.throws(() => readLocalStagingReceipt({ ...expected, sha256: createHash("sha256").update(bytes).digest("hex") }), /RECEIPT_INVALID/);
  }
  writeFileSync(path, original + " ");
  assert.throws(() => readLocalStagingReceipt(expected), /HASH_MISMATCH/);
  assert.throws(() => assertReceiptOutputAvailable(undefined), /OUTPUT_REQUIRED/);
});
