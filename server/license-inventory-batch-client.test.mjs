import assert from "node:assert/strict";
import { test } from "node:test";
import {
  LICENSE_INVENTORY_BATCH_CONCURRENCY,
  countLicenseInventory,
  createLicenseInventoryScan,
  mergeInventoryWalkPrefixSnapshot,
  mergeInventoryWalkSnapshot,
  parseLicenseInventoryBatch,
  walkLicenseInventoryBatches,
} from "../src/lib/license-inventory-batch.ts";
import { getLicenseInventorySnapshot } from "../src/lib/bff-client.ts";

const AS_OF = "2026-09-18T12:00:00.000Z";
const ANCHOR = "0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9";
const PAGE_SIZE = 5;
const licenseId = (index) => "license-" + String(index).padStart(4, "0");

/**
 * One batch of a synthetic account, in exactly the shape the route publishes it.
 * Every field the walker folds is a parameter, so a test can break one rule at a
 * time instead of hand-writing a payload per case.
 */
function batchFor(offset, options = {}) {
  const {
    total = 25,
    pageSize = PAGE_SIZE,
    rows = total,
    identities = null,
    anchor = ANCHOR,
    asOf = AS_OF,
    kind = "license-inventory-batch",
    basis = "licenses.list-page-walk",
    state = null,
    extra = [],
  } = options;
  const licenses = [];
  for (let index = offset; index < Math.min(offset + pageSize, rows); index += 1) {
    licenses.push({
      id: licenseId(index),
      alias: "node " + index,
      isOnline: index % 4 === 0,
      validationLastSuccessAt: index % 7 === 0 ? "2026-09-18T10:00:00.000Z" : null,
    });
  }
  licenses.push(...extra);
  const indexedCount = offset + licenses.length;
  const complete = state === null ? indexedCount === total : state === "complete";
  return {
    source: "upstream",
    kind,
    licenses,
    identities,
    coverage: {
      state: complete ? "complete" : "building",
      basis,
      fetchedAt: asOf,
      offset,
      nextOffset: complete ? null : indexedCount,
      indexedCount,
      pageSize,
      providerTotal: total,
      anchor,
    },
  };
}

/**
 * A batch route over a synthetic account, with the walk's concurrency made
 * observable: every read is recorded and counted while it is in flight, so a test
 * can tell a concurrent walk from a sequential one.
 */
function fakeRoute(options = {}) {
  const { total = 25, pageSize = PAGE_SIZE, rows = total, opening = {}, serve = null } = options;
  const calls = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const readBatch = async (query) => {
    const offset = query === null ? 0 : Number(query.get("offset"));
    calls.push(query === null ? null : Object.fromEntries(query));
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    // A tick of real time, so pages requested together are actually together.
    await new Promise(resolve => setTimeout(resolve, 0));
    inFlight -= 1;
    if (serve) return serve({ offset, index: calls.length, query, calls });
    return batchFor(offset, { total, pageSize, rows, ...(query === null ? opening : {}) });
  };
  return {
    calls,
    readBatch,
    get maxInFlight() {
      return maxInFlight;
    },
  };
}

const expectedIds = (total = 25) => Array.from({ length: total }, (_, index) => licenseId(index));

test("a batched account is walked to its own last page before its catalog is published", async () => {
  const route = fakeRoute();
  const walk = await walkLicenseInventoryBatches({ readBatch: route.readBatch });
  // Twenty-five rows at five per page is five pages, and the head request is the
  // one that carries no cursor.
  assert.equal(route.calls.length, 5);
  assert.equal(route.calls[0], null);
  assert.deepEqual(route.calls[1], { offset: "5", providerTotal: "25", pageSize: "5", anchor: ANCHOR, asOf: AS_OF });
  assert.deepEqual(walk.coverage, { state: "complete", indexedCount: 25, providerTotal: 25, pageSize: PAGE_SIZE, anchor: ANCHOR, fetchedAt: AS_OF });
  assert.deepEqual(walk.licenses.map(row => row.id), expectedIds());
  assert.deepEqual(walk.counts, countLicenseInventory(walk.licenses));
  assert.equal(walk.identitiesFound, 0);
});

