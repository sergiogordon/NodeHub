/**
 * Node fleet operations: filters, ordering, and the coverage summary behind the
 * Nodes workspace.
 *
 * Every value here is derived from rows the provider actually returned. A row
 * with no usable 7-day uptime is *missing*, never zero, and a zero-uptime row is
 * one that returned exactly `0`, so a missing value can never be counted as
 * offline. The same rule holds for rewards: an absent 7-day value is unknown,
 * and a total is only offered when every returned row carried a usable one.
 *
 * The module is pure and deterministic: no argument array is sorted or written
 * in place, identical input produces identical output, and nothing reads the
 * clock, so a caller can memoize on its arguments.
 */

/**
 * The 7-day uptime below which a license is worth a look. It matches the watch
 * level the Insights findings already use, so the Nodes table and the findings
 * list never disagree about which license is unhealthy.
 */
export const NODES_LOW_UPTIME_THRESHOLD = 0.6;

export const NODES_COVERAGE_MODES = ["page", "complete"] as const;
/**
 * `page` summarizes only the rows currently in hand; `complete` is a complete,
 * ownership-checked scan that covers every owned license.
 */
export type NodesCoverageMode = typeof NODES_COVERAGE_MODES[number];

export const NODE_FILTER_IDS = ["all", "needs-review", "flagged", "zero-uptime", "earning", "bound", "leased", "unassigned"] as const;
export type NodeFilter = typeof NODE_FILTER_IDS[number];

export type NodeFilterOption = { id: NodeFilter; label: string };

/** The filter chips in render order, so the table and its counts agree on one list. */
export const NODE_FILTERS: readonly NodeFilterOption[] = Object.freeze([
  { id: "all", label: "All licenses" },
  { id: "needs-review", label: "Needs review" },
  { id: "flagged", label: "Flagged" },
  { id: "zero-uptime", label: "0% uptime" },
  { id: "earning", label: "Earning" },
  { id: "bound", label: "Bound" },
  { id: "leased", label: "Leased" },
  { id: "unassigned", label: "Unassigned" },
]);

export const NODE_SORT_IDS = ["rewards-desc", "rewards24h-desc", "uptime-asc", "uptime-desc", "name-asc", "review-first"] as const;
export type NodeSort = typeof NODE_SORT_IDS[number];

export type NodeSortOption = { id: NodeSort; label: string };

/** The sort choices in render order, with the default first. */
export const NODE_SORTS: readonly NodeSortOption[] = Object.freeze([
  { id: "rewards-desc", label: "Highest 7D rewards" },
  { id: "rewards24h-desc", label: "Highest 24H rewards" },
  { id: "uptime-asc", label: "Lowest uptime" },
  { id: "uptime-desc", label: "Highest uptime" },
  { id: "name-asc", label: "Name (A-Z)" },
  { id: "review-first", label: "Needs review first" },
]);

/**
 * One row of the fleet performance read, narrowed to what the table needs. The
 * fields mirror the provider columns and stay optional, because a column the
 * read omitted has to stay distinguishable from one that returned a value. A
 * row may also arrive from the account-wide index with no license id; such a row
 * still filters and sorts, but it cannot join the license-id review union.
 */
export type NodeRow = {
  licenseId?: string | null;
  nodeId?: string | null;
  alias?: string | null;
  leased?: boolean | null;
  bound?: boolean | null;
  flagged?: boolean | null;
  uptime7d?: number | null;
  ups24hMicros?: number | null;
  ups7dMicros?: number | null;
  ups30dMicros?: number | null;
  upsAllMicros?: number | null;
};

/**
 * How much of the fleet the rows in hand represent. `complete` says the rows
 * are the whole ownership-checked fleet, which is what lets the summary publish
 * a fleet-wide review count; `scanRows` carries a complete scan beside a page.
 */
export type NodesScopeOptions = {
  complete?: boolean;
  scanRows?: NodeRow[] | null;
};

