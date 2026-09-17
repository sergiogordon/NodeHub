import assert from "node:assert/strict";
import { test } from "node:test";
import { licenseDirectoryProgressLabel, licenseDirectoryStatus, mergeLicenseDirectoryRead } from "../src/lib/license-directory-status.ts";

/**
 * The inventory's mapping from a license-directory read to what the page shows.
 *
 * The case that matters is a build in progress: an account-wide index spans more
 * provider pages than one invocation may read, so the route answers with progress
 * for several requests in a row. Production rendered that as "The complete
 * inventory search is unavailable right now." while the build was healthy, which
 * is the mapping this file pins down: `building` is progress, and the unavailable
 * state is only a read that failed with nothing on screen to fall back on.
 */

const KEY = "subject-a:license-directory::1:100:all:all:all:all:0";
const STAMP = "2026-09-15T00:00:00.000Z";
const PAGE_VISIBLE = "The loaded provider page remains visible while it finishes.";
const SNAPSHOT_VISIBLE = "The complete snapshot remains visible while it finishes.";

const building = { identity: KEY, data: { licenses: [], counts: { all: 0 }, pagination: { page: 1 }, coverage: { state: "building", indexedCount: 300, providerTotal: 5_005, indexedAt: null } }, loading: false, error: null, partial: false, missing: [] };
const complete = { identity: KEY, data: { licenses: [{ id: "0x1" }], counts: { all: 5_005 }, pagination: { page: 1, totalCount: 5_005 }, coverage: { state: "complete", indexedCount: 5_005, providerTotal: 5_005, indexedAt: STAMP } }, loading: false, error: null, partial: false, missing: [] };
const failed = { identity: KEY, data: null, loading: false, error: "We couldn’t load this section. Refresh to try again.", partial: false, missing: [] };

test("a build in progress renders as progress, never as the unavailable index", () => {
  const status = licenseDirectoryStatus(true, building);
  assert.equal(status.phase, "building");
  assert.notEqual(status.phase, "unavailable");
  assert.deepEqual(status.progress, { indexedCount: 300, providerTotal: 5_005 });
  assert.equal(licenseDirectoryProgressLabel(status.progress, { snapshotOnScreen: status.refreshing }), `Indexing 300 of 5,005 licenses… ${PAGE_VISIBLE}`);
});

test("progress names the provider total only when the provider reported one", () => {
  const status = licenseDirectoryStatus(true, { ...building, data: { ...building.data, coverage: { state: "building", indexedCount: 40, providerTotal: null, indexedAt: null } } });
  assert.equal(licenseDirectoryProgressLabel(status.progress, { snapshotOnScreen: false }), `Indexing 40 licenses… ${PAGE_VISIBLE}`);
});

test("a poll attempt that fails mid-build keeps the build's own progress on screen", () => {
  const onScreen = mergeLicenseDirectoryRead(null, building, KEY);
  const merged = mergeLicenseDirectoryRead(onScreen, failed, KEY);
  // The failed read is not allowed to blank a build that is still running, so the
  // page keeps reporting progress rather than an outage.
  assert.equal(merged.data.coverage.state, "building");
  assert.equal(merged.data.coverage.indexedCount, 300);
  assert.equal(licenseDirectoryStatus(true, merged).phase, "building");
});

test("a failed poll during a build does not report building forever", () => {
  const onScreen = mergeLicenseDirectoryRead(null, building, KEY);
  // While the bounded sequence still has attempts left, the failure is the
  // transient kind rule 3 exists for and the build keeps reporting progress.
  const stillPolling = mergeLicenseDirectoryRead(onScreen, failed, KEY);
  assert.equal(licenseDirectoryStatus(true, stillPolling).phase, "building");
  // The last attempt is not transient: nothing will poll again, so the carried
  // build is dropped and the read failure is what the operator is told about.
  const exhausted = mergeLicenseDirectoryRead(stillPolling, failed, KEY, { attemptsExhausted: true });
  assert.equal(exhausted.data, null);
  assert.equal(exhausted.error, failed.error);
  const status = licenseDirectoryStatus(true, exhausted);
  assert.equal(status.phase, "unavailable");
  assert.notEqual(status.phase, "building");
});

test("a healthy in-flight build still reports progress on the last attempt of the sequence", () => {
  const onScreen = mergeLicenseDirectoryRead(null, building, KEY);
  // A fresh answer is never discarded by exhaustion, only carried-over data.
  const lastAttempt = mergeLicenseDirectoryRead(onScreen, building, KEY, { attemptsExhausted: true });
  const status = licenseDirectoryStatus(true, lastAttempt);
  assert.equal(status.phase, "building");
  assert.deepEqual(status.progress, { indexedCount: 300, providerTotal: 5_005 });
  assert.equal(licenseDirectoryProgressLabel(status.progress, { snapshotOnScreen: status.refreshing }), `Indexing 300 of 5,005 licenses… ${PAGE_VISIBLE}`);
  // And a build that failed one attempt and answered the next one is progress
  // again, whether or not that next answer was the sequence's last.
  const recovered = mergeLicenseDirectoryRead(mergeLicenseDirectoryRead(onScreen, failed, KEY), building, KEY, { attemptsExhausted: true });
  assert.equal(licenseDirectoryStatus(true, recovered).phase, "building");
});

test("a read that failed with nothing on screen is the one unavailable state", () => {
  assert.equal(licenseDirectoryStatus(true, failed).phase, "unavailable");
  // A directory that is not enabled has no state to report at all.
  assert.equal(licenseDirectoryStatus(false, failed).phase, "idle");
  // And a build in progress outranks a stale error on the same resource.
  assert.equal(licenseDirectoryStatus(true, { ...building, error: failed.error }).phase, "building");
});

test("a newer build behind a complete snapshot keeps the snapshot and reports the build", () => {
  const merged = mergeLicenseDirectoryRead(complete, building, KEY);
  const status = licenseDirectoryStatus(true, merged);
  assert.equal(status.phase, "ready");
  assert.equal(status.refreshing, true);
  assert.deepEqual(status.progress, { indexedCount: 300, providerTotal: 5_005 });
  assert.deepEqual(merged.data.licenses, complete.data.licenses);
  assert.deepEqual(merged.data.pagination, complete.data.pagination);
  assert.equal(licenseDirectoryProgressLabel(status.progress, { snapshotOnScreen: status.refreshing }), `Indexing 300 of 5,005 licenses… ${SNAPSHOT_VISIBLE}`);
});

test("a finished index is ready, and a read still in flight keeps the rows on screen", () => {
  assert.equal(licenseDirectoryStatus(true, complete).phase, "ready");
  assert.equal(licenseDirectoryStatus(true, null).phase, "idle");
  const inFlight = mergeLicenseDirectoryRead(complete, { ...complete, data: null, loading: true }, KEY);
  assert.equal(inFlight.loading, true);
  assert.deepEqual(inFlight.data, complete.data);
  // A read for a different key never inherits another account's rows.
  const other = mergeLicenseDirectoryRead(complete, building, "subject-b:license-directory::1:100:all:all:all:all:0");
  assert.deepEqual(other.data.coverage, building.data.coverage);
});