test("the walk requests its pages concurrently and folds them in offset order", async () => {
  const total = 120;
  const route = fakeRoute({
    total,
    serve: async ({ offset }) => {
      // Lower offsets answer last, so a walker that folded pages as they arrived
      // would publish the account backwards.
      await new Promise(resolve => setTimeout(resolve, Math.max(0, 40 - offset)));
      return batchFor(offset, { total });
    },
  });
  const walk = await walkLicenseInventoryBatches({ readBatch: route.readBatch });
  assert.equal(walk.licenses.length, total);
  assert.deepEqual(walk.licenses.map(row => row.id), expectedIds(total));
  // A head read plus waves of ten, ten, and three pages: the walk is concurrent,
  // and the page count is the account's, not one request per row.
  assert.equal(route.calls.length, 24);
  assert.equal(route.maxInFlight, LICENSE_INVENTORY_BATCH_CONCURRENCY);
});

test("a repeated page, a duplicated row, or a drifted batch stops the walk", async () => {
  // The route answers a cursor with the head page again.
  const repeated = fakeRoute({ serve: () => batchFor(0) });
  await assert.rejects(walkLicenseInventoryBatches({ readBatch: repeated.readBatch, concurrency: 2 }), { code: "LICENSE_INVENTORY_BATCH_INVALID", status: 502 });
  // Two requests were already in flight when the repeat was folded, and then none.
  assert.equal(repeated.calls.length, 3);

  // A page repeats a row an earlier page already reported.
  const duplicated = fakeRoute({
    serve: ({ index }) => {
      if (index === 1) return batchFor(0);
      const page = batchFor(PAGE_SIZE);
      page.licenses[page.licenses.length - 1] = { id: licenseId(0) };
      return page;
    },
  });
  await assert.rejects(walkLicenseInventoryBatches({ readBatch: duplicated.readBatch, concurrency: 1 }), { code: "LICENSE_INVENTORY_BATCH_INVALID", status: 502 });
  assert.equal(duplicated.calls.length, 2);

  // A batch bound to a different head than the walk's own anchor.
  const drifted = fakeRoute({ serve: ({ index }) => (index === 1 ? batchFor(0) : batchFor(PAGE_SIZE, { anchor: "b".repeat(64) })) });
  await assert.rejects(walkLicenseInventoryBatches({ readBatch: drifted.readBatch, concurrency: 1 }), { code: "LICENSE_INVENTORY_BATCH_INVALID", status: 502 });
  assert.equal(drifted.calls.length, 2);
});

test("a route that fails mid-walk is propagated instead of being papered over", async () => {
  const route = fakeRoute({
    serve: ({ index }) => {
      if (index === 1) return batchFor(0);
      const error = new Error("session ended");
      error.code = "SESSION_REQUIRED";
      error.status = 401;
      throw error;
    },
  });
  await assert.rejects(walkLicenseInventoryBatches({ readBatch: route.readBatch, concurrency: 1 }), { code: "SESSION_REQUIRED", status: 401 });
});

test("an aborted account switch stops the walk before the next page", async () => {
  const controller = new AbortController();
  const route = fakeRoute({
    serve: ({ index }) => {
      if (index === 1) controller.abort();
      return batchFor(index === 1 ? 0 : PAGE_SIZE);
    },
  });
  await assert.rejects(
    walkLicenseInventoryBatches({ readBatch: route.readBatch, signal: controller.signal }),
    error => error.name === "AbortError",
  );
  // The switch happened while the head read was in flight, so no page request
  // was issued after it.
  assert.equal(route.calls.length, 1);
});

test("the walk's single deadline stops it without spending another request", async () => {
  const route = fakeRoute();
  await assert.rejects(walkLicenseInventoryBatches({ readBatch: route.readBatch, deadlineMs: 0 }), { code: "LICENSE_INVENTORY_BATCH_TIMEOUT", status: 504 });
  assert.equal(route.calls.length, 0);
});

test("a walk that would stop making progress is capped instead of looping", async () => {
  const route = fakeRoute();
  await assert.rejects(walkLicenseInventoryBatches({ readBatch: route.readBatch, maxBatches: 3 }), { code: "LICENSE_INVENTORY_BATCH_TOO_LARGE", status: 504 });
  // The ceiling was already reached, so only the head read was spent.
  assert.equal(route.calls.length, 1);
});