/** A usable provider uptime ratio: the finite 0..1 the read contract allows. */
function uptimeOf(row: NodeRow): number | null {
  const value = row.uptime7d;
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

/** A usable provider reward in micros: a safe non-negative integer. */
function rewardsOf(row: NodeRow): number | null {
  const value = row.ups7dMicros;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function rewards24hOf(row: NodeRow): number | null {
  const value = row.ups24hMicros;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** True when the read returned no usable 7-day uptime. Missing is not zero. */
export function isMissingNodeUptime(row: NodeRow): boolean {
  return uptimeOf(row) === null;
}

/** True only when the read returned exactly `0`. A missing value is not zero. */
export function isZeroNodeUptime(row: NodeRow): boolean {
  return uptimeOf(row) === 0;
}

/** True when a returned 7-day uptime sits below the watch level; an exact zero counts. */
export function isLowNodeUptime(row: NodeRow): boolean {
  const uptime = uptimeOf(row);
  return uptime !== null && uptime < NODES_LOW_UPTIME_THRESHOLD;
}

/** True when the read returned a usable positive 7-day reward. Missing is not earning. */
export function isEarningNodeRow(row: NodeRow): boolean {
  const rewards = rewardsOf(row);
  return rewards !== null && rewards > 0;
}

/** True only when both assignment facts explicitly say the license is free. */
export function isUnassignedNodeRow(row: NodeRow): boolean {
  return row.bound === false && row.leased === false;
}

/**
 * A license needs review when the provider returned one of the verified scan
 * exception signals: flagged, leased without a binding, below-watch uptime, or
 * an exact zero 7-day reward. Missing values never create an exception.
 */
export function isNeedsReview(row: NodeRow): boolean {
  const rewards = rewardsOf(row);
  return row.flagged === true
    || row.leased === true && row.bound === false
    || isLowNodeUptime(row)
    || rewards === 0;
}

const NODE_FILTER_MATCHERS: Record<NodeFilter, (row: NodeRow) => boolean> = {
  all: () => true,
  "needs-review": isNeedsReview,
  flagged: row => row.flagged === true,
  "zero-uptime": isZeroNodeUptime,
  earning: isEarningNodeRow,
  bound: row => row.bound === true,
  leased: row => row.leased === true,
  unassigned: isUnassignedNodeRow,
};

/** An out-of-band filter value fails closed instead of quietly matching everything. */
export function matchesNodeFilter(row: NodeRow, filter: NodeFilter): boolean {
  return NODE_FILTER_MATCHERS[filter]?.(row) ?? false;
}

export type NodesNeedsReviewScope = "page" | "complete-scan";

export type NodesNeedsReviewUnion = {
  /** `complete-scan` only when a complete scan's rows were supplied. */
  scope: NodesNeedsReviewScope;
  /** Review ids from the rows in hand, in input order. */
  pageLicenseIds: string[];
  /** Review ids from the complete scan, in scan order; empty when no scan is loaded. */
  scanLicenseIds: string[];
  /** Every id that needs review, page first then scan, each listed once. */
  licenseIds: string[];
};

function reviewIds(rows: NodeRow[]): string[] {
  return rows.flatMap(row => isNeedsReview(row) && typeof row.licenseId === "string" && row.licenseId ? [row.licenseId] : []);
}

/**
 * The set of licenses that need review across the current page and a complete
 * scan. Joining by license id means a row that is only unhealthy in the scan
 * still reaches the table, and a row that appears in both is listed once. Pass
 * `scanRows` only for a complete, ownership-checked scan.
 */
export function needsReviewUnion(pageRows: NodeRow[], scanRows?: NodeRow[] | null): NodesNeedsReviewUnion {
  const pageLicenseIds = reviewIds(pageRows);
  const scanLicenseIds = scanRows == null ? [] : reviewIds(scanRows);
  const seen = new Set<string>();
  const licenseIds: string[] = [];
  for (const id of [...pageLicenseIds, ...scanLicenseIds]) {
    if (seen.has(id)) continue;
    seen.add(id);
    licenseIds.push(id);
  }
  return { scope: scanRows == null ? "page" : "complete-scan", pageLicenseIds, scanLicenseIds, licenseIds };
}

/**
 * The rows a filter keeps. Every filter but one is a per-row question, so it is
 * answered the same way in every scope. `needs-review` also consults a supplied
 * complete scan: a row whose page read looks healthy but whose scan row carries
 * any verified exception signal is still a license to review.
 */
export function filterNodeRows(rows: NodeRow[], filter: NodeFilter, options: NodesScopeOptions = {}): NodeRow[] {
  if (filter !== "needs-review" || options.scanRows == null) return rows.filter(row => matchesNodeFilter(row, filter));
  const review = new Set(needsReviewUnion(rows, options.scanRows).licenseIds);
  return rows.filter(row => typeof row.licenseId === "string" && row.licenseId ? review.has(row.licenseId) : isNeedsReview(row));
}

/**
 * Rows with a missing value sort last in *both* directions, so an absent value
 * never reads as the smallest or the largest in the table.
 */
function compareNullable(left: number | null, right: number | null, direction: 1 | -1): number {
  if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
  if (left === right) return 0;
  return left < right ? -direction : direction;
}

function idOf(row: NodeRow): string {
  return typeof row.licenseId === "string" ? row.licenseId : "";
}

function compareLicenseId(a: NodeRow, b: NodeRow): number {
  const left = idOf(a);
  const right = idOf(b);
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** The name the table shows: a non-empty alias, else the license id. */
function nameOf(row: NodeRow): string {
  const alias = typeof row.alias === "string" ? row.alias.trim() : "";
  return (alias || idOf(row)).toLowerCase();
}

function compareName(a: NodeRow, b: NodeRow): number {
  const left = nameOf(a);
  const right = nameOf(b);
  if (left === right) return 0;
  // A locale-independent comparison keeps the same rows in the same order
  // everywhere, so the rendered table never depends on the host's ICU data.
  return left < right ? -1 : 1;
}

const NODE_SORT_COMPARATORS: Record<NodeSort, (a: NodeRow, b: NodeRow) => number> = {
  // Review rows first, then the worst uptime of whatever needs the look.
  "review-first": (a, b) => Number(isNeedsReview(b)) - Number(isNeedsReview(a))
    || compareNullable(uptimeOf(a), uptimeOf(b), 1)
    || compareLicenseId(a, b),
  "uptime-asc": (a, b) => compareNullable(uptimeOf(a), uptimeOf(b), 1) || compareLicenseId(a, b),
  "uptime-desc": (a, b) => compareNullable(uptimeOf(a), uptimeOf(b), -1) || compareLicenseId(a, b),
  "rewards-desc": (a, b) => compareNullable(rewardsOf(a), rewardsOf(b), -1) || compareLicenseId(a, b),
  "rewards24h-desc": (a, b) => compareNullable(rewards24hOf(a), rewards24hOf(b), -1) || compareLicenseId(a, b),
  "name-asc": (a, b) => compareName(a, b) || compareLicenseId(a, b),
};

/**
 * A new array ordered by `sort` (default `rewards-desc`). The ordering is total:
 * equal primary values fall back to the license id, and a pair of rows that are
 * still equal keeps its input order, so the same rows always render in the same
 * order. The caller's array is never written in place.
 *
 * Ordering asks nothing about scope, so the scope option is accepted only so the
 * table can call every helper with one argument shape; it never changes the
 * order.
 */
export function sortNodeRows(rows: NodeRow[], sort: NodeSort = NODE_SORT_IDS[0], _options: NodesScopeOptions = {}): NodeRow[] {
  const comparator = NODE_SORT_COMPARATORS[sort] ?? NODE_SORT_COMPARATORS[NODE_SORT_IDS[0]];
  return rows.slice().sort(comparator);
}

export type NodesSummary = {
  /** `complete` only when the rows in hand are the whole fleet, or a scan is supplied. */
  coverage: NodesCoverageMode;
  returnedCount: number;
  /** Rows that returned a usable 7-day uptime. */
  uptimeKnownCount: number;
  /** Rows with no usable 7-day uptime. These are never counted as zero. */
  uptimeMissingCount: number;
  /** Rows whose returned 7-day uptime was exactly `0`. */
  zeroUptimeCount: number;
  /** Rows below the watch level, including the exact zeros. */
  lowUptimeCount: number;
  flaggedCount: number;
  boundCount: number;
  leasedCount: number;
  earningCount: number;
  /** Chip counts keyed by filter id; `null` where the returned rows cannot answer for the fleet. */
  counts: Record<NodeFilter, number | null>;
  /**
   * Verified exception rows: the union with a complete scan when one is
   * supplied. This counts the rows in hand, while `counts["needs-review"]` is
   * the fleet-level version and stays withheld until every license is in hand.
   */
  needsReviewCount: number;
  needsReviewScope: NodesNeedsReviewScope;
  needsReviewLicenseIds: string[];
  /** Mean of the returned 7-day uptimes; null when none was usable. */
  averageUptime: number | null;
  /** Sum of the returned 7-day rewards; null unless every row returned a usable one. */
  totalRewardsMicros: bigint | null;
  /** The three headline counts, named as the scope summary reads them. */
  earning: number;
  flagged: number;
  zeroUptime: number;
};

/**
 * Counts for the rows in hand, plus the needs-review union when a complete scan
 * is supplied. `flaggedCount` and `lowUptimeCount` are independent tallies, so
 * they do not add up to `needsReviewCount`.
 *
 * A review count is a statement about the fleet, so `counts["needs-review"]` is
 * withheld (`null`) unless the rows in hand are the whole fleet or a complete
 * scan is supplied beside them. Every other chip counts the returned rows.
 */
export function summarizeNodeRows(rows: NodeRow[], options: NodesScopeOptions = {}): NodesSummary {
  const scanRows = options.scanRows ?? null;
  const complete = options.complete === true || scanRows != null;
  let uptimeKnownCount = 0;
  let uptimeMissingCount = 0;
  let zeroUptimeCount = 0;
  let lowUptimeCount = 0;
  let flaggedCount = 0;
  let boundCount = 0;
  let leasedCount = 0;
  let unassignedCount = 0;
  let earningCount = 0;
  let uptimeTotal = 0;
  let rewardsTotal = 0n;
  let rewardsComplete = true;
  for (const row of rows) {
    const uptime = uptimeOf(row);
    if (uptime === null) {
      uptimeMissingCount += 1;
    } else {
      uptimeKnownCount += 1;
      uptimeTotal += uptime;
      if (uptime === 0) zeroUptimeCount += 1;
      if (uptime < NODES_LOW_UPTIME_THRESHOLD) lowUptimeCount += 1;
    }
    if (row.flagged === true) flaggedCount += 1;
    if (row.bound === true) boundCount += 1;
    if (row.leased === true) leasedCount += 1;
    if (isUnassignedNodeRow(row)) unassignedCount += 1;
    if (isEarningNodeRow(row)) earningCount += 1;
    const rewards = rewardsOf(row);
    if (rewards === null) rewardsComplete = false;
    else rewardsTotal += BigInt(rewards);
  }
  const union = needsReviewUnion(rows, scanRows);
  return {
    coverage: complete ? "complete" : "page",
    returnedCount: rows.length,
    uptimeKnownCount,
    uptimeMissingCount,
    zeroUptimeCount,
    lowUptimeCount,
    flaggedCount,
    boundCount,
    leasedCount,
    earningCount,
    counts: {
      all: rows.length,
      "needs-review": complete ? union.licenseIds.length : null,
      flagged: flaggedCount,
      "zero-uptime": zeroUptimeCount,
      earning: earningCount,
      bound: boundCount,
      leased: leasedCount,
      unassigned: unassignedCount,
    },
    needsReviewCount: union.licenseIds.length,
    needsReviewScope: complete ? "complete-scan" : union.scope,
    needsReviewLicenseIds: union.licenseIds,
    averageUptime: uptimeKnownCount ? uptimeTotal / uptimeKnownCount : null,
    totalRewardsMicros: rewardsComplete && rows.length ? rewardsTotal : null,
    earning: earningCount,
    flagged: flaggedCount,
    zeroUptime: zeroUptimeCount,
  };
}

export type NodesCoverageScope = {
  mode: NodesCoverageMode;
  /** Rows actually in hand. */
  returnedCount: number;
  /** Licenses a complete scan covered, when it is loaded. */
  totalCount?: number | null;
};

/**
 * The scope label for the table: a whole-fleet claim only when a complete scan
 * is behind it, and an explicit page-only scope otherwise.
 */
export function formatNodesCoverage(scope: NodesCoverageScope): string {
  if (scope.mode !== "complete") return "Current returned page only";
  const total = typeof scope.totalCount === "number" && Number.isSafeInteger(scope.totalCount) && scope.totalCount >= 0
    ? scope.totalCount
    : scope.returnedCount;
  return `Complete scan · ${total.toLocaleString()} licenses`;
}
