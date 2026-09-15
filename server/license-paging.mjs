// Both fleet scans page the provider's statistics_license_performance RPC. The
// provider's own Statistics > Licenses table asks for 25 rows per page, so 25
// is the size a scan can always rely on, but a complete scan at 25 rows per
// page costs ceil(fleet / 25) + 2 subrequests, which is past the Workers
// 50-subrequest ceiling for a large fleet. The first read of a scan therefore
// asks for a much larger page and every later read uses whatever that probe
// proved the provider honors, so one scan never mixes page sizes.

import { MAX_PERFORMANCE_PAGE_SIZE } from "./read-contracts.mjs";

export const MIN_PAGE_SIZE = 25;
// The probe size and the request contract's ceiling are the same number on
// purpose: a probe larger than the contract accepts can never reach the
// provider, so it would fall back on every scan and read as a working fix
// while changing nothing.
export const PROBE_PAGE_SIZE = MAX_PERFORMANCE_PAGE_SIZE;
export const MAX_LICENSES = 10000;

const DEFAULT_SOURCE = "statistics.license-performance";

/**
 * Own the page walk for one scan. `readPage(offset, take)` is the existing
 * async seam; the walker decides the `take` so a scan keeps a single page size
 * from its first read to its last. `ownedSize` is the fleet the caller walks,
 * which is what tells a short first page apart from a complete one.
 */
export function createLicensePageWalker({ readPage, ownedSize, source = DEFAULT_SOURCE, probePageSize = PROBE_PAGE_SIZE, minPageSize = MIN_PAGE_SIZE, log = console.log } = {}) {
  if (typeof readPage !== "function") throw new TypeError("LICENSE_PAGE_WALKER_READER_INVALID");
  if (!Number.isSafeInteger(ownedSize) || ownedSize < 0) throw new TypeError("LICENSE_PAGE_WALKER_OWNED_SIZE_INVALID");
  let pageSize = probePageSize;
  let probeHonored = false;
  let probeFellBack = false;
  let probed = false;

  // What a provider honoring the probe must return for this window. A shorter
  // non-empty page is the provider's real cap, so it becomes the scan's size. A
  // longer page, an empty one, or a response that is not a page at all stays at
  // the probe size and is left to the caller's existing coverage check instead
  // of being reshaped into something the caller would accept.
  const adoptProbe = (rows, offset) => {
    if (!Array.isArray(rows)) return;
    const expected = Math.min(probePageSize, ownedSize - offset);
    if (rows.length === expected) {
      pageSize = probePageSize;
      probeHonored = true;
    } else if (rows.length > 0 && rows.length < expected) {
      pageSize = rows.length;
    }
  };

  const readProbe = async offset => {
    try {
      const rows = await readPage(offset, probePageSize);
      adoptProbe(rows, offset);
      return rows;
    } catch (error) {
      // A probe the provider refuses retries once at the observed size. That is
      // the size a small fleet still finishes in one invocation, and the one a
      // fleet too large for the 50-subrequest ceiling was already stuck on, so
      // the retry preserves the previous behaviour rather than adding a failure
      // of its own. The original error is what surfaces when the provider is
      // simply down.
      try {
        const rows = await readPage(offset, minPageSize);
        pageSize = minPageSize;
        probeFellBack = true;
        return rows;
      } catch {
        throw error;
      }
    }
  };

  return {
    get pageSize() { return pageSize; },
    get probeHonored() { return probeHonored; },
    get probeFellBack() { return probeFellBack; },
    // `_take` mirrors the old readPage-shaped call sites; the walker owns the
    // size so a scan never mixes page sizes.
    async read(offset, _take) {
      if (probed) return readPage(offset, pageSize);
      probed = true;
      const rows = await readProbe(offset);
      // One line per scan, naming the decision and nothing account-specific:
      // the fleet's own size is an account value, so it is deliberately not
      // logged even though the walker knows it.
      log(JSON.stringify({ event: "license_scan_pages", source, pageSize, probeHonored, probeFellBack }));
      return rows;
    },
  };
}