test("a partial walk has no catalog to publish", async () => {
  const scan = createLicenseInventoryScan();
  assert.equal(scan.progress, null);
  assert.equal(scan.finish(), null);
  assert.equal(scan.accept(parseLicenseInventoryBatch(batchFor(0))), true);
  assert.equal(scan.rows, PAGE_SIZE);
  assert.deepEqual(scan.progress, { state: "building", nextOffset: PAGE_SIZE, pageSize: PAGE_SIZE, providerTotal: 25, anchor: ANCHOR, fetchedAt: AS_OF });
  assert.equal(scan.finish(), null);
  // A refused batch is final, so the caller cannot keep walking after it.
  assert.equal(scan.accept(parseLicenseInventoryBatch(batchFor(0))), false);
  assert.equal(scan.accept(parseLicenseInventoryBatch(batchFor(PAGE_SIZE))), false);
  assert.equal(scan.finish(), null);
});

test("the scan's prefix is the walk's own head, and a page that would leave a hole is refused", () => {
  const scan = createLicenseInventoryScan();
  assert.equal(scan.prefix(), null);
  assert.equal(scan.accept(parseLicenseInventoryBatch(batchFor(0))), true);
  const head = scan.prefix();
  assert.deepEqual(head.licenses.map(row => row.id), expectedIds(PAGE_SIZE));
  assert.deepEqual(head.coverage, { state: "building", indexedCount: PAGE_SIZE, providerTotal: 25, pageSize: PAGE_SIZE, anchor: ANCHOR, fetchedAt: AS_OF, nextOffset: PAGE_SIZE });
  assert.equal(scan.accept(parseLicenseInventoryBatch(batchFor(PAGE_SIZE))), true);
  const twoPages = scan.prefix();
  // The prefix grew by exactly the page after it: contiguous, in offset order.
  assert.deepEqual(twoPages.licenses.map(row => row.id), expectedIds(2 * PAGE_SIZE));
  assert.equal(twoPages.coverage.nextOffset, 2 * PAGE_SIZE);
  // A page that skips an offset is refused, so a prefix with a gap cannot exist.
  assert.equal(scan.accept(parseLicenseInventoryBatch(batchFor(3 * PAGE_SIZE))), false);
  assert.deepEqual(scan.prefix(), twoPages);
});

test("a walk prefix folds into a building snapshot the Licenses page validates", async () => {
  const route = fakeRoute();
  let head = null;
  await walkLicenseInventoryBatches({ readBatch: route.readBatch, onPrefix: prefix => { head ??= prefix; } });
  assert.ok(head);
  const snapshot = mergeInventoryWalkPrefixSnapshot(null, head);
  // The rows are real; the index is not. Nothing in the shape may be read as a
  // completed catalog: the coverage is `building` and every timestamp is null.
  assert.equal(snapshot.coverage.state, "building");
  assert.equal(snapshot.coverage.indexedAt, null);
  assert.equal(snapshot.indexedAt, null);
  assert.equal(snapshot.coverage.indexedCount, PAGE_SIZE);
  assert.equal(snapshot.coverage.providerTotal, 25);
  assert.equal(snapshot.providerTotal, 25);
  assert.equal(snapshot.licenses.length, PAGE_SIZE);
  assert.notEqual(snapshot.licenses.length, snapshot.providerTotal);
  assert.deepEqual(snapshot.licenses.map(row => row.id), expectedIds(PAGE_SIZE));
  assert.deepEqual(snapshot.counts, countLicenseInventory(head.licenses));
  // The companions the walk never reads are not invented; with nothing on screen
  // yet they stay empty, exactly as the completed walk's merge leaves them.
  assert.equal(snapshot.summary, null);
  assert.deepEqual(snapshot.groups, []);
  assert.equal(snapshot.activationCredits, null);

  // The shared reader's validator is the contract the page consumes, so the merged
  // prefix is handed to the real read path rather than asserted by hand.
  const envelope = { version: 1, route: "/api/licenses/inventory", state: "ok", sources: [{ id: "licenses.list", state: "ok" }], data: snapshot };
  const read = await getLicenseInventorySnapshot(false, async () => ({ ok: true, status: 200, json: async () => envelope }));
  assert.equal(read.state, "ok");
  assert.equal(read.data.coverage.state, "building");
  assert.equal(read.data.licenses.length, PAGE_SIZE);

  // A snapshot already on screen keeps its account summary, provider groups and
  // credit total while the prefix replaces only the rows.
  const previous = {
    ...snapshot,
    summary: { totalLicensesCount: 25, activeLicensesCount: 1, leasedLicensesCount: 1, boundLicensesCount: 1, recentlyValidLicensesCount: 1 },
    groups: [{ id: "group-1", name: "Fleet" }],
    activationCredits: 7,
  };
  const carried = mergeInventoryWalkPrefixSnapshot(previous, head);
  assert.deepEqual(carried.summary, previous.summary);
  assert.deepEqual(carried.groups, previous.groups);
  assert.equal(carried.activationCredits, 7);
  assert.equal(carried.coverage.state, "building");
  assert.equal(carried.indexedAt, null);
});

