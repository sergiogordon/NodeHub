/**
 * D1-backed observed earning-history store.
 *
 * Contract: see `./contract.mjs`. This is the Cloudflare counterpart of the
 * encrypted-file adapter in `../earning-license-history.mjs`, and it keeps that
 * adapter's application surface exactly:
 *
 *   record(session, data)  validate one complete fleet scan, replace that UTC
 *                          day's observation, and queue the delta (no I/O)
 *   read(session, days)    the newest observed days inside the window, cloned
 *   hydrate()              load the working set once per isolate
 *   flush()                await the queued D1 writes, and only then accept them
 *
 * Two properties are load-bearing and are why `persist()` and `flush()` are
 * separate:
 *
 *   1. A response is never returned before the write it depends on landed. The
 *      request boundary awaits `flush()` after the handler, so a recycled
 *      isolate cannot answer with a day the database does not have.
 *   2. A failed write is never reported as success. A durable failure rolls the
 *      working set back to the accepted baseline before it is raised, so no
 *      caller can read a day that did not land.
 *
 * Observed history is not derivable. This store writes only what a completed
 * server-side scan saw: a missing day stays missing, and nothing here
 * interpolates a gap, backfills a zero, or turns a provider reward row into a
 * license count. Only a `coverage === "complete"` payload is recordable.
 *
 * The D1 primary key is `(unetwork_subject, wallet_address, observed_date)`,
 * while the application keys one subject's history by the JSON pair
 * `[subjectId, walletAddress]` (see `sessionKey`). The wallet is lowercased on
 * the way in because mixed case would otherwise let a single UTC day hold two
 * rows. The mapping is lossless: a canonical wallet is `0x` plus 40 hex
 * characters and a subject id may contain any printable character, so a
 * delimiter-joined key could collide while a JSON pair cannot.
 *
 * The `earning_history` columns are plaintext by schema, so unlike the session
 * adapter this store encrypts nothing and binds no record identity. The Worker
 * Secret is accepted for wiring parity, but it is not needed to read or write
 * observed counts.
 */
import { isStorageKeyring, parseStorageKey } from "./cloudflare-crypto.mjs";

const DAY_MS = 86_400_000;
const DEFAULT_MAX_SNAPSHOTS = 366;
const MAX_SNAPSHOT_AGE_DAYS = 366;
const STATEMENTS_PER_BATCH = 100;
// The migration's CHECK constraints require `0x` plus 40 hex characters and a
// lowercase wallet. Requiring the canonical shape here keeps a foreign row from
// folding onto another subject's day.
const WALLET_PATTERN = /^0x[0-9a-f]{40}$/;

const EARNING_UPSERT = `INSERT INTO earning_history (unetwork_subject, wallet_address, observed_at, observed_date, total_licenses, last_24h, last_7d, last_30d, created_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(unetwork_subject, wallet_address, observed_date) DO UPDATE SET observed_at = excluded.observed_at, total_licenses = excluded.total_licenses, last_24h = excluded.last_24h, last_7d = excluded.last_7d, last_30d = excluded.last_30d, updated_at = excluded.updated_at`;
const EARNING_DELETE = "DELETE FROM earning_history WHERE unetwork_subject = ? AND wallet_address = ? AND observed_date = ?";
// Age is filtered in SQL as well as in `trim()`, so a long-lived table cannot
// pull rows that are already outside the retention window into memory. Rows in
// ISO-8601 UTC form compare lexicographically in the same order as in time.
const EARNING_SELECT = `SELECT unetwork_subject, wallet_address, observed_at, observed_date, total_licenses, last_24h, last_7d, last_30d FROM earning_history WHERE observed_at >= ? ORDER BY observed_at`;
const EARNING_PURGE = "DELETE FROM earning_history WHERE observed_at < ?";

function invalid() {
  return new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
}

/**
 * The in-memory key for one subject's observed history.
 *
 * It is a JSON pair, not `subject:wallet`: a subject id may contain any
 * printable character, including the separator, so a joined string could fold
 * two identities onto one key and let one caller read another's observations.
 * The key is internal and never persisted — the D1 columns are the durable
 * identity — so its shape is free to be collision-free rather than readable.
 */
