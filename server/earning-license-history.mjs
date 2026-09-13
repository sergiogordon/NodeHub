const DAY_MS = 86_400_000;
const DEFAULT_MAX_SNAPSHOTS = 366;
const MAX_SNAPSHOT_AGE_DAYS = 366;

function sessionKey(session) {
  if (!session || typeof session.subjectId !== "string" || session.subjectId.length === 0 || typeof session.walletAddress !== "string" || session.walletAddress.length === 0) {
    throw new Error("EARNING_SNAPSHOT_SUBJECT_INVALID");
  }
  return session.subjectId + ":" + session.walletAddress.toLowerCase();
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

/**
 * Keeps only complete, server-observed fleet scans. This is intentionally an
 * ephemeral process-local store until deployment chooses a durable, encrypted
 * subject-scoped database. It never turns provider reward rows into inferred
 * license counts and never exposes the subject key.
 */
export function createEarningLicenseSnapshotStore({ now = Date.now, maxSnapshots = DEFAULT_MAX_SNAPSHOTS } = {}) {
  if (!Number.isSafeInteger(maxSnapshots) || maxSnapshots < 1 || maxSnapshots > DEFAULT_MAX_SNAPSHOTS) throw new Error("EARNING_SNAPSHOT_LIMIT_INVALID");
  const bySubject = new Map();

  function prune(key) {
    const cutoff = now() - MAX_SNAPSHOT_AGE_DAYS * DAY_MS;
    const retained = (bySubject.get(key) ?? []).filter(row => Date.parse(row.observedAt) >= cutoff);
    if (retained.length) bySubject.set(key, retained);
    else bySubject.delete(key);
    return retained;
  }

  return Object.freeze({
    record(session, data) {
      const key = sessionKey(session);
      const snapshot = snapshotFrom(data);
      const rows = prune(key).filter(row => row.date !== snapshot.date);
      rows.push(snapshot);
      rows.sort((a, b) => a.observedAt.localeCompare(b.observedAt));
      bySubject.set(key, rows.slice(-maxSnapshots));
      return { ...snapshot };
    },
    read(session, days = 30) {
      if (!Number.isSafeInteger(days) || days < 1 || days > 365) throw new Error("EARNING_SNAPSHOT_RANGE_INVALID");
      const key = sessionKey(session);
      const rows = prune(key);
      const current = new Date(now());
      const today = Date.UTC(current.getUTCFullYear(), current.getUTCMonth(), current.getUTCDate());
      const cutoff = today - (days - 1) * DAY_MS;
      return clone(rows.filter(row => {
        const timestamp = Date.parse(row.date + "T00:00:00.000Z");
        return timestamp >= cutoff && timestamp <= today;
      }));
    },
  });
}

export { sessionKey as earningSnapshotSessionKey };
