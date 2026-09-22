import type { LicenseDirectorySearch } from "./bff-client";
import type { Resource } from "./resource-state";

/**
 * The account-wide license index has exactly four states from the UI's point of
 * view, and the read path and the inventory both read them from here so the two
 * cannot disagree about what is on screen.
 *
 * `building` is progress, not failure: an index spanning more provider pages than
 * one invocation may read is assembled across several invocations, and every
 * answer it gives in the meantime is honest progress. `unavailable` is reserved
 * for a read that failed with nothing on screen to fall back on.
 */
export type LicenseDirectoryPhase = "idle" | "building" | "ready" | "unavailable";

export type LicenseDirectoryStatus = {
  phase: LicenseDirectoryPhase;
  /** How far the build has got, while it runs or while it refreshes a snapshot. */
  progress: { indexedCount: number; providerTotal: number | null } | null;
  /** A complete snapshot is on screen and a newer index is being built behind it. */
  refreshing: boolean;
};

const IDLE: LicenseDirectoryStatus = Object.freeze({ phase: "idle", progress: null, refreshing: false });

/**
 * The bounded poll budget for one attempt at a build in flight. The read path
 * polls a running build this many times and then stops, so the mapping below can
 * tell an attempt a later poll will follow from the last attempt of the sequence.
 */
export const LICENSE_DIRECTORY_BUILD_MAX_ATTEMPTS = 600;

export function licenseDirectoryStatus(
  enabled: boolean,
  resource: Pick<Resource<LicenseDirectorySearch>, "data" | "error"> | null,
): LicenseDirectoryStatus {
  if (!enabled) return IDLE;
  const coverage = resource?.data?.coverage;
  if (coverage?.state === "complete") {
    const progress = coverage.indexing ?? null;
    return { phase: "ready", progress, refreshing: progress !== null };
  }
  if (coverage?.state === "building") {
    return {
      phase: "building",
      progress: { indexedCount: coverage.indexedCount, providerTotal: coverage.providerTotal },
      refreshing: false,
    };
  }
  // A failed read is an outage only when it left nothing behind it: a build that
  // is still running answers with progress, so it never reaches this branch.
  return resource?.error ? { phase: "unavailable", progress: null, refreshing: false } : IDLE;
}

/**
 * The one line a build in progress shows. It names the records indexed and the
 * provider's own total, so "still building" reads as measured progress rather
 * than as an error, and says which rows are visible while it finishes.
 */
export function licenseDirectoryProgressLabel(
  progress: { indexedCount: number; providerTotal: number | null },
  { snapshotOnScreen }: { snapshotOnScreen: boolean },
): string {
  const total = progress.providerTotal === null ? "" : ` of ${progress.providerTotal.toLocaleString()}`;
  const visible = snapshotOnScreen
    ? "The complete snapshot remains visible while it finishes."
    : "The loaded provider page remains visible while it finishes.";
  return `Indexing ${progress.indexedCount.toLocaleString()}${total} licenses… ${visible}`;
}

/**
 * Fold one read into what is already on screen for the same key.
 *
 * Three rules, and each one keeps a healthy build from being rendered as a
 * failure:
 *
 *   1. A read that is still in flight keeps the table that is already there.
 *   2. A newer build behind a complete snapshot keeps the snapshot's rows,
 *      counts and pagination, and reports the build as progress.
 *   3. A poll attempt that fails while a build is in flight keeps the build's
 *      own progress instead of replacing it with an empty failed read: the build
 *      continues in another isolate, so a transient failure is not the index
 *      being unavailable.
 *
 * Rule 3 holds only while another attempt is still coming. On the last attempt of
 * the bounded sequence (`attemptsExhausted`) no poll remains that could find a
 * healthy answer, so the carried build is not kept: the failed read stands as the
 * failed read it is, and `licenseDirectoryStatus` reports it as unavailable
 * instead of leaving "building" on screen forever behind an outage. A fresh
 * answer is never discarded this way - only the carried-over data is.
 */
export function mergeLicenseDirectoryRead(
  previous: Resource<LicenseDirectorySearch> | null,
  value: Resource<LicenseDirectorySearch>,
  key: string,
  { attemptsExhausted = false }: { attemptsExhausted?: boolean } = {},
): Resource<LicenseDirectorySearch> {
  const carried = previous && previous.identity === key ? previous : null;
  if (value.loading) return carried ? { ...carried, loading: true } : value;
  const before = carried?.data ?? null;
  const next = value.data;
  if (next?.coverage.state === "building" && before?.coverage.state === "complete") {
    return {
      ...value,
      data: {
        ...next,
        licenses: before.licenses,
        counts: before.counts,
        pagination: before.pagination,
        coverage: { ...before.coverage, indexing: { indexedCount: next.coverage.indexedCount, providerTotal: next.coverage.providerTotal } },
      },
    };
  }
  if (!next && value.error && before?.coverage.state === "building") return attemptsExhausted ? value : { ...value, data: before };
  return value;
}