function sessionKey(session) {
  if (!session || typeof session.subjectId !== "string" || session.subjectId.length === 0 || typeof session.walletAddress !== "string" || session.walletAddress.length === 0) {
    throw new Error("EARNING_SNAPSHOT_SUBJECT_INVALID");
  }
  return JSON.stringify([session.subjectId, session.walletAddress.toLowerCase()]);
}

function dateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toISOString().slice(0, 10);
}

function count(value, field) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("EARNING_SNAPSHOT_" + field.toUpperCase() + "_INVALID");
  return value;
}

function snapshotFrom(data) {
  if (!data || data.coverage !== "complete") throw new Error("EARNING_SNAPSHOT_INCOMPLETE");
  const observedAt = typeof data.fetchedAt === "string" && Number.isFinite(Date.parse(data.fetchedAt))
    ? new Date(data.fetchedAt).toISOString()
    : null;
  if (!observedAt) throw new Error("EARNING_SNAPSHOT_TIMESTAMP_INVALID");
  const date = dateOnly(observedAt);
  if (!date) throw new Error("EARNING_SNAPSHOT_TIMESTAMP_INVALID");
  return Object.freeze({
    date,
    observedAt,
    totalLicenses: count(data.totalLicenses, "total_licenses"),
    last24h: count(data.last24h, "last24h"),
    last7Days: count(data.last7Days, "last7_days"),
    last30Days: count(data.last30Days, "last30_days"),
  });
}

function clone(rows) {
  return rows.map(row => ({ ...row }));
}

function validateMaxSnapshots(maxSnapshots) {
  if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1 || maxSnapshots > DEFAULT_MAX_SNAPSHOTS) throw new Error("EARNING_SNAPSHOT_LIMIT_INVALID");
}

function persistedSnapshot(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  const observedAt = typeof value.observedAt === "string" && Number.isFinite(Date.parse(value.observedAt)) ? new Date(value.observedAt).toISOString() : null;
  if (!observedAt || value.date !== dateOnly(observedAt)) throw new Error("EARNING_SNAPSHOT_STORAGE_INVALID");
  return Object.freeze({
    date: value.date,
    observedAt,
    totalLicenses: count(value.totalLicenses, "total_licenses"),
    last24h: count(value.last24h, "last24h"),
    last7Days: count(value.last7Days, "last7_days"),
    last30Days: count(value.last30Days, "last30_days"),
  });
}

function nowIso(now) {
  const timestamp = now();
  if (!Number.isFinite(timestamp)) throw invalid();
  return new Date(timestamp).toISOString();
}

function rowsOf(result) {
  if (!result || !Array.isArray(result.results)) throw invalid();
  return result.results;
}

function chunk(statements, size) {
  const chunks = [];
  for (let index = 0; index < statements.length; index += size) chunks.push(statements.slice(index, index + size));
  return chunks;
}

function byObservedAt(a, b) {
  return a.observedAt.localeCompare(b.observedAt);
}