test("the opening batch's identity overlay is applied to every row of the walk", async () => {
  const total = 10;
  const identities = Array.from({ length: total }, (_, index) => ({ id: licenseId(index), isBound: index % 3 === 0, isLeased: index % 2 === 0 }));
  const route = fakeRoute({ total, opening: { identities } });
  const walk = await walkLicenseInventoryBatches({ readBatch: route.readBatch });
  assert.equal(walk.identitiesFound, total);
  for (const [index, row] of walk.licenses.entries()) {
    assert.equal(row.isBound, index % 3 === 0);
    assert.equal(row.isLeased, index % 2 === 0);
  }
  // The counts are the overlaid rows' counts, not the list page's silence.
  assert.equal(walk.counts.bound, 4);
  assert.equal(walk.counts.leased, 5);

  // A row the overlay does not name keeps exactly what the page said.
  const partial = fakeRoute({ total, opening: { identities: [{ id: licenseId(0), isBound: true, isLeased: true }] } });
  const narrowed = await walkLicenseInventoryBatches({ readBatch: partial.readBatch });
  assert.equal(narrowed.identitiesFound, 1);
  assert.equal(narrowed.licenses[0].isBound, true);
  assert.equal(narrowed.licenses[0].isLeased, true);
  assert.equal(narrowed.licenses[1].isBound, undefined);
});

test("a batch that breaks any rule of the walk is refused, not repaired", () => {
  const head = batchFor(0);
  const broken = [
    batchFor(0, { kind: "allocation-batch" }),
    batchFor(0, { basis: "completedAt-utc-day" }),
    batchFor(0, { anchor: "not-a-digest" }),
    batchFor(0, { asOf: "yesterday" }),
    // A completion claim that stops short of the provider's own total.
    batchFor(0, { state: "complete" }),
    batchFor(PAGE_SIZE, { state: "complete" }),
    // More rows than the page it was read at.
    batchFor(0, { extra: [{ id: licenseId(98) }, { id: licenseId(99) }] }),
    { ...head, licenses: null },
    { ...head, licenses: [{ alias: "no id at all" }] },
    // A page tree starts at a multiple of its own size.
    { ...head, coverage: { ...head.coverage, offset: 1 } },
    { ...head, coverage: { ...head.coverage, indexedCount: 99 } },
    // A building batch has to advance the walk.
    { ...head, coverage: { ...head.coverage, nextOffset: 4 } },
    { ...head, coverage: { ...head.coverage, pageSize: 3 } },
    { ...head, coverage: { ...head.coverage, providerTotal: 0 } },
    { ...head, identities: [{ id: licenseId(0) }, { id: licenseId(0) }] },
    { ...head, identitiesError: "not a code" },
  ];
  for (const payload of broken) assert.equal(parseLicenseInventoryBatch(payload), null);
  // The payload the route actually publishes is accepted, so the list above is
  // the walk's rules and not a reader that refuses everything.
  assert.ok(parseLicenseInventoryBatch(head));
  assert.ok(parseLicenseInventoryBatch(batchFor(20)));
});

