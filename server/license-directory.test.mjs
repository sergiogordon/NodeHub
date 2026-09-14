import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { createLicenseDirectory, parseLicenseDirectoryGroupsQuery, parseLicenseDirectoryQuery } from "./license-directory.mjs";

const ownerA = { subjectId: "subject-a", walletAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const ownerB = { subjectId: "subject-b", walletAddress: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" };

function makeRows(prefix, count = 5_005) {
  return Array.from({ length: count }, (_, index) => ({
    id: `0x${index.toString(16).padStart(40, "0")}`,
    alias: index === 4_459 ? `${prefix}-Serg-work` : `${prefix}-node-${index.toString().padStart(4, "0")}`,
    nodeId: `${prefix}-node-id-${index}`,
    deviceName: index % 2 ? "Pixel 8" : "Galaxy A10",
    isLeased: index % 2 === 0,
    isBound: index % 3 === 0,
    flagged: index % 97 === 0,
    totalCount: count,
  }));
}

function directoryFor(datasets, calls = []) {
  const rowsFor = session => session.subjectId === ownerA.subjectId ? datasets.a : datasets.b;
  return {
    calls,
    directory: createLicenseDirectory({
      readPage: async (session, { offset, pageSize }) => {
        calls.push({ subjectId: session.subjectId, offset, pageSize });
        const rows = rowsFor(session);
        return rows.slice(offset, offset + pageSize);
      },
      readMembership: async session => rowsFor(session).map(({ id, alias, isLeased, isBound }) => ({ id, alias, isLeased, isBound })),
      readGroups: async session => Array.from({ length: 250 }, (_, index) => ({ id: `${session.subjectId}-group-${index}`, name: `${session.subjectId} Group ${index}`, licenseCount: index + 1 })),
      projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias, nodeId: row.nodeId, deviceName: row.deviceName, isLeased: identity?.isLeased ?? row.isLeased, isBound: identity?.isBound ?? row.isBound, flagged: row.flagged }),
    }),
  };
}

test("full-inventory indexing covers 5,005 licenses with bounded provider pagination", async () => {
  const calls = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls);
  const result = await directory.search(ownerA, new URLSearchParams({ q: "116b", page: "1", pageSize: "100" }));
  assert.equal(result.coverage.state, "complete");
  assert.equal(result.coverage.indexedCount, 5_005);
  assert.equal(result.coverage.providerTotal, 5_005);
  assert.equal(result.pagination.totalCount, 1);
  assert.equal(result.licenses[0].alias, "a-Serg-work");
  assert.equal(result.licenses[0].sourcePage, 223);
  const browse = await directory.search(ownerA, new URLSearchParams({ page: "1", pageSize: "100" }));
  assert.equal(browse.pagination.totalCount, 5_005);
  assert.equal(browse.licenses.length, 100);
  assert.deepEqual(browse.counts, { all: 5_005, reporting: 0, leased: 2_503, bound: 1_669, flagged: 52, transit: 0 });
  const leased = await directory.search(ownerA, new URLSearchParams({ status: "leased", page: "1", pageSize: "100" }));
  assert.equal(leased.pagination.totalCount, 2_503);
  assert.equal(leased.counts.all, 5_005);
  assert.ok(leased.licenses.every(license => license.isLeased === true));
  assert.equal(calls.length, 51);
  assert.ok(calls.every(call => call.pageSize === 100));
  assert.ok(calls.some(call => call.offset === 5_000));
});

test("adapts when the provider caps a requested page at the observed 20-row boundary", async () => {
  const rows = makeRows("a");
  const calls = [];
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => {
      calls.push({ offset, pageSize });
      return rows.slice(offset, offset + Math.min(pageSize, 20));
    },
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: (row, identity) => ({ id: row.id, alias: identity?.alias ?? row.alias, isLeased: identity?.isLeased ?? row.isLeased, isBound: identity?.isBound ?? row.isBound, flagged: row.flagged }),
  });
  const result = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(result.coverage.indexedCount, 5_005);
  assert.equal(result.licenses[0].alias, "a-Serg-work");
  assert.equal(calls.length, 251);
  assert.equal(calls[0].pageSize, 100);
  assert.ok(calls.slice(1).every(call => call.pageSize === 20));
  assert.equal(calls.at(-1).offset, 5_000);
});

test("alias search and group browsing use the warmed account index without a second inventory scan", async () => {
  const calls = [];
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") }, calls);
  await directory.search(ownerA, new URLSearchParams({ q: "116b" }));
  const callsAfterBuild = calls.length;
  const aliasResult = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(aliasResult.pagination.totalCount, 1);
  assert.equal(aliasResult.licenses[0].alias, "a-Serg-work");
  const groups = await directory.groups(ownerA);
  assert.equal(groups.groups.length, 250);
  assert.equal(groups.groups.at(-1).name, "subject-a Group 99");
  const filteredGroups = await directory.groups(ownerA, new URLSearchParams({ q: "group-249" }));
  assert.equal(filteredGroups.groups.length, 1);
  assert.equal(calls.length, callsAfterBuild);
});

test("directory cache is account-scoped and rejects client subject selectors", async () => {
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") });
  const mine = await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  const other = await directory.search(ownerB, new URLSearchParams({ q: "Serg-work" }));
  assert.equal(mine.licenses[0].alias, "a-Serg-work");
  assert.equal(other.licenses[0].alias, "b-Serg-work");
  assert.throws(() => parseLicenseDirectoryQuery(new URLSearchParams("q=Serg-work&owner=subject-a")), error => error.code === "LICENSE_DIRECTORY_QUERY_INVALID" && error.status === 400);
  assert.throws(() => parseLicenseDirectoryGroupsQuery(new URLSearchParams("wallet=other")), error => error.code === "LICENSE_DIRECTORY_QUERY_INVALID" && error.status === 400);
});

test("warmed indexed searches stay below the 50 ms p95 lookup budget", async () => {
  const { directory } = directoryFor({ a: makeRows("a"), b: makeRows("b") });
  await directory.search(ownerA, new URLSearchParams({ q: "Serg-work" }));
  const samples = [];
  const queries = ["116b", "Serg-work", "Galaxy", "node-0499", "not-found", "a-node-12"];
  for (let index = 0; index < 240; index += 1) {
    const started = performance.now();
    await directory.search(ownerA, new URLSearchParams({ q: queries[index % queries.length], pageSize: "100" }));
    samples.push(performance.now() - started);
  }
  samples.sort((left, right) => left - right);
  const p95 = samples[Math.floor(samples.length * 0.95)];
  if (process.env.NODEHUB_PERF_REPORT === "1") console.log(JSON.stringify({ benchmark: "license-directory-warmed-search", records: 5_005, samples: samples.length, p95Ms: Number(p95.toFixed(3)) }));
  assert.ok(p95 < 50, `indexed lookup p95 was ${p95.toFixed(2)} ms`);
});

test("a missing provider page never becomes a partial complete index", async () => {
  const rows = makeRows("a");
  const directory = createLicenseDirectory({
    readPage: async (_session, { offset, pageSize }) => offset === 100 ? [] : rows.slice(offset, offset + pageSize),
    readMembership: async () => rows,
    readGroups: async () => [],
    projectLicense: row => ({ id: row.id, alias: row.alias }),
  });
  await assert.rejects(directory.search(ownerA, new URLSearchParams({ q: "Serg-work" })), error => error.code === "LICENSE_DIRECTORY_INCOMPLETE" && error.status === 503);
});