export function createD1EarningLicenseSnapshotStore({ db, storageKey, now = Date.now, maxSnapshots = DEFAULT_MAX_SNAPSHOTS } = {}) {
  if (!db || typeof db !== "object" || typeof db.prepare !== "function" || typeof db.batch !== "function") throw new Error("EARNING_SNAPSHOT_STORAGE_CONFIG_INVALID");
  // Optional, and checked anyway so the same wiring option that feeds the
  // session adapter cannot quietly carry malformed material into this one.
  // Nothing is encrypted here, so the key is never used after it is validated.
  if (storageKey !== undefined && storageKey !== null) {
    const rawKey = typeof storageKey === "string" ? parseStorageKey(storageKey) : storageKey;
    if (!isStorageKeyring(rawKey) && (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== 32)) throw new Error("EARNING_SNAPSHOT_STORAGE_CONFIG_INVALID");
  }
  validateMaxSnapshots(maxSnapshots);

  // The working set the application reads. One key's rows are kept sorted by
  // `observedAt`, which is the order the file adapter returns.
  const bySubject = new Map();
  // The other half of the key mapping: an application key plus the row columns
  // it came from, so `flush()` never has to split the key back apart.
  const identities = new Map();
  // What the adapter believes D1 currently holds. Only a completed batch
  // advances it, so a failed write is visible as "this change did not land".
  let accepted = new Map();
  let pending = null;
  let hydration = null;
  // Rows the last successful hydrate could not read, and rows it had to trim to
  // the per-key bound, so both are reportable without leaking a wallet.
  let unreadable = { rows: 0, truncated: 0 };

  function trim(key) {
    const cutoff = now() - MAX_SNAPSHOT_AGE_DAYS * DAY_MS;
    const retained = (bySubject.get(key) ?? []).filter(row => Date.parse(row.observedAt) >= cutoff);
    if (retained.length) bySubject.set(key, retained);
    else bySubject.delete(key);
    return retained;
  }

  function acceptedRows(key) {
    const entry = accepted.get(key);
    return entry ? [...entry.rows.values()].sort(byObservedAt) : [];
  }

  /**
   * Compute the delta against D1 without touching it. Upserts are the days
   * whose stored value differs, and deletes are the accepted days the working
   * set no longer has, which is how an age prune and the snapshot cap reach the
   * database instead of only this isolate's memory.
   */
  function buildPending() {
    const next = new Map();
    const upserts = [];
    const deletes = [];
    const state = new Map();
    for (const [key, rows] of bySubject) {
      const identity = identities.get(key);
      if (!identity) throw invalid();
      const ordered = [...rows].sort(byObservedAt);
      const dates = new Map();
      for (const row of ordered) dates.set(row.date, row);
      next.set(key, { subjectId: identity.subjectId, walletAddress: identity.walletAddress, rows: dates });
      // What the working set looked like when this delta was computed. A failed
      // flush restores a key only while its current value is still this one.
      state.set(key, JSON.stringify(ordered));
      const previous = accepted.get(key);
      for (const [date, row] of dates) {
        if (!previous || JSON.stringify(previous.rows.get(date)) !== JSON.stringify(row)) {
          upserts.push({ subjectId: identity.subjectId, walletAddress: identity.walletAddress, row });
        }
      }
    }
    for (const [key, entry] of accepted) {
      const nextEntry = next.get(key);
      for (const date of entry.rows.keys()) {
        if (!nextEntry || !nextEntry.rows.has(date)) {
          deletes.push({ subjectId: entry.subjectId, walletAddress: entry.walletAddress, observedDate: date });
        }
      }
    }
    return { upserts, deletes, state, accepted: next };
  }

  function persist() {
    // Raised at the mutation site, not deferred to `flush()`. `pending` and
    // `flush()` are isolate-wide while a request is not, so an error recorded
    // there would be reported by whichever request happened to flush next. The
    // caller (`record`) restores the observation it just wrote, which is what
    // the file adapter does too.
    pending = buildPending();
  }

  function statementsFor(batch) {
    const timestamp = nowIso(now);
    const statements = [];
    for (const record of batch.deletes) {
      statements.push(db.prepare(EARNING_DELETE).bind(record.subjectId, record.walletAddress, record.observedDate));
    }
    for (const record of batch.upserts) {
      const row = record.row;
      // `account_id` is deliberately not written: it stays NULL until the
      // deferred tenant-binding migration, and leaving it out of the update
      // keeps any value another writer set.
      statements.push(db.prepare(EARNING_UPSERT).bind(
        record.subjectId,
        record.walletAddress,
        row.observedAt,
        row.date,
        row.totalLicenses,
        row.last24h,
        row.last7Days,
        row.last30Days,
        timestamp,
        timestamp,
      ));
    }
    return statements;
  }

  /**
   * A durable write that failed must not survive as a local change, or the next
   * reader in this isolate sees a day the database does not have. Each affected
   * key goes back to the accepted baseline, except a key a newer mutation
   * already replaced: that change owns the key now and carries its own delta.
   */
  function rollback(batch) {
    for (const [key, serialized] of batch.state) {
      if (JSON.stringify(bySubject.get(key)) !== serialized) continue;
      const restored = acceptedRows(key);
      if (restored.length) bySubject.set(key, restored);
      else bySubject.delete(key);
    }
  }

  /**
   * Drain every delta that exists, including one a concurrent request queues
   * while this flush is suspended on I/O. `pending` is cleared only after its
   * own write lands, so a failure never discards a newer request's delta.
   */
  async function flush() {
    while (pending) {
      const batch = pending;
      let statements;
      try {
        statements = statementsFor(batch);
      } catch (error) {
        // A record that cannot be turned into a statement must not survive as a
        // local change, exactly as a rejected write must not: the next reader in
        // this isolate would otherwise see a day the database does not have.
        rollback(batch);
        if (pending === batch) pending = null;
        throw error;
      }
      if (statements.length) {
        try {
          // Chunked rather than one unbounded batch: every row is independent
          // and each upsert is idempotent, so a retry re-sends only what is
          // still dirty.
          for (const group of chunk(statements, STATEMENTS_PER_BATCH)) await db.batch(group);
        } catch (error) {
          rollback(batch);
          if (pending === batch) pending = null;
          // The cause is preserved so an operator can tell a constraint failure
          // from a transient outage.
          throw new Error("EARNING_SNAPSHOT_STORAGE_UNAVAILABLE", { cause: error });
        }
      }
      if (pending === batch) pending = null;
      accepted = batch.accepted;
    }
  }

  async function runHydrate() {
    unreadable = { rows: 0, truncated: 0 };
    const timestamp = now();
    if (!Number.isFinite(timestamp) || timestamp <= 0) throw invalid();
    const cutoff = new Date(timestamp - MAX_SNAPSHOT_AGE_DAYS * DAY_MS).toISOString();
    const rows = rowsOf(await db.prepare(EARNING_SELECT).bind(cutoff).all());

    // Built separately and published only after every check passes, so a
    // hydrate that ends up failing leaves no partially loaded working set for
    // the retry to build on.
    const loaded = new Map();
    const loadedIdentities = new Map();
    for (const row of rows) {
      let key;
      let snapshot;
      try {
        // The key columns must rebuild the application key exactly. A wallet
        // that is not canonical lower case would fold two rows onto one day.
        if (!WALLET_PATTERN.test(String(row?.wallet_address ?? ""))) throw invalid();
        key = sessionKey({ subjectId: row.unetwork_subject, walletAddress: row.wallet_address });
        snapshot = persistedSnapshot({
          date: row.observed_date,
          observedAt: row.observed_at,
          totalLicenses: row.total_licenses,
          last24h: row.last_24h,
          last7Days: row.last_7d,
          last30Days: row.last_30d,
        });
      } catch {
        unreadable.rows += 1;
        continue;
      }
      if (loaded.has(key)) loaded.get(key).push(snapshot);
      else loaded.set(key, [snapshot]);
      loadedIdentities.set(key, { subjectId: row.unetwork_subject, walletAddress: row.wallet_address });
    }

    // A table that yields rows but not one readable record is not "this subject
    // has no history": it is a schema or key-shape failure, and reporting an
    // empty history would hide it.
    if (rows.length > 0 && unreadable.rows === rows.length) throw invalid();

    // Days dropped by the per-key bound are removed from D1 here rather than
    // left for a later delta: hydrate rebuilds `accepted` from the same trimmed
    // set, so a delta could never contain them and they would otherwise be
    // re-read, re-trimmed and re-reported on every hydrate.
    const excessRows = [];
    for (const [key, keyRows] of loaded) {
      keyRows.sort(byObservedAt);
      // The per-key bound applies on the way in as well, so a key another
      // writer overran cannot grow this isolate's working set.
      if (keyRows.length > maxSnapshots) {
        const kept = keyRows.slice(-maxSnapshots);
        unreadable.truncated += keyRows.length - kept.length;
        const identity = loadedIdentities.get(key);
        for (const row of keyRows.slice(0, keyRows.length - kept.length)) excessRows.push({ identity, date: row.date });
        loaded.set(key, kept);
      }
    }

    const nextAccepted = new Map();
    bySubject.clear();
    identities.clear();
    for (const [key, keyRows] of loaded) {
      const identity = loadedIdentities.get(key);
      bySubject.set(key, keyRows);
      identities.set(key, identity);
      const dates = new Map();
      for (const row of keyRows) dates.set(row.date, row);
      nextAccepted.set(key, { subjectId: identity.subjectId, walletAddress: identity.walletAddress, rows: dates });
    }
    accepted = nextAccepted;

    if (unreadable.rows > 0 || unreadable.truncated > 0) {
      // A scoped failure, not an isolate-wide outage: unreadable rows are left
      // in the database for investigation and simply excluded here, so one
      // poisoned row cannot take down every other subject's requests. Only the
      // counts are logged, never a subject, wallet, or observed value.
      console.error(JSON.stringify({ event: "earning_history_storage_rows_unreadable", ...unreadable }));
    }

    // Retention cleanup is opportunistic: the read above is already filtered by
    // age, so an aged backlog cannot crowd out live observations.
    try { await db.prepare(EARNING_PURGE).bind(cutoff).run(); } catch { /* cleanup is best-effort */ }

    // Same posture for the per-key bound: the working set is already trimmed and
    // correct with or without this, so a failure here is not a durability
    // problem, and the next hydrate tries again.
    if (excessRows.length) {
      try {
        const statements = excessRows.map((row) => db.prepare(EARNING_DELETE).bind(row.identity.subjectId, row.identity.walletAddress, row.date));
        for (const group of chunk(statements, STATEMENTS_PER_BATCH)) await db.batch(group);
      } catch { /* trimmed rows are retried on the next hydrate */ }
    }
  }

  async function hydrate() {
    if (!hydration) {
      const attempt = runHydrate();
      // A rejected memo must not poison the isolate: the next request retries
      // instead of re-throwing a stale transient D1 error forever.
      hydration = attempt.catch((error) => {
        hydration = null;
        throw error;
      });
    }
    return hydration;
  }

  return Object.freeze({
    record(session, data) {
      const key = sessionKey(session);
      const snapshot = snapshotFrom(data);
      // Exactly the file adapter's write path: replace the same UTC day, sort,
      // then keep the newest `maxSnapshots` rows of this key.
      const rows = trim(key).filter(row => row.date !== snapshot.date);
      rows.push(snapshot);
      rows.sort(byObservedAt);
      const previous = bySubject.get(key);
      const previousIdentity = identities.get(key);
      bySubject.set(key, rows.slice(-maxSnapshots));
      identities.set(key, { subjectId: session.subjectId, walletAddress: session.walletAddress.toLowerCase() });
      try {
        persist();
      } catch (error) {
        // An observation that cannot be encoded must not stay readable in this
        // isolate as if it had been recorded.
        if (previous) bySubject.set(key, previous);
        else bySubject.delete(key);
        if (previousIdentity) identities.set(key, previousIdentity);
        else identities.delete(key);
        throw error;
      }
      return { ...snapshot };
    },
    read(session, days = 30) {
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new Error("EARNING_SNAPSHOT_RANGE_INVALID");
      const key = sessionKey(session);
      // No prune here: the retention window (366 days) is wider than the widest
      // read window (365 days), so aging can never change a read result, and a
      // read must not depend on a write having run.
      const rows = bySubject.get(key) ?? [];
      const current = new Date(now());
      const today = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
      const cutoff = today - (days - 1) * DAY_MS;
      return clone(rows.filter(row => {
        const observed = Date.parse(row.date + "T00:00:00.000Z");
        return observed >= cutoff && observed <= today;
      }));
    },
    hydrate,
    flush,
    unreadable: () => ({ ...unreadable }),
  });
}

export { DEFAULT_MAX_SNAPSHOTS, MAX_SNAPSHOT_AGE_DAYS };
