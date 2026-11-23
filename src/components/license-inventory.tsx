import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent, type RefObject } from "react";
import { ArrowRight, ChevronDown, ChevronUp, ChevronsUpDown, Download, PackageOpen, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import type { LicenseGroup, LicenseRecord, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc, parseMicros } from "../lib/reward-format";
import { formatRelativeTime, licenseDisplayName, maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { licensePassEligibility } from "../lib/license-pass";
import { formatUptime } from "../lib/uptime-format";
import { LicenseInspector } from "./license-inspector";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { LICENSE_SORT_PRIMARY_DIRECTION, type LicenseDetailSection, type LicenseSortDirection, type LicenseSortKey } from "../lib/navigation";
import { useOperatorContext } from "../lib/operator-context";
import { downloadCsv } from "../lib/csv";
import { licenseInventoryProgressLabel } from "../lib/license-directory-search";
import type { FleetScanResource } from "../lib/fleet-scan-resource";
import { LicenseActionsContextMenu, LicenseActionsToolbar, LicenseActionNotice, isContextMenuKey, licenseActionFacts, licenseActionItems, licenseMenuPositionFromEvent, type LicenseActionId, type LicenseMenuPosition } from "./license-actions-menu";
import { MAX_EVALUATE_LICENSES, LicenseEvaluateError, evaluateLicenses, evaluationErrorMessage, type LicenseEvaluationOutcome } from "../lib/license-evaluate";
import { LicenseGroupError, addLicensesToGroup, groupErrorMessage, listLicenseGroups, type LicenseGroupRef } from "../lib/license-groups";
import { dayRewardsLabel, type LicenseDayState } from "../lib/license-day-rewards";
import { deriveUloMicros, shareLabel, type LicenseDistribution } from "../lib/license-share";

type License = LicenseRecord;
type Performance = StatisticsOverview["licensePerformance"][number];
type StatusFilter = "all" | "reporting" | "available" | "unassigned" | "leased" | "bound" | "flagged" | "transit";
type RewardWindow = "24h" | "7d" | "30d" | "all";
type RewardShareView = "uno" | "ulo" | "both";

export type LicenseInventoryWorkingState = {
  query: string;
  sortBy: LicenseSortKey;
  sortDirection?: LicenseSortDirection;
  selectedIds: string[];
  rewardWindow?: RewardWindow;
  rewardShareView?: RewardShareView;
};

/** What the operator asked the action surface to do, handed to the route owner. */
export type LicenseActionRequest = { action: LicenseActionId; licenseIds: string[] };

export const LICENSE_VIRTUALIZATION_THRESHOLD = 120;
// Virtual rows are fixed height, so each view's height has to fit its tallest
// cell: "Both" stacks three reward lines, the other views at most two.
export const LICENSE_VIRTUAL_ROW_HEIGHT = 58;
export const LICENSE_VIRTUAL_ROW_HEIGHT_BOTH = 72;
const LICENSE_VIRTUAL_OVERSCAN = 8;

/**
 * The complete account catalog one snapshot read returns every projected
 * license plus the directory's summary metadata.
 *
 * The client cache holds this for seven days, so the table treats it as the
 * static half of what it renders and takes only uptime, reward windows, and
 * leased/bound/flagged state from the live overlay.
 * Every field beyond `licenses` stays optional so the snapshot the client
 * wiring produces is assignable to this shape without importing this module.
 */
export type LicenseInventorySnapshotView = {
  licenses: License[];
  groups?: LicenseGroup[] | null;
  summary?: {
    totalLicensesCount?: number | null;
    activeLicensesCount?: number | null;
    leasedLicensesCount?: number | null;
    boundLicensesCount?: number | null;
    recentlyValidLicensesCount?: number | null;
  } | null;
  activationCredits?: number | null;
  groupsError?: string | null;
  providerTotal?: number | null;
  indexedAt?: string | null;
  delivery?: "full" | "prefix" | "unchanged";
  counts?: { reporting?: number | null; leased?: number | null; bound?: number | null; flagged?: number | null; transit?: number | null };
  coverage?: { state?: string | null; detailsComplete?: boolean } | null;
};

export type LicenseInventorySnapshotStatus = {
  phase: "idle" | "building" | "ready" | "unavailable";
  progress: { indexedCount: number; providerTotal: number | null } | null;
  refreshing: boolean;
};

function useInventoryVirtualWindow(viewport: RefObject<HTMLDivElement | null>, count: number, enabled: boolean, viewKey: string, rowHeight: number) {
  const [scroll, setScroll] = useState({ viewKey, top: 0 });
  const scrollTop = scroll.viewKey === viewKey ? scroll.top : 0;
  const [viewportHeight, setViewportHeight] = useState(640);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    // A new query or ordering starts at its first match, without moving the
    // page or stealing focus from the control the operator is using.
    element.scrollTop = 0;
    setScroll({ viewKey, top: 0 });
    if (!enabled) return;
    const measure = () => setViewportHeight(Math.max(320, element.clientHeight || 640));
    const onScroll = () => setScroll({ viewKey, top: element.scrollTop });
    measure();
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [enabled, viewport, viewKey]);
  if (!enabled) return { start: 0, end: count, virtualized: false };
  // The sticky header is about 38px tall and sits above the fixed-height rows.
  const contentTop = Math.max(0, scrollTop - 38);
  const start = Math.min(Math.max(0, count - 1), Math.max(0, Math.floor(contentTop / rowHeight) - LICENSE_VIRTUAL_OVERSCAN));
  const end = Math.min(count, Math.ceil((contentTop + viewportHeight) / rowHeight) + LICENSE_VIRTUAL_OVERSCAN);
  return { start, end, virtualized: true };
}

const normalize = (value: string | null | undefined) => value?.toLocaleLowerCase() ?? "";
function fleetCount(value: number | null | undefined) {
  if (value == null) return { text: "—", title: undefined as string | undefined };
  const exact = value.toLocaleString();
  const text = Math.abs(value) < 1000 ? exact : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
  return { text, title: text === exact ? undefined : `${exact} licenses` };
}
const count = (value: number | null | undefined) => fleetCount(value).text;
// A gated summary metric says why it has no number. An operator cannot tell a
// count that is still indexing from one the provider never returned if both
// render as a dash, so the pending state names itself.
const gatedValue = (ready: boolean, catalogReady: boolean, value: number | null | undefined) => ready ? count(value) : catalogReady ? "Indexing" : "—";
function rewardValue(performance: Performance | undefined, window: RewardWindow): string | number | null {
  if (!performance) return null;
  if (window === "24h") return performance.ups24hMicros;
  if (window === "7d") return performance.ups7dMicros;
  if (window === "30d") return performance.ups30dMicros;
  if (window === "all") return performance.upsAllMicros;
  return null;
}

function displayRewardValue(performance: Performance | undefined, window: RewardWindow) {
  return rewardValue(performance, window);
}

function rewardValues(license: License, performance: Performance | undefined, window: RewardWindow) {
  const uno = displayRewardValue(performance, window);
  const ulo = deriveUloMicros(uno, license.distribution as LicenseDistribution | null | undefined);
  const unoMicros = parseMicros(uno);
  return { uno, ulo, total: unoMicros === null || ulo === null ? null : unoMicros + ulo };
}

function isReporting(license: License) {
  return license.isOnline === true || license.validationLastSuccessAt != null;
}

function statusLabel(license: License, performance: Performance | undefined) {
  if (license.flagged === true) return "Flagged";
  if (performance && (parseMicros(performance.ups24hMicros) ?? 0n) > 0n) return "Earning";
  if (license.isOnline === true) return "Reporting";
  if (license.isLeased === true) return "Leased";
  if (license.inTransit === true) return "In transit";
  if (license.isBound === true) return "Bound";
  // "Unassigned" is a provider-reported fact, not a default. Only a row the
  // provider actually reports as unbound (the same predicate the Unassigned
  // chip counts and filters by) is described that way; a row whose device state
  // was never returned is left as unreported so the reduced status column
  // cannot imply the license is free when the provider said nothing.
  if (license.isBound === false) return "Unassigned";
  return "Not reported";
}

function finiteNumber(value: string | number | null | undefined) {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function timestamp(value: string | null | undefined) {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Missing numbers stay at the end in either direction so a dash never outranks a reported value. */
function compareMissingLast(left: number | null, right: number | null, direction: LicenseSortDirection) {
  if (left == null && right == null) return 0;
  if (left == null) return 1;
  if (right == null) return -1;
  return direction === "asc" ? left - right : right - left;
}

function compareRewardMicrosMissingLast(left: bigint | null, right: bigint | null, direction: LicenseSortDirection) {
  if (left === null && right === null) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  const order = left < right ? -1 : left > right ? 1 : 0;
  return direction === "asc" ? order : -order;
}

function rewardSortValue(license: License, performance: Performance | undefined, rewardWindow: RewardWindow, rewardShareView: RewardShareView) {
  const values = rewardValues(license, performance, rewardWindow);
  if (rewardShareView === "ulo") return values.ulo;
  if (rewardShareView === "both") return values.total;
  return values.uno;
}

function compareLicenses(a: License, b: License, sortBy: LicenseSortKey, sortDirection: LicenseSortDirection, performanceByLicense: Map<string, Performance>, rewardWindow: RewardWindow, rewardShareView: RewardShareView) {
  const performanceA = performanceByLicense.get(a.id);
  const performanceB = performanceByLicense.get(b.id);
  const tie = (a.alias ?? "").localeCompare(b.alias ?? "") || a.id.localeCompare(b.id);
  if (sortBy === "uptime") return compareMissingLast(finiteNumber(performanceA?.uptime7d ?? a.uptime), finiteNumber(performanceB?.uptime7d ?? b.uptime), sortDirection) || tie;
  if (sortBy === "rewards") return compareRewardMicrosMissingLast(parseMicros(rewardSortValue(a, performanceA, rewardWindow, rewardShareView)), parseMicros(rewardSortValue(b, performanceB, rewardWindow, rewardShareView)), sortDirection)
    // A license without a split has no estimate, so its UNO amount orders it.
    || compareRewardMicrosMissingLast(parseMicros(rewardValue(performanceA, rewardWindow)), parseMicros(rewardValue(performanceB, rewardWindow)), sortDirection) || tie;
  if (sortBy === "leaseEnd") return compareMissingLast(timestamp(a.leaseTo), timestamp(b.leaseTo), sortDirection) || tie;
  if (sortBy === "status") {
    const delta = statusLabel(a, performanceA).localeCompare(statusLabel(b, performanceB));
    return (sortDirection === "asc" ? delta : -delta) || tie;
  }
  const delta = (a.alias ?? "").localeCompare(b.alias ?? "") || a.id.localeCompare(b.id);
  return sortDirection === "asc" ? delta : -delta;
}

function rewardSortName(rewardWindow: RewardWindow, rewardShareView: RewardShareView) {
  const period = rewardWindow === "24h" ? "24H" : rewardWindow === "all" ? "all-time" : rewardWindow.toUpperCase();
  if (rewardShareView === "ulo") return `${period} ULO estimate`;
  if (rewardShareView === "both") return `${period} total estimate`;
  return `${period} rewards`;
}

function sortActionLabel(column: LicenseSortKey, rewardWindow: RewardWindow, rewardShareView: RewardShareView, direction: LicenseSortDirection) {
  if (column === "rewards") return direction === "desc" ? `Sort by ${rewardSortName(rewardWindow, rewardShareView)}, highest first` : `Sort by ${rewardSortName(rewardWindow, rewardShareView)}, lowest first`;
  if (column === "uptime") return direction === "desc" ? "Sort by uptime, highest first" : "Sort by uptime, lowest first";
  if (column === "leaseEnd") return direction === "asc" ? "Sort by lease end, soonest first" : "Sort by lease end, latest first";
  if (column === "status") return direction === "asc" ? "Sort by status, A to Z" : "Sort by status, Z to A";
  return direction === "asc" ? "Sort by license, A to Z" : "Sort by license, Z to A";
}

function SortableHeader({ column, label, caption, captionTitle, sortBy, sortDirection, rewardWindow, rewardShareView, onSort }: { column: LicenseSortKey; label: string; caption?: string; captionTitle?: string; sortBy: LicenseSortKey; sortDirection: LicenseSortDirection; rewardWindow: RewardWindow; rewardShareView: RewardShareView; onSort: (column: LicenseSortKey) => void }) {
  const active = sortBy === column;
  const nextDirection = active ? (sortDirection === "asc" ? "desc" : "asc") : LICENSE_SORT_PRIMARY_DIRECTION[column];
  return <div className="license-cell" role="columnheader" aria-label={caption ? `${label} · ${caption}` : undefined} aria-sort={active ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
    <button type="button" className={`license-sort-button${active ? " is-active" : ""}`} aria-label={sortActionLabel(column, rewardWindow, rewardShareView, nextDirection)} onClick={() => onSort(column)}>
      <span>{label}{caption && <small className="license-column-caption" title={captionTitle}>{caption}</small>}</span>
      {active ? (sortDirection === "asc" ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />) : <ChevronsUpDown size={12} aria-hidden="true" />}
    </button>
  </div>;
}

/**
 * A healthy or ordinary state reads as plain text with a small dot. The filled
 * badge is kept for the states an operator has to act on.
 */
function StatusMark({ label }: { label: string }) {
  const tone = statusTone(label);
  if (label === "Flagged" || label === "Unassigned") return <Badge variant={tone}>{label}</Badge>;
  return <span className={`license-status is-${tone}`}><span className="license-status-dot" aria-hidden="true" />{label}</span>;
}

function statusTone(label: string): "success" | "warning" | "info" | "muted" {
  if (label === "Earning" || label === "Reporting" || label === "Bound") return "success";
  if (label === "Flagged") return "warning";
  if (label === "Leased" || label === "In transit") return "info";
  return "muted";
}

/**
 * One line of holder-evaluation result. The holder address itself never reaches
 * the console; the fingerprint is what lets an operator notice that one holder
 * is serving several licenses.
 */
function evaluationStateLabel(outcome: LicenseEvaluationOutcome) {
  if (outcome.state === "rate_limited") return "Rate limited · two checks per license per day";
  if (outcome.state === "skipped") return "Skipped · not leased and bound";
  if (outcome.state === "unavailable") return "Holder not reported";
  if (outcome.onProxy === true) return outcome.holderFingerprint ? `On a proxy · holder ${outcome.holderFingerprint}` : "On a proxy";
  if (outcome.onProxy === false) return outcome.holderFingerprint ? `Direct · holder ${outcome.holderFingerprint}` : "Direct";
  return "Holder reported without a proxy flag";
}

function FilterChip({ active, label, count: value, disabled = false, pending = false, onClick }: { active: boolean; label: string; count: number | null; disabled?: boolean; pending?: boolean; onClick: () => void }) {
  return <button type="button" className={`license-filter-chip${active ? " is-active" : ""}`} aria-pressed={active} disabled={disabled} onClick={onClick}>{label}<span className="license-chip-count">{pending ? "Indexing" : value == null ? "—" : value.toLocaleString()}</span></button>;
}

/**
 * One catalog row joined to its live overlay. Memoized because a filter or a
 * selection change re-renders the list; the parent mounts only a bounded window
 * when the account contains more than the virtualization threshold.
 *
 * The default table carries the facts an operator scans for: identity, status,
 * uptime/health, rewards, lease end, and the open affordance.
 * Split data, device metadata, attestation, and provider identifiers stay in
 * the full license workspace so the row stays calm when five thousand of them
 * render at once.
 */
const LicenseRow = memo(function LicenseRow({ license, rowIndex, performance, selected, focused, inspectorId, rewardWindow, rewardShareView, rewardsLoading, rewardWindowLabel, masked, now, onToggle, onFocus, onOpen, onMenu }: { license: License; rowIndex: number; performance?: Performance; selected: boolean; focused: boolean; inspectorId: string; rewardWindow: RewardWindow; rewardShareView: RewardShareView; rewardsLoading: boolean; rewardWindowLabel: string; masked: boolean; now: number; onToggle: (license: License, modifiers: { shift: boolean }) => void; onFocus: (license: License, opener: HTMLButtonElement) => void; onOpen: (license: License, opener?: HTMLButtonElement) => void; onMenu: (license: License, event: { clientX?: number; clientY?: number; currentTarget: EventTarget | null; target: EventTarget | null }) => void }) {
  const stage = statusLabel(license, performance);
  const uptime = performance?.uptime7d ?? license.uptime;
  const rewards = rewardValues(license, performance, rewardWindow);
  const maskedId = maskIdentifier(license.id, masked, 8, 6);
  const label = licenseDisplayName(license.alias, license.id);
  const assignment = license.isBound === true ? "Assigned" : license.isBound === false ? "Unassigned" : "Not reported";
  const leaseState = license.isLeased === true ? "Leased" : license.isLeased === false ? "Unleased" : "Lease not reported";
  const checkin = license.validationLastSuccessAt ? formatRelativeTime(license.validationLastSuccessAt, now) : null;
  // Right-click and the keyboard menu gestures both open the row menu for this
  // license; a Shift-click extends the selection from the last anchor instead of
  // toggling one row at a time.
  return <div className={`license-grid license-row${selected ? " is-selected" : ""}${focused ? " is-focused" : ""}`} role="row" aria-rowindex={rowIndex} onContextMenu={event => { event.preventDefault(); onMenu(license, event); }} onKeyDown={event => { if (isContextMenuKey(event)) { event.preventDefault(); onMenu(license, event); } }}>
    <div className="license-cell license-select-cell" role="cell"><input type="checkbox" checked={selected} onChange={event => onToggle(license, { shift: (event.nativeEvent as MouseEvent).shiftKey === true })} aria-label={`Select ${label}`} /></div>
    <div className="license-cell license-identity-cell" role="cell">
      <button type="button" className="license-identity-button min-h-11" onClick={event => onFocus(license, event.currentTarget)} aria-label={"Focus license " + label} aria-expanded={focused} aria-controls={focused ? inspectorId : undefined} title={maskedId}><span className="license-name" title={label}>{label}</span><span className="license-subline">{maskedId}</span></button>
    </div>
    <div className="license-cell" role="cell"><StatusMark label={stage} /><span className="license-cell-note" title={license.flagReason ? `${assignment} · ${leaseState} · ${license.flagReason}` : undefined}>{assignment} · {leaseState}{license.flagReason ? ` · ${license.flagReason}` : ""}</span></div>
    <div className="license-cell license-number-cell" role="cell"><span className={uptime == null ? "license-unavailable" : "license-number"}>{formatUptime(uptime)}</span><span className="license-cell-note">{checkin ? `Check-in ${checkin}` : "Check-in not reported"}</span></div>
    <div className="license-cell license-number-cell" role="cell">{rewardsLoading
      ? <><span className="license-unavailable">—</span><span className="license-cell-note">Loading</span></>
      : rewardShareView === "uno"
      ? <><span className={rewards.uno == null ? "license-unavailable" : "license-number"}>{formatRewardsUsd(rewards.uno)}</span><span className="license-cell-note">UNO · {rewardWindowLabel}</span></>
      : <div className="license-reward-stack">
        {rewardShareView === "both" && <span className="license-reward-line"><span>UNO</span><strong className={rewards.uno == null ? "license-unavailable" : undefined}>{formatRewardsUsd(rewards.uno)}</strong></span>}
        <span className={`license-reward-line${rewardShareView === "ulo" ? " is-ranked" : ""}`} title={shareLabel("ulo", license.distribution as LicenseDistribution | null | undefined)}><span>ULO est.</span><strong className={rewards.ulo == null ? "license-unavailable" : undefined}>{formatRewardsUsd(rewards.ulo)}</strong></span>
        <span className={`license-reward-line is-total${rewardShareView === "both" ? " is-ranked" : ""}`}><span>Total</span><strong className={rewards.total == null ? "license-unavailable" : undefined}>{formatRewardsUsd(rewards.total)}</strong></span>
      </div>}
    </div>
    <div className="license-cell" role="cell"><span className="license-last-seen" title={license.leaseTo ? formatTimestampUtc(license.leaseTo) : undefined}>{formatDate(license.leaseTo)}</span></div>
    <div className="license-cell license-row-action" role="cell"><Button variant="ghost" size="icon" onClick={event => onOpen(license, event.currentTarget)} aria-label={`Open license ${label} in full workspace`} title="Open full license workspace"><ArrowRight size={16} aria-hidden="true" /></Button></div>
  </div>;
});

export function LicenseInventory({ snapshot, snapshotStatus, scan, performance = [], performanceUnavailable = performance.length === 0, performanceLoading = false, scanDisabled = false, dayRewards, identity, verifiedAliases, initialSelectedIds = [], onPrepareDistribution, onRefreshInventory, onOpen, onVisibleRowsChange, onLicenseAction, workingState, onWorkingStateChange }: {
  /** The complete account catalog, cached client-side for seven days. */
  snapshot: { data: LicenseInventorySnapshotView | null; loading: boolean; error?: string | null; partial?: boolean } | null;
  /** What the snapshot read is doing right now, so a build is never rendered as failure. */
  snapshotStatus: LicenseInventorySnapshotStatus;
  /** Shared account-scoped scan; Licenses starts it after its complete catalog is ready. */
  scan?: FleetScanResource;
  /** The complete fleet-performance scan, joined to the catalog by license ID. */
  performance?: StatisticsOverview["licensePerformance"];
  performanceUnavailable?: boolean;
  performanceLoading?: boolean;
  scanDisabled?: boolean;
  /** Per-license rewards for the last full UTC day, already folded into the scan rows' 24H value. */
  dayRewards?: LicenseDayState;
  /** Aliases confirmed in the full license workspace, kept visible on return. */
  verifiedAliases?: Record<string, string>;
  /** Account identity that owns the ID-masking preference. */
  identity?: string;
  /** License Pass handoff prepared from this account, re-seeded into the selection on return. */
  initialSelectedIds?: string[];
  /** Hands the current selection to License Pass as an account-scoped pool shortcut. */
  onPrepareDistribution?: (licenseIds: string[]) => void;
  /**
   * Dispatches a selection or row action to the route owner. The inventory keeps
   * a bounded default for the two actions whose adapter ships here (holder
   * evaluation and the group picker); the rest open the license workspace, where
   * they already have a preview surface. Nothing reaches a provider write.
   */
  onLicenseAction?: (request: LicenseActionRequest) => void;
  /** Rebuilds the cached catalog. The Dashboard refresh never touches it. */
  onRefreshInventory: () => void;
  onOpen: (license: License, opener?: HTMLButtonElement, section?: LicenseDetailSection) => void;
  /** Keeps the detail pager aligned with the filtered/sorted inventory. */
  onVisibleRowsChange?: (rows: License[]) => void;
  /** Search, sort, and selection state retained by App while routes change. */
  workingState?: LicenseInventoryWorkingState;
  onWorkingStateChange?: (patch: Partial<LicenseInventoryWorkingState>) => void;
}) {
  const { context, updateContext } = useOperatorContext();
  const { masked, setMasked } = useLicenseIdsMasked(identity ?? "anonymous");
  const [query, setQuery] = useState(workingState?.query ?? "");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => context.status as StatusFilter);
  const [sortBy, setSortBy] = useState<LicenseSortKey>(workingState?.sortBy ?? "rewards");
  const [sortDirection, setSortDirection] = useState<LicenseSortDirection>(workingState?.sortDirection ?? LICENSE_SORT_PRIMARY_DIRECTION[workingState?.sortBy ?? "rewards"]);
  const [rewardWindow, setRewardWindow] = useState<RewardWindow>(() => workingState?.rewardWindow ?? "24h");
  const [rewardShareView, setRewardShareView] = useState<RewardShareView>(() => workingState?.rewardShareView ?? "uno");
  // Seeded synchronously so the handed-off rows are already checked on the
  // first paint, including the server render; the effect below keeps it in
  // step when the handoff or the catalog changes afterwards.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(workingState?.selectedIds.length ? workingState.selectedIds : initialSelectedIds));
  const [focusedLicenseId, setFocusedLicenseId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const tableViewport = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const inspectorOpener = useRef<HTMLButtonElement | null>(null);
  const inspectorId = useId();
  const scrollNoteId = useId();
  const emptyStateId = useId();
  const selectionAnchor = useRef<{ id: string; index: number } | null>(null);
  // One row menu is open at a time; it is anchored to the row that opened it and
  // returns focus to the control the operator was on when it closes.
  const [rowMenu, setRowMenu] = useState<{ licenseId: string; position: LicenseMenuPosition; focusTarget: HTMLElement | null } | null>(null);
  const [actionNotice, setActionNotice] = useState<{ tone: "status" | "alert"; text: string } | null>(null);
  // Holder evaluation is the one new read this surface performs itself.
  const [evaluation, setEvaluation] = useState<{ outcomes: LicenseEvaluationOutcome[]; checkedAt: string } | null>(null);
  const [evaluateBusy, setEvaluateBusy] = useState(false);
  // The group picker reads the account's groups and posts one bounded request.
  const [groupPicker, setGroupPicker] = useState<{ licenseIds: string[] } | null>(null);
  const [groupList, setGroupList] = useState<{ state: "idle" | "loading" | "ready" | "error"; items: LicenseGroupRef[]; error: string | null }>({ state: "idle", items: [], error: null });
  const [groupTarget, setGroupTarget] = useState("");
  const [groupBusy, setGroupBusy] = useState(false);

  const snapshotData = snapshot?.data ?? null;
  const snapshotPartial = snapshot?.partial === true;
  const providerTotal = snapshotData?.providerTotal ?? snapshotData?.summary?.totalLicensesCount ?? null;
  const snapshotAge = snapshotData?.indexedAt ? formatTimestampUtc(snapshotData.indexedAt) : null;
  const phase = snapshotStatus?.phase ?? (snapshot?.loading ? "building" : snapshotData ? "ready" : snapshot?.error ? "unavailable" : "idle");
  // The resource can be loading before the server has returned its first
  // `indexing` progress envelope. Keep the prior complete rows visible, but
  // still expose that forced read as busy and keep the rebuild control disabled.
  const rebuilding = snapshotStatus?.refreshing === true || phase === "building" || snapshot?.loading === true;
  const progress = snapshotStatus?.progress ?? null;
  const snapshotUnavailable = snapshotData == null && (phase === "unavailable" || Boolean(snapshot?.error));
  const snapshotLoading = snapshotData == null && !snapshotUnavailable;
  const detailsPending = snapshotData?.coverage?.detailsComplete === false;
  // The walk publishes contiguous prefixes of the account while it runs, so a
  // snapshot can carry rows and still not be the account: a `building` coverage
  // beside rows on screen is the walked prefix, while a durable build serves no
  // rows at all. Only a complete coverage is the whole catalog, and the progress
  // line must never tell the operator a complete snapshot is visible when what is
  // visible is a prefix of one.
  const catalogPartial = snapshotData !== null && (phase === "building" || snapshotData.delivery === "prefix");
  const catalogOnScreen = snapshotData !== null && !catalogPartial;
  const progressLabel = progress ? licenseInventoryProgressLabel(progress, { snapshotOnScreen: catalogOnScreen, detailsComplete: !detailsPending }) : null;

  const scanData = scan?.data?.rows ?? null;
  const scanUsable = scanData !== null && scan?.resource?.partial !== true && scan?.resource?.error == null;
  const effectivePerformance = scanUsable && scanData ? scanData : performance;
  const effectivePerformanceLoading = scan?.resource?.loading === true || performanceLoading;
  const effectivePerformanceUnavailable = scanDisabled || (scan?.requested === true && (scan.resource?.error != null || scan.resource?.partial === true)) || performanceUnavailable && !scan;
  // The catalog is the cached half of every row; the live overlay folds in on
  // top of it so a badge, a count, or a sort reads the fresher provider value
  // whenever one was returned.
  const performanceByLicense = useMemo(() => new Map(effectivePerformance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [effectivePerformance]);
  // 24H is the last full UTC day with recorded rewards. The provider's own value
  // covers the open day, so it only stands in when that day cannot be read.
  const dayLoading = rewardWindow === "24h" && dayRewards?.status === "loading";
  const dayUnavailable = rewardWindow === "24h" && dayRewards?.status === "unavailable";
  const dayLabel = dayRewards?.rewards ? dayRewardsLabel(dayRewards.rewards.date) : null;
  const rewardWindowLabel = rewardWindow === "24h" ? dayLabel ?? "24H" : rewardWindow === "all" ? "All" : rewardWindow.toUpperCase();
  const inventory = useMemo(() => (snapshotData?.licenses ?? []).map(row => {
    const live = performanceByLicense.get(row.id);
    const alias = verifiedAliases && Object.hasOwn(verifiedAliases, row.id) ? verifiedAliases[row.id] : row.alias;
    const next = alias === row.alias ? row : { ...row, alias };
    if (!live) return next;
    return { ...next, isLeased: live.leased ?? row.isLeased, isBound: live.bound ?? row.isBound, flagged: live.flagged ?? row.flagged };
  }), [performanceByLicense, snapshotData?.licenses, verifiedAliases]);
  // Typing has to feel immediate, so the filter runs on the deferred query
  // while the keystroke itself stays synchronous.
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = deferredQuery.trim().toLocaleLowerCase();
  const searchPending = query !== deferredQuery;
  const inventoryIds = useMemo(() => new Set(inventory.map(row => row.id)), [inventory]);
  const inventoryById = useMemo(() => new Map(inventory.map(row => [row.id, row])), [inventory]);
  // The handoff and the catalog are compared as stable strings so a re-render
  // with an equal-but-new array cannot restart the selection seed.
  const inventoryIdKey = useMemo(() => inventory.map(row => row.id).sort().join(","), [inventory]);
  const handoffSelectionKey = useMemo(() => Array.from(new Set(initialSelectedIds)).sort().join(","), [initialSelectedIds]);
  const matchesStatus = (license: License) => detailsPending && statusFilter !== "all"
    ? false
    : statusFilter === "all"
      || (statusFilter === "reporting" && isReporting(license))
      || (statusFilter === "available" && licensePassEligibility(license).ready)
      || (statusFilter === "unassigned" && license.isBound === false)
      || (statusFilter === "leased" && license.isLeased === true)
      || (statusFilter === "bound" && license.isBound === true)
      || (statusFilter === "flagged" && license.flagged === true)
      || (statusFilter === "transit" && license.inTransit === true);
  const visibleInventory = useMemo(() => inventory.filter(row => {
    const searchValues = [row.alias, row.id, row.deviceName, row.nodeId, row.flagReason].map(normalize);
    const matchesQuery = !normalizedQuery || searchValues.some(value => value.includes(normalizedQuery));
    return matchesQuery && matchesStatus(row);
  }).slice().sort((a, b) => compareLicenses(a, b, sortBy, sortDirection, performanceByLicense, rewardWindow, rewardShareView)), [detailsPending, inventory, normalizedQuery, performanceByLicense, rewardShareView, rewardWindow, sortBy, sortDirection, statusFilter]);
  const focusedLicense = focusedLicenseId ? inventoryById.get(focusedLicenseId) : undefined;
  const focusedPerformance = focusedLicense ? performanceByLicense.get(focusedLicense.id) : undefined;
  const activeFilters = Number(Boolean(query.trim())) + Number(statusFilter !== "all");
  const visibleSelectedCount = visibleInventory.reduce((total, row) => total + Number(selectedIds.has(row.id)), 0);
  const hiddenSelectedCount = selectedIds.size - visibleSelectedCount;
  const allVisibleSelected = visibleInventory.length > 0 && visibleSelectedCount === visibleInventory.length;
  const someVisibleSelected = visibleSelectedCount > 0;
  const catalogReady = snapshotData !== null && phase !== "building" && phase !== "unavailable";
  // Identity rows are useful immediately, but reporting/health facets are not
  // trustworthy until the detailed list replacement has landed.
  const catalogFactsReady = catalogReady && !detailsPending && snapshotData?.delivery !== "prefix";
  const virtualized = visibleInventory.length > LICENSE_VIRTUALIZATION_THRESHOLD;
  const rowHeight = rewardShareView === "both" && !dayLoading ? LICENSE_VIRTUAL_ROW_HEIGHT_BOTH : LICENSE_VIRTUAL_ROW_HEIGHT;
  const inventoryViewKey = JSON.stringify([identity, normalizedQuery, statusFilter, sortBy, sortDirection, rewardWindow, rewardShareView]);
  const virtualWindow = useInventoryVirtualWindow(tableViewport, visibleInventory.length, virtualized, inventoryViewKey, rowHeight);
  const mountedInventory = visibleInventory.slice(virtualWindow.start, virtualWindow.end);

  useEffect(() => {
    onVisibleRowsChange?.(visibleInventory);
  }, [onVisibleRowsChange, visibleInventory]);

  useEffect(() => {
    if (!workingState) return;
    setQuery(workingState.query);
    setSortBy(workingState.sortBy);
    setSortDirection(workingState.sortDirection ?? LICENSE_SORT_PRIMARY_DIRECTION[workingState.sortBy]);
    setSelectedIds(new Set(workingState.selectedIds));
  }, [workingState?.query, workingState?.sortBy, workingState?.sortDirection, workingState?.selectedIds]);

  useEffect(() => { if (headerCheckbox.current) headerCheckbox.current.indeterminate = someVisibleSelected && !allVisibleSelected; }, [someVisibleSelected, allVisibleSelected]);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    setSelectedIds(current => {
      const next = new Set(Array.from(current).filter(id => inventoryIds.has(id)));
      if (next.size === current.size && Array.from(current).every(id => next.has(id))) return current;
      return next;
    });
  }, [inventoryIds]);
  useEffect(() => {
    if (focusedLicenseId && !inventoryIds.has(focusedLicenseId)) setFocusedLicenseId(null);
  }, [focusedLicenseId, inventoryIds]);
  // Coming back from License Pass restores the rows this account handed off, and
  // an account switch or a rebuilt catalog re-seeds instead of leaking the old
  // selection forward. Manual picks survive until the handoff or catalog moves.
  useEffect(() => {
    if (workingState) return;
    const known = new Set(inventoryIdKey.split(",").filter(Boolean));
    setSelectedIds(new Set(handoffSelectionKey.split(",").filter(id => known.has(id))));
  }, [handoffSelectionKey, inventoryIdKey, workingState]);
  useEffect(() => { setStatusFilter(context.status as StatusFilter); }, [context.status]);
  useEffect(() => { if (workingState?.rewardWindow) setRewardWindow(workingState.rewardWindow); }, [workingState?.rewardWindow]);
  useEffect(() => { if (workingState?.rewardShareView) setRewardShareView(workingState.rewardShareView); }, [workingState?.rewardShareView]);
  const rememberWorkingState = useCallback((patch: Partial<LicenseInventoryWorkingState>) => onWorkingStateChange?.(patch), [onWorkingStateChange]);
  const updateQuery = (value: string) => { setQuery(value); rememberWorkingState({ query: value }); };
  const applySort = (column: LicenseSortKey, direction: LicenseSortDirection) => { setSortBy(column); setSortDirection(direction); rememberWorkingState({ sortBy: column, sortDirection: direction }); };
  const updateSort = (value: LicenseSortKey) => applySort(value, LICENSE_SORT_PRIMARY_DIRECTION[value]);
  const toggleColumnSort = (column: LicenseSortKey) => applySort(column, sortBy === column ? (sortDirection === "asc" ? "desc" : "asc") : LICENSE_SORT_PRIMARY_DIRECTION[column]);
  const updateSelected = useCallback((next: Set<string>) => { setSelectedIds(next); rememberWorkingState({ selectedIds: Array.from(next) }); }, [rememberWorkingState]);
  const toggleSelected = useCallback((id: string) => updateSelected(new Set((current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; })(selectedIds))), [selectedIds, updateSelected]);
  const toggleVisible = () => updateSelected((current => { const next = new Set(current); if (allVisibleSelected) visibleInventory.forEach(row => next.delete(row.id)); else visibleInventory.forEach(row => next.add(row.id)); return next; })(selectedIds));
  // Shift-click extends from the last anchor; a plain or Ctrl/Cmd click toggles
  // one row, so extending a selection never clears what is already picked.
  const selectRow = useCallback((license: License, modifiers: { shift: boolean }) => {
    const index = visibleInventory.findIndex(row => row.id === license.id);
    const anchorIndex = modifiers.shift && selectionAnchor.current ? visibleInventory.findIndex(row => row.id === selectionAnchor.current!.id) : -1;
    if (anchorIndex >= 0 && index >= 0) {
      const [from, to] = anchorIndex <= index ? [anchorIndex, index] : [index, anchorIndex];
      const next = new Set(selectedIds);
      for (let cursor = from; cursor <= to; cursor += 1) next.add(visibleInventory[cursor].id);
      updateSelected(next);
      return;
    }
    if (index >= 0) selectionAnchor.current = { id: license.id, index };
    toggleSelected(license.id);
  }, [selectedIds, toggleSelected, updateSelected, visibleInventory]);
  const openRowMenu = useCallback((license: License, event: { clientX?: number; clientY?: number; currentTarget: EventTarget | null; target: EventTarget | null }) => {
    // Right-clicking an unselected row makes that row the selection, while a row
    // that is already selected keeps the multi-selection so a bulk action stays
    // intact. Focus returns to whatever was focused inside the row.
    if (!selectedIds.has(license.id)) updateSelected(new Set([license.id]));
    const anchor = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    const focusTarget = event.target instanceof HTMLElement ? event.target : anchor;
    setRowMenu({ licenseId: license.id, position: licenseMenuPositionFromEvent(event, anchor), focusTarget });
  }, [selectedIds, updateSelected]);
  const evaluateSelection = useCallback(async (licenseIds: string[]) => {
    setEvaluateBusy(true); setActionNotice(null); setEvaluation(null);
    const bounded = licenseIds.slice(0, MAX_EVALUATE_LICENSES);
    if (bounded.length < licenseIds.length) setActionNotice({ tone: "status", text: `Evaluating the first ${bounded.length} of ${licenseIds.length} selected licenses, which is the batch the provider window allows.` });
    try {
      const result = await evaluateLicenses(bounded);
      setEvaluation({ outcomes: result.outcomes, checkedAt: result.checkedAt });
    } catch (caught) {
      setActionNotice({ tone: "alert", text: evaluationErrorMessage(caught instanceof LicenseEvaluateError ? caught.code : "EVALUATE_FAILED") });
    } finally { setEvaluateBusy(false); }
  }, []);
  const loadGroups = useCallback(async () => {
    setGroupList(current => ({ ...current, state: "loading", error: null }));
    try {
      const result = await listLicenseGroups();
      setGroupList({ state: "ready", items: result.groups, error: null });
    } catch (caught) {
      setGroupList({ state: "error", items: [], error: groupErrorMessage(caught instanceof LicenseGroupError ? caught.code : "LICENSE_GROUP_REQUEST_FAILED") });
    }
  }, []);
  const submitGroup = useCallback(async () => {
    if (!groupPicker || !groupTarget) return;
    setGroupBusy(true); setActionNotice(null);
    try {
      const result = await addLicensesToGroup(groupTarget, groupPicker.licenseIds);
      setActionNotice({ tone: result.state === "unconfirmed" ? "status" : "alert", text: result.state === "unconfirmed" ? "The provider accepted the request; membership is not confirmed until a fresh group read returns the license." : groupErrorMessage("GROUP_WRITE_NOT_APPROVED") });
    } catch (caught) {
      setActionNotice({ tone: "alert", text: groupErrorMessage(caught instanceof LicenseGroupError ? caught.code : "LICENSE_GROUP_REQUEST_FAILED") });
    } finally { setGroupBusy(false); }
  }, [groupPicker, groupTarget]);
  const runLicenseAction = useCallback((action: LicenseActionId, rows: License[]) => {
    setRowMenu(null);
    const licenseIds = rows.map(row => row.id);
    if (onLicenseAction) { onLicenseAction({ action, licenseIds }); return; }
    if (action === "evaluate") { void evaluateSelection(licenseIds); return; }
    if (action === "group") {
      setActionNotice(null);
      setGroupTarget("");
      setGroupPicker({ licenseIds });
      void loadGroups();
      return;
    }
    // Alias, settings, and revoke already have a review surface in the license
    // workspace, so the bounded default is to open it rather than duplicate it.
    const first = rows[0];
    if (first) onOpen(first);
    setActionNotice({ tone: "status", text: rows.length > 1 ? `Opened ${first?.alias || "the first selected license"}; the other ${(rows.length - 1).toLocaleString()} stay selected.` : `Opened ${first?.alias || "the license"} in the license workspace.` });
  }, [evaluateSelection, loadGroups, onLicenseAction, onOpen]);
  const changeStatusFilter = (value: StatusFilter) => {
    setStatusFilter(value);
    // Available and Unassigned are inventory-local views over the complete
    // snapshot; the shared operator context only carries the statuses every
    // workspace understands, so those two stay out of the URL patch.
    if (value === "all" || value === "reporting" || value === "leased" || value === "bound" || value === "flagged" || value === "transit") updateContext({ status: value });
  };
  const changeRewardWindow = (value: RewardWindow) => { setRewardWindow(value); rememberWorkingState({ rewardWindow: value }); };
  const changeRewardShareView = (value: RewardShareView) => { setRewardShareView(value); rememberWorkingState({ rewardShareView: value }); };
  const inspectorFocusTarget = useCallback(() => inspectorOpener.current?.isConnected ? inspectorOpener.current : searchField.current, []);
  const closeInspector = useCallback(() => {
    setFocusedLicenseId(null);
    window.requestAnimationFrame(() => inspectorFocusTarget()?.focus({ preventScroll: true }));
  }, [inspectorFocusTarget]);
  const focusLicense = useCallback((license: License, opener: HTMLButtonElement) => {
    inspectorOpener.current = opener;
    setFocusedLicenseId(current => current === license.id ? null : license.id);
  }, []);
  const clearFilters = () => { updateQuery(""); changeStatusFilter("all"); };
  const exportCsv = () => {
    const rewardHeaders = rewardShareView === "uno"
      ? ["reward"]
      : rewardShareView === "ulo"
        ? ["reward_ulo_estimate_micros", "reward_total_estimate_micros"]
        : ["reward_uno_micros", "reward_ulo_estimate_micros", "reward_total_estimate_micros"];
    const headers = ["license_id", "alias", "status", "uptime_7d", "reward_window", ...rewardHeaders, "is_bound", "is_leased", "is_online", "flagged", "last_checkin_snapshot", "lease_end", "reward_date_utc"];
    const values = visibleInventory.map(row => {
      const performanceRow = performanceByLicense.get(row.id);
      const rewards = rewardValues(row, performanceRow, rewardWindow);
      const rewardCells = rewardShareView === "uno"
        ? [rewards.uno == null ? "" : String(rewards.uno)]
        : rewardShareView === "ulo"
          ? [rewards.ulo == null ? "" : String(rewards.ulo), rewards.total == null ? "" : String(rewards.total)]
          : [rewards.uno == null ? "" : String(rewards.uno), rewards.ulo == null ? "" : String(rewards.ulo), rewards.total == null ? "" : String(rewards.total)];
      return [row.id, row.alias ?? "", statusLabel(row, performanceRow), performanceRow?.uptime7d ?? row.uptime ?? "", rewardWindow, ...rewardCells, row.isBound ?? "", row.isLeased ?? "", row.isOnline ?? "", row.flagged ?? "", row.validationLastSuccessAt ?? "", row.leaseTo ?? "", rewardWindow === "24h" ? dayRewards?.rewards?.date ?? "" : ""];
    });
    downloadCsv("nodehub-license-inventory.csv", headers, values);
  };

  // Chip counts come from the same overlaid rows the table renders, so counts
  // and stage badges cannot disagree about what the account holds.
  const chipCounts = useMemo<Array<[StatusFilter, string, number | null]>>(() => {
    let reporting = 0, available = 0, unassigned = 0, leased = 0, bound = 0, flagged = 0, transit = 0;
    for (const row of inventory) {
      if (isReporting(row)) reporting += 1;
      // "Available" uses the same pass-ready predicate the distribution
      // workflow applies, so the two surfaces cannot disagree about what this
      // account can hand to a new device.
      if (licensePassEligibility(row).ready) available += 1;
      if (row.isBound === false) unassigned += 1;
      if (row.isLeased === true) leased += 1;
      if (row.isBound === true) bound += 1;
      if (row.flagged === true) flagged += 1;
      if (row.inTransit === true) transit += 1;
    }
    return [
      ["all", "All returned", catalogReady ? snapshotData?.delivery === "prefix" ? providerTotal ?? inventory.length : inventory.length : null],
      ["reporting", "Reporting", snapshotData?.delivery === "prefix" ? snapshotData.counts?.reporting ?? null : catalogFactsReady ? reporting : null],
      ["available", "Available", catalogFactsReady ? available : null],
      ["unassigned", "Unassigned", catalogFactsReady ? unassigned : null],
      ["leased", "Leased", snapshotData?.delivery === "prefix" ? snapshotData.counts?.leased ?? null : catalogFactsReady ? leased : null],
      ["bound", "Bound", snapshotData?.delivery === "prefix" ? snapshotData.counts?.bound ?? null : catalogFactsReady ? bound : null],
      ["flagged", "Flagged", snapshotData?.delivery === "prefix" ? snapshotData.counts?.flagged ?? null : catalogFactsReady ? flagged : null],
      ["transit", "In transit", snapshotData?.delivery === "prefix" ? snapshotData.counts?.transit ?? null : catalogFactsReady ? transit : null],
    ];
  }, [catalogFactsReady, catalogReady, inventory, providerTotal, snapshotData]);
  const chipCountByKey = useMemo(() => new Map(chipCounts.map(([key, , value]) => [key, value])), [chipCounts]);

  // The action surface reads the account rows, not the filtered view: a selected
  // license that a filter hides is still inside the action's scope, and a row
  // menu always resolves against the catalog rather than the mounted window.
  const selectedRows = useMemo(() => inventory.filter(row => selectedIds.has(row.id)), [inventory, selectedIds]);
  const selectionItems = useMemo(() => licenseActionItems(selectedRows.map(licenseActionFacts)), [selectedRows]);
  const menuLicense = rowMenu ? inventoryById.get(rowMenu.licenseId) ?? null : null;
  const menuRows = useMemo(() => menuLicense ? (selectedIds.has(menuLicense.id) ? inventory.filter(row => selectedIds.has(row.id)) : [menuLicense]) : [], [inventory, menuLicense, selectedIds]);
  const menuItems = useMemo(() => licenseActionItems(menuRows.map(licenseActionFacts)), [menuRows]);

  const tableBusy = snapshotLoading || rebuilding || searchPending;
  const liveSummaryDetail = effectivePerformanceUnavailable
    ? "Snapshot data"
    : effectivePerformanceLoading
      ? "Complete scan in progress"
      : scan?.data
        ? `Complete scan received ${formatTimestampUtc(scan.data.fetchedAt)} UTC`
        : scan
          ? "Waiting for complete inventory"
          : "Live refresh";
  const liveFreshnessDetail = effectivePerformanceUnavailable
    ? "status, uptime, and rewards stay on snapshot values because the live scan is unavailable"
    : effectivePerformanceLoading
      ? "snapshot values stay visible until complete ownership coverage is confirmed"
      : scan?.data
        ? "status, uptime, and rewards use the complete provider report"
        : scan
          ? "the read-only reward scan runs alongside the catalog, and the last result stays visible"
          : "status, uptime, and rewards use the live scan when returned";
  const emptyMessage = snapshotData == null
    ? snapshotUnavailable ? "The complete account inventory is unavailable right now." : rebuilding ? "Loading the complete account inventory… building index." : "Loading the complete account inventory…"
    : inventory.length && !visibleInventory.length ? detailsPending && statusFilter !== "all" ? "Status filters become available when detailed inventory metadata finishes indexing." : "No returned licenses match these filters."
      : rebuilding ? "Loading the complete account inventory… building index."
      : inventory.length ? "No returned licenses match these filters."
        : "No licenses returned for this account.";
  // The snapshot clause may not describe a capture while what is on screen is a
  // walked prefix, so it reuses the progress line's own vocabulary instead of
  // claiming a complete snapshot; the walked count against the provider's total
  // is the single status line above, not a second indicator down here.
  const snapshotFreshness = catalogPartial
    ? "still loading · the loaded records remain visible while it finishes"
    : `${snapshotAge ? `captured ${snapshotAge}` : "time not reported"} · ${detailsPending ? "license IDs are loaded while detailed health and device metadata finishes indexing" : "complete account catalog and check-ins are reused until rebuild"}`;
  // "N of M licenses shown" reads as the account's own total, so a walked prefix
  // says "so far" and leaves the walked count against the provider's total to the
  // progress line above.
  const rowLabel = snapshotData?.delivery === "prefix"
    ? `${visibleInventory.length.toLocaleString()} of ${(providerTotal ?? inventory.length).toLocaleString()} licenses shown so far`
    : catalogPartial
    ? `${visibleInventory.length.toLocaleString()} of ${inventory.length.toLocaleString()} licenses shown so far`
    : inventory.length
      ? `${visibleInventory.length.toLocaleString()} of ${inventory.length.toLocaleString()} licenses shown`
      : phase === "building"
        ? `${progress?.indexedCount.toLocaleString() ?? "0"}${progress?.providerTotal == null ? "" : ` of ${progress.providerTotal.toLocaleString()}`} licenses indexed so far`
        : providerTotal === 0 ? "0 licenses returned for this account"
        : `${providerTotal?.toLocaleString() ?? "0"} licenses returned`;

  const fleetTime = scan?.data?.fetchedAt ? new Date(scan.data.fetchedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" }) : null;
  const fleetTitle = scan?.data
    ? `Full fleet · received ${formatTimestampUtc(scan.data.fetchedAt)} UTC. Complete ownership-checked scan.`
    : "Full fleet rewards. Complete 24H, 7D, and 30D per-license report. The read-only scan runs alongside the catalog.";
  const freshnessTitle = `Inventory data freshness. Snapshot ${snapshotFreshness}. Live overlay ${liveSummaryDetail}. ${liveFreshnessDetail}. 24H is the last full UTC day with recorded rewards, from allocation records by completion date. Other UNO windows are provider-reported. ULO and Total are estimates from each license's current split; missing split or source data stays unavailable. The inventory scrolls inside its own frame.`;
  const inventoryCount = fleetCount(catalogReady ? providerTotal ?? inventory.length : null);
  return <div className="license-workspace">
    <MetricStrip className="stat-rail-dense" label="License summary" items={[
      { label: "Total inventory", value: inventoryCount.text, title: inventoryCount.title },
      { label: "Available to pass", value: gatedValue(catalogFactsReady, catalogReady, chipCountByKey.get("available")), title: fleetCount(catalogFactsReady ? chipCountByKey.get("available") ?? null : null).title },
      { label: "Unassigned", value: gatedValue(catalogFactsReady, catalogReady, chipCountByKey.get("unassigned")), title: fleetCount(catalogFactsReady ? chipCountByKey.get("unassigned") ?? null : null).title },
      { label: "Leased", value: gatedValue(catalogFactsReady, catalogReady, chipCountByKey.get("leased")), title: fleetCount(catalogFactsReady ? chipCountByKey.get("leased") ?? null : null).title },
    ]} />
    <div className={`license-workbench-layout${focusedLicense ? " has-inspector" : ""}`}>
    <Card className="license-ops-panel">
      <CardContent className="license-ops-content">
        <div className="license-rail" role="search" aria-label="License inventory filters">
          <div className="license-filter-bar">
            <label className="license-search-field">
              <span className="sr-only">Search all licenses by alias, ID, node, or device</span>
              <Input ref={searchField} name="license-search" autoComplete="off" type="search" placeholder="Search by alias or last 4…" value={query} onChange={event => updateQuery(event.target.value)} />
              <Search className="license-search-icon" size={16} aria-hidden="true" />
            </label>
            <label className="license-sort-field">
              <span className="sr-only">Sort licenses</span>
              <select className="ui-select" value={sortBy} onChange={event => updateSort(event.target.value as LicenseSortKey)}>
                <option value="rewards">Highest {rewardSortName(rewardWindow, rewardShareView)}</option>
                <option value="alias">License</option><option value="status">Status</option>
                <option value="uptime">Highest uptime</option><option value="leaseEnd">Lease ending soon</option>
              </select>
            </label>
            <Popover>
              <PopoverTrigger render={<Button variant="outline" size="sm" className="license-options-trigger" />}>
                <SlidersHorizontal size={15} aria-hidden="true" />Table options
              </PopoverTrigger>
              <PopoverContent className="nodehub-popover license-options" side="bottom" align="end" sideOffset={8}>
                <PopoverTitle className="sr-only">License table options</PopoverTitle>
                <div className="license-options-rewards">
                  <div><span>Reward period</span><div className="license-window-tabs" role="group" aria-label="Reward window">
                    {([["24h", "24H"], ["7d", "7D"], ["30d", "30D"], ["all", "All"]] as const).map(([value, label]) => <button key={value} type="button" aria-pressed={rewardWindow === value} title={value === "24h" && dayLabel ? `Last full UTC day with recorded rewards: ${dayLabel}` : undefined} onClick={() => changeRewardWindow(value)}>{label}</button>)}
                  </div></div>
                  <div><span>Reward view</span><div className="license-window-tabs" role="group" aria-label="Reward earnings view">
                    <button type="button" aria-pressed={rewardShareView === "uno"} onClick={() => changeRewardShareView("uno")}>UNO</button>
                    <button type="button" aria-pressed={rewardShareView === "ulo"} onClick={() => changeRewardShareView("ulo")} title="Estimated ULO rewards and the combined total">ULO</button>
                    <button type="button" aria-pressed={rewardShareView === "both"} onClick={() => changeRewardShareView("both")} title="UNO, estimated ULO, and the combined total">Both</button>
                  </div></div>
                </div>
                <label className="license-mask"><input type="checkbox" checked={masked} onChange={event => setMasked(event.target.checked)} />Mask license IDs</label>
                <div className="license-options-actions">
                  <Button variant="outline" size="sm" onClick={exportCsv} disabled={visibleInventory.length === 0}><Download size={14} aria-hidden="true" />Export CSV</Button>
                  {scan && <Button variant="outline" size="sm" disabled={scanDisabled || scan.resource?.loading === true} title={fleetTitle} onClick={() => scan.refresh()}><RefreshCw size={14} className={scan.resource?.loading ? "animate-spin" : undefined} aria-hidden="true" />{scan.resource?.loading ? "Scanning full fleet" : "Refresh fleet scan"}</Button>}
                </div>
                <details className="license-options-freshness">
                  <summary>Inventory data freshness{fleetTime ? ` · ${fleetTime} UTC` : ""}</summary>
                  <p>{freshnessTitle}</p>
                  {scan && <p>{fleetTitle}</p>}
                </details>
              </PopoverContent>
            </Popover>
          </div>
        <div className="license-chip-scroll"><div className="license-chip-row" role="group" aria-label="Filter licenses by status">{chipCounts.map(([key, label, value]) => <FilterChip key={key} active={statusFilter === key} label={label} count={value} disabled={detailsPending && key !== "all"} pending={detailsPending && key !== "all"} onClick={() => changeStatusFilter(key)} />)}</div></div>
          <div className="license-filter-summary">
            <span role="status">{statusFilter !== "all" && <strong>{chipCounts.find(([key]) => key === statusFilter)?.[1]} · </strong>}{rowLabel}</span>
            {activeFilters > 0 && <Button variant="ghost" size="sm" onClick={clearFilters} aria-label="Clear license filters">Clear <X size={13} aria-hidden="true" /></Button>}
          </div>
        </div>
      {selectedIds.size > 0 && <div className="license-bulk-bar" role="group" aria-label="Selected license actions"><div className="license-bulk-summary"><strong>{selectedIds.size.toLocaleString()} selected</strong><span className="panel-note">{visibleInventory.length.toLocaleString()} of {inventory.length.toLocaleString()} matching{hiddenSelectedCount > 0 ? ` · ${hiddenSelectedCount.toLocaleString()} selected outside these filters` : ""}</span><Button variant="ghost" size="sm" onClick={() => updateSelected(new Set())} aria-label="Clear license selection">Clear</Button></div><div className="license-bulk-actions"><Button className="license-action-button license-action-primary" variant="default" size="sm" disabled={!onPrepareDistribution} title="Open License Pass with these licenses ready to configure in the durable dispenser pool." onClick={() => onPrepareDistribution?.(Array.from(selectedIds))}><PackageOpen size={14} aria-hidden="true" />Add to pool</Button><LicenseActionsToolbar items={selectionItems} busy={evaluateBusy} onSelect={action => runLicenseAction(action, selectedRows)} /></div></div>}
      {actionNotice && <LicenseActionNotice tone={actionNotice.tone}>{actionNotice.text}</LicenseActionNotice>}
      {evaluation && <div className="license-action-result" role="status" aria-label="Holder evaluation results">
        <p className="panel-note">Holder evaluation · {formatTimestampUtc(evaluation.checkedAt)}</p>
        <ul className="license-action-result-list">
          {evaluation.outcomes.map(outcome => <li key={outcome.licenseId}><span className="license-action-result-license">{licenseDisplayName(inventoryById.get(outcome.licenseId)?.alias, outcome.licenseId)}</span><span className="license-action-result-state">{evaluationStateLabel(outcome)}</span></li>)}
        </ul>
      </div>}
      {groupPicker && <section className="license-action-result" aria-label="Add licenses to a group">
        <div className="license-action-result-head"><p className="panel-note">Add {groupPicker.licenseIds.length.toLocaleString()} selected license{groupPicker.licenseIds.length === 1 ? "" : "s"} to a provider group</p><Button variant="ghost" size="sm" onClick={() => setGroupPicker(null)}>Cancel</Button></div>
        {groupList.state === "loading" && <p role="status" className="loading-line">Loading account groups…</p>}
        {groupList.state === "error" && <p role="alert" className="license-section-note is-alert">{groupList.error}</p>}
        {groupList.state === "ready" && (groupList.items.length
          ? <div className="license-action-result-controls"><label className="license-sort-field"><span>Group</span><select aria-label="Target group" className="ui-select" value={groupTarget} onChange={event => setGroupTarget(event.target.value)}><option value="">Choose a group</option>{groupList.items.map(group => <option key={group.id} value={group.id}>{group.name} · {group.licenseCount.toLocaleString()} licenses</option>)}</select></label><Button variant="outline" size="sm" disabled={!groupTarget || groupBusy} onClick={() => void submitGroup()}>{groupBusy ? "Checking…" : "Add to group"}</Button></div>
          : <p role="status" className="panel-note">This account has no provider groups yet.</p>)}
      </section>}
        {rebuilding && <p role="status" className="loading-line mb-3">{progressLabel ?? "Loading the complete account inventory…"}</p>}
        {searchPending && !rebuilding && <p role="status" className="loading-line mb-3">Updating results…</p>}
        {snapshotUnavailable && <p role="alert" className="license-section-note is-alert">The account inventory is unavailable right now. Refresh the inventory to try again.</p>}
        {snapshotPartial && snapshotData && !rebuilding && <p role="status" className="license-section-note">Some license details are unavailable. The rows below are still usable.</p>}
        {effectivePerformanceLoading && !effectivePerformanceUnavailable && <p role="status" className="loading-line mb-3">Loading live status, uptime and rewards…</p>}
        {snapshot?.error && snapshotData && phase === "ready" && !rebuilding && <p role="status" className="ops-status">The inventory refresh could not be confirmed. Showing the previous complete snapshot. <Button variant="outline" size="sm" onClick={onRefreshInventory}>Retry inventory</Button></p>}
        {effectivePerformanceUnavailable && <p role="status" className="license-section-note">Live status is unavailable right now. Showing the last saved values.</p>}
        {dayLoading && <p role="status" className="loading-line mb-3">Loading the last full day's rewards…</p>}
        {dayUnavailable && <p role="status" className="license-section-note">No full day of recorded rewards is available. 24H shows the provider's value for the current UTC day.</p>}
        <p id={scrollNoteId} className="sr-only">The inventory scrolls inside its own frame.</p>
        <div ref={tableViewport} className={`license-table-wrap${virtualized ? " is-virtualized" : ""}`} style={{ "--license-row-height": `${rowHeight}px` } as CSSProperties} role="table" tabIndex={0} aria-describedby={`${scrollNoteId}${visibleInventory.length ? "" : ` ${emptyStateId}`}`} aria-label="License inventory table" aria-busy={tableBusy ? true : undefined} aria-rowcount={visibleInventory.length + 1} aria-colcount={7} data-virtualized={virtualized ? "true" : undefined}>
          <div className="license-grid license-table-head" role="row" aria-rowindex={1}><div className="license-cell license-select-cell" role="columnheader"><input ref={headerCheckbox} type="checkbox" checked={allVisibleSelected} onChange={toggleVisible} disabled={visibleInventory.length === 0} aria-label={`Select all ${visibleInventory.length.toLocaleString()} licenses matching the current filters`} /></div><SortableHeader column="alias" label="License" sortBy={sortBy} sortDirection={sortDirection} rewardWindow={rewardWindow} rewardShareView={rewardShareView} onSort={toggleColumnSort} /><SortableHeader column="status" label="Status" sortBy={sortBy} sortDirection={sortDirection} rewardWindow={rewardWindow} rewardShareView={rewardShareView} onSort={toggleColumnSort} /><SortableHeader column="uptime" label="Uptime" sortBy={sortBy} sortDirection={sortDirection} rewardWindow={rewardWindow} rewardShareView={rewardShareView} onSort={toggleColumnSort} /><SortableHeader column="rewards" label="Rewards" caption={`${rewardWindow === "24h" ? "24H" : rewardWindowLabel} · ${rewardShareView === "both" ? "Both" : rewardShareView.toUpperCase()}`} captionTitle={rewardWindow === "24h" && dayLabel ? `Last full UTC day: ${dayLabel}` : undefined} sortBy={sortBy} sortDirection={sortDirection} rewardWindow={rewardWindow} rewardShareView={rewardShareView} onSort={toggleColumnSort} /><SortableHeader column="leaseEnd" label="Lease end" sortBy={sortBy} sortDirection={sortDirection} rewardWindow={rewardWindow} rewardShareView={rewardShareView} onSort={toggleColumnSort} /><div className="license-cell" role="columnheader"><span className="sr-only">Open</span></div></div>
          {visibleInventory.length && virtualized && virtualWindow.start > 0 ? <div className="license-virtual-spacer" style={{ height: virtualWindow.start * rowHeight }} aria-hidden="true" /> : null}
          {visibleInventory.length
            ? mountedInventory.map((row, index) => <LicenseRow key={row.id} license={row} rowIndex={virtualWindow.start + index + 2} performance={performanceByLicense.get(row.id)} selected={selectedIds.has(row.id)} focused={focusedLicenseId === row.id} inspectorId={inspectorId} rewardWindow={rewardWindow} rewardShareView={rewardShareView} rewardsLoading={dayLoading} rewardWindowLabel={rewardWindowLabel} masked={masked} now={now} onToggle={selectRow} onFocus={focusLicense} onOpen={onOpen} onMenu={openRowMenu} />)
            : null}
          {visibleInventory.length && virtualized && virtualWindow.end < visibleInventory.length ? <div className="license-virtual-spacer" style={{ height: (visibleInventory.length - virtualWindow.end) * rowHeight }} aria-hidden="true" /> : null}
        </div>
        {!visibleInventory.length && <div id={emptyStateId} className="license-empty-state" role="status" aria-live="polite">{emptyMessage}</div>}
      </CardContent>
    </Card>
    {/* Outside the panel, which clips its own overflow: the row menu is fixed to
        the viewport and would otherwise be trimmed by the inventory frame. */}
    {menuLicense && <LicenseActionsContextMenu items={menuItems} position={rowMenu?.position ?? { x: 0, y: 0 }} label={`Actions for ${licenseDisplayName(menuLicense.alias, menuLicense.id)}`} returnFocusTo={rowMenu?.focusTarget ?? null} onSelect={action => runLicenseAction(action, menuRows)} onClose={() => setRowMenu(null)} />}
    {focusedLicense && <LicenseInspector
      id={inspectorId}
      license={focusedLicense}
      performance={focusedPerformance}
      masked={masked}
      identity={identity}
      focusTarget={inspectorFocusTarget}
      onOpen={() => { onOpen(focusedLicense, inspectorOpener.current ?? undefined); setFocusedLicenseId(null); }}
      onViewRewards={() => { onOpen(focusedLicense, inspectorOpener.current ?? undefined, "history"); setFocusedLicenseId(null); }}
      onClose={closeInspector}
    />}
    </div>
  </div>;
}