test("progress reports carry counts and no rows, so a progress line cannot show a partial catalog", async () => {
  const route = fakeRoute();
  const reports = [];
  const walk = await walkLicenseInventoryBatches({ readBatch: route.readBatch, onProgress: report => reports.push(report) });
  // One report per wave: the walk names its own progress, and no report carries
  // rows a caller could render as a catalog. Rows travel through `onPrefix`,
  // which never claims completeness; this counts-only report is the copy vehicle.
  assert.deepEqual(reports, [
    { state: "building", indexedCount: PAGE_SIZE, providerTotal: 25, pageSize: PAGE_SIZE },
    { state: "complete", indexedCount: 25, providerTotal: 25, pageSize: PAGE_SIZE },
  ]);
  assert.equal("licenses" in reports[0], false);
  assert.equal("anchor" in reports[0], false);
  assert.equal(walk.licenses.length, 25);
});

test("a walk publishes its contiguous prefix as soon as it folds, and never a completion claim", async () => {
  const route = fakeRoute();
  const prefixes = [];
  let callsWhenTheHeadLanded = null;
  const walk = await walkLicenseInventoryBatches({
    readBatch: route.readBatch,
    onPrefix: prefix => {
      prefixes.push(prefix);
      if (callsWhenTheHeadLanded === null) callsWhenTheHeadLanded = route.calls.length;
    },
  });
  // The head paints on its own request, so a fresh load shows rows after one wave
  // rather than waiting for the whole account. The second wave's pages follow one
  // at a time, each strictly longer than the last, and the page that completes the
  // walk is published by `finish` rather than as a prefix - so no prefix ever
  // holds the whole account.
  assert.equal(callsWhenTheHeadLanded, 1);
  assert.deepEqual(prefixes.map(prefix => prefix.coverage.indexedCount), [PAGE_SIZE, 10, 15, 20]);
  for (const prefix of prefixes) {
    // Every emission is the walk's own head in the walk's own order - a prefix of
    // the completed catalog, never a gap, a repeat, or a reshuffle - and every one
    // of them says `building`, because a prefix is progress and not a catalog.
    assert.equal(prefix.coverage.state, "building");
    assert.equal(prefix.coverage.nextOffset, prefix.coverage.indexedCount);
    assert.equal(prefix.coverage.providerTotal, 25);
    assert.deepEqual(prefix.licenses, walk.licenses.slice(0, prefix.licenses.length));
    assert.deepEqual(prefix.counts, countLicenseInventory(prefix.licenses));
  }
  // The last prefix stops one page short of the account and still does not claim
  // to be one: only the resolved walk is a catalog, and it carries the whole set.
  assert.deepEqual(prefixes.at(-1).licenses, walk.licenses.slice(0, 20));
  assert.equal(prefixes.at(-1).coverage.state, "building");
  assert.equal(walk.coverage.state, "complete");
  assert.equal(walk.licenses.length, 25);
});

