import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * A walked prefix is rows on screen, not an account.
 *
 * The walk paints the account's first pages while the durable index is still
 * being built, so these are the rules that keep the Licenses page honest in the
 * meantime: the prefix reads as a build in progress with the walked count against
 * the provider's own total, no other count on the page may be read as the
 * account's, and neither a durable build's progress nor a durable outage may
 * erase rows the walk has already folded.
 *
 * These two modules import one another with extensionless TypeScript specifiers,
 * which Node's own type-stripping loader cannot resolve, so they are bundled the
 * way the app is built - with React kept external - and the real functions are
 * exercised from the bundle.
 */
const bundle = await build({
  stdin: {
    contents: "export { countLicenseInventory, mergeInventoryWalkPrefixSnapshot } from './lib/license-inventory-batch';\nexport { licenseInventoryProgressLabel, licenseInventoryStatus, mergeLicenseInventoryRead } from './lib/license-directory-search';",
    loader: "ts",
    resolveDir: fileURLToPath(new URL("../src", import.meta.url)),
  },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { countLicenseInventory, mergeInventoryWalkPrefixSnapshot, licenseInventoryProgressLabel, licenseInventoryStatus, mergeLicenseInventoryRead } = compiled.exports;

const KEY = "wallet-a:license-inventory";
const TOTAL = 5_005;
const AS_OF = "2026-09-18T12:00:00.000Z";
const PREFIX_ROWS = [
  { id: "license-0", alias: "node 0", isBound: true, isLeased: false, isOnline: true, validationLastSuccessAt: null },
  { id: "license-1", alias: "node 1", isBound: false, isLeased: true, isOnline: false, validationLastSuccessAt: null },
  { id: "license-2", alias: "node 2", isBound: false, isLeased: false, isOnline: false, validationLastSuccessAt: "2026-09-18T10:00:00.000Z" },
];
const EMPTY_COUNTS = { all: 0, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 };

/** The snapshot the walk publishes, folded the way the hook folds it. */
const prefixSnapshot = mergeInventoryWalkPrefixSnapshot(null, {
  source: "upstream",
  licenses: PREFIX_ROWS,
  counts: countLicenseInventory(PREFIX_ROWS),
  identitiesFound: 0,
  coverage: { state: "building", indexedCount: PREFIX_ROWS.length, providerTotal: TOTAL, pageSize: PREFIX_ROWS.length, anchor: "a".repeat(64), fetchedAt: AS_OF, nextOffset: PREFIX_ROWS.length },
});

const resource = (data) => ({ identity: KEY, data, loading: false, error: null, partial: false, missing: [] });
/** What the page shows while the walk runs: a prefix of rows, no completeness. */
const walking = resource(prefixSnapshot);
/** What the durable route answers while its own index builds: progress, no rows. */
const durableBuilding = resource({ ...prefixSnapshot, licenses: [], counts: EMPTY_COUNTS, coverage: { state: "building", indexedCount: 40, providerTotal: TOTAL, indexedAt: null } });
const outage = { identity: KEY, data: null, loading: false, error: "We couldn’t load this section. Refresh to try again.", partial: false, missing: [] };

test("a walked prefix is a build in progress, naming the walked count out of the provider total", () => {
  const status = licenseInventoryStatus(true, walking);
  assert.equal(status.phase, "building");
  assert.notEqual(status.phase, "unavailable");
  assert.equal(status.refreshing, false);
  assert.deepEqual(status.progress, { indexedCount: PREFIX_ROWS.length, providerTotal: TOTAL });
  // The one progress line names the walked count and which records stay visible.
  // A prefix is not a complete snapshot, so it may not say one is on screen.
  const label = licenseInventoryProgressLabel(status.progress, { snapshotOnScreen: false, detailsComplete: true });
  assert.equal(label, "Indexing 3 of 5,005 licenses… The loaded records remain visible while it finishes.");
  assert.doesNotMatch(label, /complete snapshot remains visible/);
});

test("a durable build never erases the rows a walk already painted", () => {
  const merged = mergeLicenseInventoryRead(walking, durableBuilding, KEY);
  // The durable route serves no rows while its index builds, so its progress
  // answer must not blank the walked prefix: the rows keep their own count, which
  // is the honest number of rows the operator can see.
  assert.deepEqual(merged.data.licenses, PREFIX_ROWS);
  assert.equal(merged.data.coverage.state, "building");
  assert.equal(merged.data.coverage.indexedCount, PREFIX_ROWS.length);
  assert.equal(merged.data.providerTotal, TOTAL);

  // A complete answer is the account, and does replace the prefix outright.
  const completeRows = [{ id: "license-0", alias: "node 0" }];
  const complete = resource({
    ...prefixSnapshot,
    licenses: completeRows,
    counts: countLicenseInventory(completeRows),
    coverage: { state: "complete", indexedCount: TOTAL, providerTotal: TOTAL, indexedAt: AS_OF },
    indexedAt: AS_OF,
  });
  const replaced = mergeLicenseInventoryRead(walking, complete, KEY);
  assert.equal(replaced.data.coverage.state, "complete");
  assert.deepEqual(replaced.data.licenses, completeRows);

  // And a prefix never downgrades a complete catalog that is already on screen:
  // the walk behind a whole answer has nothing to add.
  const downgraded = mergeLicenseInventoryRead(complete, walking, KEY);
  assert.equal(downgraded.data.coverage.state, "complete");
  assert.deepEqual(downgraded.data.licenses, completeRows);
});

test("a durable outage keeps walked rows on screen, and a rowless build still stands as a failure", () => {
  // The walk runs beside the durable read, so a spent durable poll budget may not
  // take an honest prefix off the screen: the failure rides along with the rows.
  const kept = mergeLicenseInventoryRead(walking, outage, KEY, { attemptsExhausted: true });
  assert.deepEqual(kept.data.licenses, PREFIX_ROWS);
  assert.equal(kept.data.coverage.state, "building");

  // A durable build that never painted rows still falls back to the failure, so a
  // cold account is not left claiming "building" forever behind an outage.
  const emptyBuild = resource({ ...prefixSnapshot, licenses: [], counts: EMPTY_COUNTS, coverage: { state: "building", indexedCount: 40, providerTotal: TOTAL, indexedAt: null } });
  assert.equal(mergeLicenseInventoryRead(emptyBuild, outage, KEY, { attemptsExhausted: true }).data, null);
  // While another poll is still coming, that rowless build keeps its own progress.
  const carrying = mergeLicenseInventoryRead(emptyBuild, outage, KEY);
  assert.equal(carrying.data.coverage.state, "building");
  assert.equal(carrying.data.licenses.length, 0);
});

test("a transient inventory poll keeps backend refresh progress until the retry budget is exhausted", () => {
  const refreshing = resource({
    ...prefixSnapshot,
    licenses: PREFIX_ROWS,
    counts: countLicenseInventory(PREFIX_ROWS),
    providerTotal: TOTAL,
    indexedAt: AS_OF,
    coverage: {
      state: "complete",
      indexedCount: TOTAL,
      providerTotal: TOTAL,
      indexedAt: AS_OF,
      indexing: { indexedCount: 2_900, providerTotal: TOTAL },
    },
  });

  const retriable = mergeLicenseInventoryRead(refreshing, outage, KEY);
  assert.deepEqual(retriable.data.coverage.indexing, { indexedCount: 2_900, providerTotal: TOTAL });
  assert.equal(licenseInventoryStatus(true, retriable).refreshing, true);

  // Once the bounded poll sequence is exhausted, the marker is removed and the
  // known-good snapshot becomes a terminal refresh failure that the UI can name.
  const terminal = mergeLicenseInventoryRead(refreshing, outage, KEY, { attemptsExhausted: true });
  assert.equal(terminal.data.coverage.indexing, undefined);
  assert.equal(licenseInventoryStatus(true, terminal).refreshing, false);
});
