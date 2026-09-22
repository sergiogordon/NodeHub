import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { createLicenseDirectory } from "../server/license-directory.mjs";
import { createD1LicenseIndexStore } from "../server/storage/d1-license-index-store.mjs";
import { createSqliteD1 } from "../server/storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "../server/storage/migration-fixtures.mjs";

// Controlled provider + real SQLite persistence. This is not a live-provider
// measurement; preserve the profile when comparing revisions.
const profile = { count: 5005, pageSize: 100, providerMs: 80, persistenceMs: 10, pollMs: 1500, runs: 3 };
const owner = { subjectId: "benchmark", walletAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
const rows = Array.from({ length: profile.count }, (_, i) => ({
  id: `0x${i.toString(16).padStart(40, "0")}`, alias: `License ${String(i).padStart(5, "0")}`,
  isLeased: i % 2 === 0, isBound: i % 3 === 0, flagged: false, totalCount: profile.count,
}));
const results = [];
const protocol = process.argv.includes("--progress") ? "progress" : "snapshot";
for (let run = 0; run < profile.runs; run++) {
  const sqlite = createSqliteD1();
  sqlite.exec(readMigrationSql());
  const metrics = { providerReads: 0, providerMs: 0, persistenceMs: 0, writtenBytes: 0, statements: 0, polls: 0, payloadBytes: 0 };
  const measureDirectWrite = async statement => {
    if (!/^(INSERT|UPDATE|DELETE)/.test(statement.__sql)) return;
    const started = performance.now();
    await delay(profile.persistenceMs);
    metrics.statements++;
    metrics.writtenBytes += Buffer.byteLength(JSON.stringify(statement.__params));
    metrics.persistenceMs += performance.now() - started;
  };
  const wrap = statement => ({ ...statement,
    bind: (...args) => wrap(statement.bind(...args)),
    first: async () => { await measureDirectWrite(statement); return statement.first(); },
    run: async () => { await measureDirectWrite(statement); return statement.run(); },
  });
  const db = { ...sqlite, prepare: sql => wrap(sqlite.prepare(sql)), async batch(statements) {
    const started = performance.now();
    const writes = statements.filter(statement => !statement.__sql.startsWith("SELECT"));
    if (writes.length) await delay(profile.persistenceMs);
    metrics.statements += writes.length;
    metrics.writtenBytes += writes.reduce((sum, statement) => sum + Buffer.byteLength(JSON.stringify(statement.__params)), 0);
    const result = await sqlite.batch(statements);
    if (writes.length) metrics.persistenceMs += performance.now() - started;
    return result;
  } };
  const provider = async (value) => {
    const started = performance.now();
    metrics.providerReads++;
    await delay(profile.providerMs);
    metrics.providerMs += performance.now() - started;
    return value;
  };
  const store = createD1LicenseIndexStore({ db });
  const directory = createLicenseDirectory({
    store, log: () => {},
    readPage: (_session, { offset, pageSize }) => provider(rows.slice(offset, offset + Math.min(pageSize, profile.pageSize))),
    readMembership: () => provider(rows.map(({ id, alias, isLeased, isBound }) => ({ id, alias, isLeased, isBound }))),
    readGroups: () => provider([]),
    projectLicense: (row, identity) => ({ ...row, ...identity }),
  });
  const pending = new Set();
  const background = work => {
    const task = Promise.resolve(work).then(() => store.flush());
    pending.add(task);
    task.finally(() => pending.delete(task));
  };
  const started = performance.now();
  let snapshot = await directory.snapshot(owner, new URLSearchParams(), { background });
  await store.flush();
  const firstCatalogMs = performance.now() - started;
  metrics.payloadBytes += Buffer.byteLength(JSON.stringify(snapshot));
  let pollDelay = protocol === "progress" ? 0 : profile.pollMs;
  for (let attempt = 0; snapshot.coverage.detailsComplete === false || snapshot.coverage.indexing; attempt++) {
    if (attempt >= 40) throw new Error("Index did not finish within poll budget");
    await delay(pollDelay);
    metrics.polls++;
    if (protocol === "progress") {
      const progress = await directory.progress(owner, new URLSearchParams(), { background });
      await store.flush();
      metrics.payloadBytes += Buffer.byteLength(JSON.stringify(progress));
      if (progress.phase === "indexing") {
        pollDelay = progress.pollAfterMs;
        continue;
      }
    }
    snapshot = await directory.snapshot(owner, new URLSearchParams(), { background });
    await store.flush();
    metrics.payloadBytes += Buffer.byteLength(JSON.stringify(snapshot));
  }
  await Promise.all(pending);
  const completeMs = performance.now() - started;
  const queryStarted = performance.now();
  const found = await directory.search(owner, new URLSearchParams({ q: "License 04459" }));
  const warmQueryMs = performance.now() - queryStarted;
  if (found.licenses.length !== 1 || snapshot.licenses.length !== profile.count) throw new Error("Incorrect coverage");
  results.push({ firstCatalogMs, completeMs, warmQueryMs, ...metrics });
  sqlite.close();
}
console.log(JSON.stringify({ profile, protocol, results }, null, 2));