test("a walk that fails, stalls, or is aborted publishes nothing past its honest prefix", async () => {
  // A page bound to a different head stops the walk after the pages that were
  // honestly folded.
  const drifted = fakeRoute({
    serve: ({ index }) => {
      if (index === 1) return batchFor(0);
      if (index === 2) return batchFor(PAGE_SIZE);
      return batchFor(2 * PAGE_SIZE, { anchor: "b".repeat(64) });
    },
  });
  const driftedPrefixes = [];
  await assert.rejects(
    walkLicenseInventoryBatches({ readBatch: drifted.readBatch, concurrency: 1, onPrefix: prefix => driftedPrefixes.push(prefix) }),
    { code: "LICENSE_INVENTORY_BATCH_INVALID", status: 502 },
  );
  assert.deepEqual(driftedPrefixes.map(prefix => prefix.coverage.indexedCount), [PAGE_SIZE, 2 * PAGE_SIZE]);
  assert.equal(driftedPrefixes.at(-1).coverage.state, "building");

  // A page that repeats a row is refused before it can be published, so the
  // prefix stops where the walk was still one single pass.
  const duplicated = fakeRoute({
    serve: ({ index }) => {
      if (index === 1) return batchFor(0);
      const page = batchFor(PAGE_SIZE);
      page.licenses[page.licenses.length - 1] = { id: licenseId(0) };
      return page;
    },
  });
  const duplicatedPrefixes = [];
  await assert.rejects(
    walkLicenseInventoryBatches({ readBatch: duplicated.readBatch, concurrency: 1, onPrefix: prefix => duplicatedPrefixes.push(prefix) }),
    { code: "LICENSE_INVENTORY_BATCH_INVALID", status: 502 },
  );
  assert.deepEqual(duplicatedPrefixes.map(prefix => prefix.coverage.indexedCount), [PAGE_SIZE]);

  // An account switch mid-walk keeps the prefix it had folded and issues no
  // further page.
  const controller = new AbortController();
  const aborted = fakeRoute({
    serve: async ({ index }) => {
      if (index === 1) return batchFor(0);
      if (index === 2) return batchFor(PAGE_SIZE);
      controller.abort();
      throw new DOMException("Aborted", "AbortError");
    },
  });
  const abortedPrefixes = [];
  await assert.rejects(
    walkLicenseInventoryBatches({ readBatch: aborted.readBatch, signal: controller.signal, concurrency: 1, onPrefix: prefix => abortedPrefixes.push(prefix) }),
    error => error.name === "AbortError",
  );
  assert.deepEqual(abortedPrefixes.map(prefix => prefix.coverage.indexedCount), [PAGE_SIZE, 2 * PAGE_SIZE]);
  assert.equal(abortedPrefixes.at(-1).coverage.state, "building");
});

test("a completed walk folds into the snapshot the Licenses page validates", async () => {
  const route = fakeRoute();
  const walk = await walkLicenseInventoryBatches({ readBatch: route.readBatch });

  // With nothing on screen yet, the merge answers the rows and their facet counts
  // and leaves the companions the walk never reads explicitly empty rather than
  // inventing a summary, a group list, or a credit total.
  const bare = mergeInventoryWalkSnapshot(null, walk);
  assert.equal(bare.source, walk.source);
  assert.equal(bare.coverage.state, "complete");
  assert.equal(bare.coverage.detailsComplete, true);
  assert.equal(bare.coverage.indexedCount, 25);
  assert.equal(bare.coverage.providerTotal, 25);
  assert.equal(bare.coverage.indexedAt, AS_OF);
  assert.equal(bare.providerTotal, 25);
  assert.equal(bare.indexedAt, AS_OF);
  assert.equal(bare.fetchedAt, AS_OF);
  assert.equal(bare.licenses.length, 25);
  assert.deepEqual(bare.counts, countLicenseInventory(walk.licenses));
  assert.deepEqual(bare.groups, []);
  assert.equal(bare.summary, null);
  assert.equal(bare.activationCredits, null);

  // The shared reader's validator is the contract the page consumes, so the
  // merged snapshot is handed to the real read path rather than asserted by hand
  // against the fields the validator is known to check.
  const envelope = { version: 1, route: "/api/licenses/inventory", state: "ok", sources: [{ id: "licenses.list", state: "ok" }], data: bare };
  const read = await getLicenseInventorySnapshot(false, async () => ({ ok: true, status: 200, json: async () => envelope }));
  assert.equal(read.state, "ok");
  assert.equal(read.data.licenses.length, 25);

  // A snapshot already on screen keeps its account summary, provider groups and
  // credit total, so a walk that answers first does not blank metadata the page
  // already had.
  const previous = {
    ...bare,
    summary: { totalLicensesCount: 25, activeLicensesCount: 1, leasedLicensesCount: 1, boundLicensesCount: 1, recentlyValidLicensesCount: 1 },
    groups: [{ id: "group-1", name: "Fleet" }],
    activationCredits: 7,
  };
  const carried = mergeInventoryWalkSnapshot(previous, walk);
  assert.deepEqual(carried.summary, previous.summary);
  assert.deepEqual(carried.groups, previous.groups);
  assert.equal(carried.activationCredits, 7);
  assert.equal(carried.coverage.state, "complete");
});
