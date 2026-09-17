import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Download, PackageOpen, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import type { LicenseGroup, LicensePendingRewards, LicenseRecord, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { licensePassEligibility } from "../lib/license-pass";
import { formatUptime } from "../lib/uptime-format";
import type { HistoryContext } from "./license-history";
import { LicenseAliasEditor } from "./license-alias-editor";
import { LicenseManagement } from "./license-management";
import { LicenseMessaging } from "./license-messaging";
import { LicenseInspector, type LicenseEvaluationState } from "./license-inspector";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { licenseRewardWindowToOperatorWindow, operatorWindowToLicenseRewardWindow, useOperatorContext } from "../lib/operator-context";
import { downloadCsv } from "../lib/csv";
import { licenseInventoryProgressLabel } from "../lib/license-directory-search";

type License = LicenseRecord;
type Performance = StatisticsOverview["licensePerformance"][number];
type StatusFilter = "all" | "reporting" | "available" | "unassigned" | "leased" | "bound" | "flagged" | "transit";
type SortKey = "alias" | "uptime" | "rewards" | "leaseEnd";
type RewardWindow = "24h" | "7d" | "30d" | "all";
type ActionKind = "alias" | "management" | "messaging";

/**
 * The complete account catalog one snapshot read returns: every projected
 * license plus the directory's own summary, groups and activation credits.
 *
 * The client cache holds this for seven days, so the table treats it as the
 * static half of what it renders and takes only uptime, reward windows,
 * leased/bound/flagged state and pending allocations from the live overlay.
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
};

export type LicenseInventorySnapshotStatus = {
  phase: "idle" | "building" | "ready" | "unavailable";
  progress: { indexedCount: number; providerTotal: number | null } | null;
  refreshing: boolean;
};

const normalize = (value: string | null | undefined) => value?.toLocaleLowerCase() ?? "";
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();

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

function isReporting(license: License) {
  return license.isOnline === true || license.validationLastSuccessAt != null;
}

function statusLabel(license: License, performance: Performance | undefined) {
  if (license.flagged === true) return "Flagged";
  if (performance && performance.ups24hMicros > 0) return "Earning";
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

function statusTone(label: string): "success" | "warning" | "info" | "muted" {
  if (label === "Earning" || label === "Reporting" || label === "Bound") return "success";
  if (label === "Flagged") return "warning";
  if (label === "Leased" || label === "In transit") return "info";
  return "muted";
}

function ActionDialog({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: ReactNode }) {
  const dialogRef = useRef<HTMLElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const controls = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], summary, textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]') ?? []).filter(element => element.getClientRects().length > 0);
    controls()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCloseRef.current();
      if (event.key !== "Tab") return;
      const elements = controls(), first = elements[0], last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKeyDown); document.body.style.overflow = previousOverflow; previousFocus?.focus(); };
  }, []);
  return <div className="action-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className="action-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={description ? descriptionId : undefined}>
      <header className="action-dialog-header">
        <div className="min-w-0"><h2 id={titleId} className="text-base font-semibold text-[var(--text-strong)]">{title}</h2>{description && <p id={descriptionId} className="mt-1 text-xs leading-5 text-[var(--text-muted)]">{description}</p>}</div>
        <Button variant="ghost" size="icon" aria-label="Close action dialog" onClick={onClose}><X size={18} aria-hidden="true" /></Button>
      </header>
      <div className="action-dialog-body">{children}</div>
    </section>
  </div>;
}

function FilterChip({ active, label, count: value, onClick }: { active: boolean; label: string; count: number | null; onClick: () => void }) {
  return <button type="button" className={`license-filter-chip${active ? " is-active" : ""}`} aria-pressed={active} onClick={onClick}><span className="license-chip-dot" aria-hidden="true" />{label}<span className="license-chip-count">{value == null ? "—" : value.toLocaleString()}</span></button>;
}

/**
 * One catalog row joined to its live overlay. Memoized because a filter or a
 * selection change re-renders the list, and that list is the whole inventory:
 * only the rows whose own inputs moved should render again.
 *
 * The default table carries the facts an operator scans for: identity, status,
 * uptime/health, rewards, lease end, and the open affordance.
 * Split, pending allocations, device metadata, attestation, and provider
 * identifiers stay in the inspector and the full license workspace so the row
 * stays calm when five thousand of them render at once.
 */
const LicenseRow = memo(function LicenseRow({ license, rowIndex, performance, selected, focused, rewardWindow, masked, now, onToggle, onFocus, onOpen }: { license: License; rowIndex: number; performance?: Performance; selected: boolean; focused: boolean; rewardWindow: RewardWindow; masked: boolean; now: number; onToggle: (id: string) => void; onFocus: (license: License) => void; onOpen: (license: License) => void }) {
  const stage = statusLabel(license, performance);
  const uptime = performance?.uptime7d ?? license.uptime;
  const reward = displayRewardValue(performance, rewardWindow);
  const maskedId = maskIdentifier(license.id, masked, 8, 6);
  const label = license.alias || maskedId;
  const assignment = license.isBound === true ? "Assigned" : license.isBound === false ? "Unassigned" : "Not reported";
  const leaseState = license.isLeased === true ? "Leased" : license.isLeased === false ? "Unleased" : "Lease not reported";
  const checkin = license.validationLastSuccessAt ? formatRelativeTime(license.validationLastSuccessAt, now) : null;
  return <div className={`license-grid license-row${selected ? " is-selected" : ""}${focused ? " is-focused" : ""}`} role="row" aria-rowindex={rowIndex}>
    <div className="license-cell license-select-cell" role="cell"><input type="checkbox" checked={selected} onChange={() => onToggle(license.id)} aria-label={`Select ${license.alias || maskedId}`} /></div>
    <div className="license-cell license-identity-cell" role="cell">
      <button type="button" className="license-identity-button min-h-11" onClick={() => onFocus(license)} aria-label={"Focus license " + label} aria-pressed={focused} title={maskedId}><span className="license-name">{license.alias || "Unnamed License"}</span><span className="license-subline">{maskedId}</span></button>
    </div>
    <div className="license-cell" role="cell"><Badge variant={statusTone(stage)}>{stage}</Badge><span className="license-cell-note">{assignment} · {leaseState}</span>{license.flagReason ? <span className="license-cell-note">{license.flagReason}</span> : null}</div>
    <div className="license-cell license-number-cell" role="cell"><span className={uptime == null ? "license-unavailable" : "license-number"}>{formatUptime(uptime)}</span><span className="license-cell-note">{checkin ? `Check-in ${checkin} · snapshot` : "Check-in not reported"}</span></div>
    <div className="license-cell license-number-cell" role="cell"><span className={reward == null ? "license-unavailable" : "license-number"}>{formatRewardsUsd(reward)}</span><span className="license-cell-note">UNO · {rewardWindow === "24h" ? "1D" : rewardWindow === "all" ? "All" : rewardWindow.toUpperCase()}</span></div>
    <div className="license-cell" role="cell"><span className="license-last-seen" title={license.leaseTo ? formatTimestampUtc(license.leaseTo) : undefined}>{formatDate(license.leaseTo)}</span><span className="license-cell-note">{license.isLeased === true ? "Lease ends" : "Lease end"}</span></div>
    <div className="license-cell license-row-action" role="cell"><Button variant="ghost" size="icon" onClick={() => onOpen(license)} aria-label={`Open license ${label} in full workspace`} title="Open full license workspace"><ArrowRight size={16} aria-hidden="true" /></Button></div>
  </div>;
});

export function LicenseInventory({ snapshot, snapshotStatus, performance = [], performanceUnavailable = performance.length === 0, performanceLoading = false, pendingRewards, pendingRewardsUnavailable = false, historyContext, identity, initialSelectedIds = [], onPrepareDistribution, onRefreshInventory, onOpen, onVisibleRowsChange, onAliasSaved }: {
  /** The complete account catalog, cached client-side for seven days. */
  snapshot: { data: LicenseInventorySnapshotView | null; loading: boolean; error?: string | null; partial?: boolean } | null;
  /** What the snapshot read is doing right now, so a build is never rendered as failure. */
  snapshotStatus: LicenseInventorySnapshotStatus;
  /** The complete fleet-performance scan, joined to the catalog by license ID. */
  performance?: StatisticsOverview["licensePerformance"];
  performanceUnavailable?: boolean;
  performanceLoading?: boolean;
  pendingRewards?: LicensePendingRewards | null;
  pendingRewardsUnavailable?: boolean;
  historyContext?: HistoryContext;
  /** Account identity that owns the ID-masking preference. Defaults to the history context. */
  identity?: string;
  /** Provider-reported sources the snapshot itself could not fill. */
  missing?: string[];
  /** Legacy parent wiring retained for compatibility; the inventory has no evaluation affordance. */
  evaluationByLicense?: Record<string, LicenseEvaluationState>;
  /** Legacy parent wiring retained for compatibility. */
  canEvaluate?: boolean;
  /** License Pass handoff prepared from this account, re-seeded into the selection on return. */
  initialSelectedIds?: string[];
  /** Hands the current selection to License Pass as a local, account-scoped preparation. */
  onPrepareDistribution?: (licenseIds: string[]) => void;
  /** Rebuilds the cached catalog. The Dashboard refresh never touches it. */
  onRefreshInventory: () => void;
  onOpen: (license: License) => void;
  /** Legacy parent wiring retained for compatibility. */
  onEvaluate?: (license: License) => void;
  /** Keeps the detail pager aligned with the filtered/sorted inventory. */
  onVisibleRowsChange?: (rows: License[]) => void;
  onAliasSaved?: (licenseId: string, alias: string) => void;
}) {
  const { context, updateContext } = useOperatorContext();
  const { masked, setMasked } = useLicenseIdsMasked(identity ?? historyContext?.identity ?? "anonymous");
  const [verifiedAliases, setVerifiedAliases] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(() => context.status as StatusFilter);
  const [sortBy, setSortBy] = useState<SortKey>("alias");
  const [rewardWindow, setRewardWindow] = useState<RewardWindow>(() => operatorWindowToLicenseRewardWindow(context.window));
  // Seeded synchronously so the handed-off rows are already checked on the
  // first paint, including the server render; the effect below keeps it in
  // step when the handoff or the catalog changes afterwards.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(initialSelectedIds));
  const [focusedLicenseId, setFocusedLicenseId] = useState<string | null>(null);
  const [action, setAction] = useState<ActionKind | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const scrollNoteId = useId();
  const emptyStateId = useId();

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
  const progressLabel = progress ? licenseInventoryProgressLabel(progress, { snapshotOnScreen: Boolean(snapshotData) }) : null;

  // The catalog is the cached half of every row; alias edits and the live
  // overlay fold in on top of it, so a badge, a count, a sort, or an action
  // gate reads the fresher provider value whenever one was returned.
  const performanceByLicense = useMemo(() => new Map(performance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [performance]);
  const inventory = useMemo(() => (snapshotData?.licenses ?? []).map(row => {
    const live = performanceByLicense.get(row.id);
    const alias = Object.hasOwn(verifiedAliases, row.id) ? verifiedAliases[row.id] : row.alias;
    const next = alias === row.alias ? row : { ...row, alias };
    if (!live) return next;
    return { ...next, isLeased: live.leased ?? next.isLeased, isBound: live.bound ?? next.isBound, flagged: live.flagged ?? next.flagged };
  }), [performanceByLicense, snapshotData?.licenses, verifiedAliases]);
  // Typing has to feel immediate, so the filter runs on the deferred query
  // while the keystroke itself stays synchronous.
  const deferredQuery = useDeferredValue(query);
  const normalizedQuery = deferredQuery.trim().toLocaleLowerCase();
  const searchPending = query !== deferredQuery;
  const inventoryIds = useMemo(() => new Set(inventory.map(row => row.id)), [inventory]);
  // The handoff and the catalog are compared as stable strings so a re-render
  // with an equal-but-new array cannot restart the selection seed.
  const inventoryIdKey = useMemo(() => inventory.map(row => row.id).sort().join(","), [inventory]);
  const handoffSelectionKey = useMemo(() => Array.from(new Set(initialSelectedIds)).sort().join(","), [initialSelectedIds]);
  const matchesStatus = (license: License) => statusFilter === "all"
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
  }).slice().sort((a, b) => {
    const performanceA = performanceByLicense.get(a.id); const performanceB = performanceByLicense.get(b.id);
    if (sortBy === "uptime") return (performanceB?.uptime7d ?? b.uptime ?? -1) - (performanceA?.uptime7d ?? a.uptime ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "rewards") return Number(displayRewardValue(performanceB, rewardWindow) ?? -1) - Number(displayRewardValue(performanceA, rewardWindow) ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "leaseEnd") return (a.leaseTo ? Date.parse(a.leaseTo) : Number.POSITIVE_INFINITY) - (b.leaseTo ? Date.parse(b.leaseTo) : Number.POSITIVE_INFINITY) || (a.alias ?? "").localeCompare(b.alias ?? "");
    return (a.alias ?? "").localeCompare(b.alias ?? "") || a.id.localeCompare(b.id);
  }), [inventory, normalizedQuery, performanceByLicense, rewardWindow, sortBy, statusFilter]);
  const focusedLicense = focusedLicenseId ? inventory.find(row => row.id === focusedLicenseId) : undefined;
  const focusedPerformance = focusedLicense ? performanceByLicense.get(focusedLicense.id) : undefined;
  const activeFilters = Number(Boolean(query.trim())) + Number(statusFilter !== "all");
  const allVisibleSelected = visibleInventory.length > 0 && visibleInventory.every(row => selectedIds.has(row.id));
  const someVisibleSelected = visibleInventory.some(row => selectedIds.has(row.id));
  const catalogReady = snapshotData !== null && phase !== "building" && phase !== "unavailable";

  useEffect(() => {
    onVisibleRowsChange?.(visibleInventory);
  }, [onVisibleRowsChange, visibleInventory]);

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
    const known = new Set(inventoryIdKey.split(",").filter(Boolean));
    setSelectedIds(new Set(handoffSelectionKey.split(",").filter(id => known.has(id))));
  }, [handoffSelectionKey, inventoryIdKey]);
  useEffect(() => { setStatusFilter(context.status as StatusFilter); }, [context.status]);
  useEffect(() => { setRewardWindow(operatorWindowToLicenseRewardWindow(context.window)); }, [context.window]);

  const toggleSelected = useCallback((id: string) => setSelectedIds(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; }), []);
  const toggleVisible = () => setSelectedIds(current => { const next = new Set(current); if (allVisibleSelected) visibleInventory.forEach(row => next.delete(row.id)); else visibleInventory.forEach(row => next.add(row.id)); return next; });
  const changeStatusFilter = (value: StatusFilter) => {
    setStatusFilter(value);
    // Available and Unassigned are inventory-local views over the complete
    // snapshot; the shared operator context only carries the statuses every
    // workspace understands, so those two stay out of the URL patch.
    if (value === "all" || value === "reporting" || value === "leased" || value === "bound" || value === "flagged" || value === "transit") updateContext({ status: value });
  };
  const changeRewardWindow = (value: RewardWindow) => { setRewardWindow(value); const nextWindow = licenseRewardWindowToOperatorWindow(value); if (nextWindow) updateContext({ window: nextWindow }); };
  const focusLicense = useCallback((license: License) => { setFocusedLicenseId(license.id); setAction(null); }, []);
  const clearFilters = () => { setQuery(""); changeStatusFilter("all"); };
  const handleAliasSaved = (alias: string) => { if (!focusedLicense) return; setVerifiedAliases(current => ({ ...current, [focusedLicense.id]: alias })); onAliasSaved?.(focusedLicense.id, alias); };
  const exportCsv = () => {
    const headers = ["license_id", "alias", "status", "uptime_7d", "reward_window", "reward", "is_bound", "is_leased", "is_online", "flagged", "last_checkin_snapshot", "lease_end"];
    const values = visibleInventory.map(row => {
      const performanceRow = performanceByLicense.get(row.id);
      const displayedReward = displayRewardValue(performanceRow, rewardWindow);
      return [row.id, row.alias ?? "", statusLabel(row, performanceRow), performanceRow?.uptime7d ?? row.uptime ?? "", rewardWindow, displayedReward == null ? "" : displayedReward.toString(), row.isBound ?? "", row.isLeased ?? "", row.isOnline ?? "", row.flagged ?? "", row.validationLastSuccessAt ?? "", row.leaseTo ?? ""];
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
      ["all", "All returned", catalogReady ? inventory.length : null],
      ["reporting", "Reporting · snapshot", catalogReady ? reporting : null],
      ["available", "Available", catalogReady ? available : null],
      ["unassigned", "Unassigned", catalogReady ? unassigned : null],
      ["leased", "Leased", catalogReady ? leased : null],
      ["bound", "Bound", catalogReady ? bound : null],
      ["flagged", "Flagged", catalogReady ? flagged : null],
      ["transit", "In transit · snapshot", catalogReady ? transit : null],
    ];
  }, [catalogReady, inventory]);
  const chipCountByKey = useMemo(() => new Map(chipCounts.map(([key, , value]) => [key, value])), [chipCounts]);

  const searchPlaceholder = inventory.length ? `Search all ${inventory.length.toLocaleString()} licenses by alias or last 4` : "Search licenses by alias or last 4";
  const actionPage = focusedLicense?.sourcePage ?? 1;
  const tableBusy = snapshotLoading || rebuilding || searchPending || performanceLoading;
  const liveSummaryDetail = performanceUnavailable ? "Snapshot data" : performanceLoading ? "Waiting for live refresh" : "Live refresh";
  const liveFreshnessDetail = performanceUnavailable
    ? "status, uptime, and rewards stay on snapshot values because the live scan is unavailable"
    : performanceLoading
      ? "status, uptime, and rewards stay on snapshot values until the live scan lands"
      : "status, uptime, and rewards use the live scan when returned";
  const emptyMessage = snapshotData == null
    ? snapshotUnavailable ? "The complete account inventory is unavailable right now." : rebuilding ? "Loading the complete account inventory… building index." : "Loading the complete account inventory…"
    : inventory.length && !visibleInventory.length ? "No returned licenses match these filters."
      : rebuilding ? "Loading the complete account inventory… building index."
      : inventory.length ? "No returned licenses match these filters."
        : "No licenses returned in the complete account snapshot.";
  const rowLabel = inventory.length
    ? `${visibleInventory.length.toLocaleString()} of ${inventory.length.toLocaleString()} licenses shown`
    : phase === "building"
      ? `${progress?.indexedCount.toLocaleString() ?? "0"}${progress?.providerTotal == null ? "" : ` of ${progress.providerTotal.toLocaleString()}`} licenses indexed so far`
        : providerTotal === 0 ? "0 licenses returned for this account"
        : `${providerTotal?.toLocaleString() ?? "0"} licenses returned in the complete snapshot`;

  return <div className="space-y-5">
    <MetricStrip label="License summary" items={[
      { label: "Total inventory", value: count(catalogReady ? providerTotal ?? inventory.length : null), details: catalogReady && snapshotAge ? [`Snapshot ${snapshotAge}`] : ["Snapshot pending"] },
      { label: "Available to pass", value: count(catalogReady ? chipCountByKey.get("available") : null), details: ["Unleased and unassigned", liveSummaryDetail] },
      { label: "Unassigned", value: count(catalogReady ? chipCountByKey.get("unassigned") : null), details: ["No device attached", liveSummaryDetail] },
      { label: "Leased", value: count(catalogReady ? chipCountByKey.get("leased") : null), details: [liveSummaryDetail] },
    ]} />
    <div className="license-workbench-layout">
    <Card className="license-ops-panel">
      <CardHeader className="license-ops-header"><div><CardTitle>License inventory</CardTitle><p className="panel-note mt-1">Search and prepare licenses from this account.</p></div><div className="license-header-actions"><Button variant="ghost" size="icon" onClick={onRefreshInventory} disabled={rebuilding} aria-label="Refresh inventory" title="Rebuild the cached account inventory snapshot"><RefreshCw size={16} aria-hidden="true" className={rebuilding ? "animate-spin" : undefined} /></Button><Button variant="ghost" size="icon" onClick={exportCsv} disabled={visibleInventory.length === 0} aria-label="Export CSV" title="Export the filtered rows as CSV"><Download size={16} aria-hidden="true" /></Button></div></CardHeader>
      <CardContent>
        <div className="license-rail" role="search" aria-label="License inventory filters">
        <div className="license-filter-bar"><label className="license-search-field"><span className="sr-only">Search all licenses by alias, ID, node, or device</span><Input aria-label="Search all licenses by alias, ID, node, or device" name="license-search" autoComplete="off" type="search" placeholder={searchPlaceholder} value={query} onChange={event => setQuery(event.target.value)} /><Search className="license-search-icon" size={16} aria-hidden="true" /></label><label className="license-sort-field"><span>Sort</span><select aria-label="Sort licenses" className="ui-select" value={sortBy} onChange={event => setSortBy(event.target.value as SortKey)}><option value="alias">Alias</option><option value="uptime">Highest uptime</option><option value="rewards">Highest rewards</option><option value="leaseEnd">Lease ending soon</option></select></label><label className="inline-flex min-h-10 items-center gap-2 text-xs text-[var(--text-muted)]"><input type="checkbox" checked={masked} onChange={event => setMasked(event.target.checked)} aria-label="Mask license IDs" />Mask IDs</label>{activeFilters > 0 && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear <X size={14} aria-hidden="true" /></Button>}</div>
        <div className="license-chip-row" role="group" aria-label="Filter licenses by status">{chipCounts.map(([key, label, value]) => <FilterChip key={key} active={statusFilter === key} label={label} count={value} onClick={() => changeStatusFilter(key)} />)}</div>
        <div className="license-rail-row license-rail-secondary"><div className="license-window-tabs" role="group" aria-label="Reward window"><button type="button" aria-pressed={rewardWindow === "24h"} onClick={() => changeRewardWindow("24h")}>1D</button><button type="button" aria-pressed={rewardWindow === "7d"} onClick={() => changeRewardWindow("7d")}>7D</button><button type="button" aria-pressed={rewardWindow === "30d"} onClick={() => changeRewardWindow("30d")}>30D</button><button type="button" aria-pressed={rewardWindow === "all"} onClick={() => changeRewardWindow("all")}>All</button></div><span className="license-view-label">Reward window · UNO</span></div>
        </div>
        {selectedIds.size > 0 && <div className="license-action-bar" role="group" aria-label="Selected license actions"><div className="license-selection-summary"><span>{`${selectedIds.size.toLocaleString()} selected`}</span><span className="panel-note">{visibleInventory.length.toLocaleString()} of {inventory.length.toLocaleString()} matching</span><Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>Clear</Button></div><div className="license-bulk-actions"><Button className="license-action-button license-action-primary" variant="default" size="sm" disabled={!onPrepareDistribution} title="Hand the selected licenses to License Pass as a local, account-scoped preparation. No provider request is sent and no lease is created." onClick={() => onPrepareDistribution?.(Array.from(selectedIds))}><PackageOpen size={14} aria-hidden="true" />Prepare distribution</Button></div></div>}
        {rebuilding && <p role="status" className="loading-line mb-3">{progressLabel ?? "Loading the complete account inventory…"}</p>}
        {searchPending && !rebuilding && <p role="status" className="loading-line mb-3">Updating local filters…</p>}
        {snapshotUnavailable && <p role="alert" className="state-callout mb-3 p-3 text-sm">The complete account inventory is unavailable right now. Refresh the inventory to rebuild the snapshot.</p>}
        {snapshotPartial && snapshotData && !rebuilding && <p role="status" className="state-callout mb-3 p-3 text-sm">Some inventory metadata is unavailable; the complete license rows remain usable.</p>}
        {performanceLoading && !performanceUnavailable && <p role="status" className="loading-line mb-3">Loading the live status, uptime, and reward overlay…</p>}
        {snapshot?.error && snapshotData && phase === "ready" && !rebuilding && <p role="status" className="state-callout mb-3 p-3 text-sm">The inventory refresh could not be confirmed. Showing the previous complete snapshot; try Refresh inventory again when the provider is available.</p>}
        {performanceUnavailable && <p role="status" className="state-callout mb-3 p-3 text-sm">The live overlay is unavailable; showing snapshot values.</p>}
        <div className="license-table-meta"><span>{rowLabel}</span></div>
        <div className="license-freshness" role="note" aria-label="Inventory data freshness"><span><strong>Snapshot</strong> {snapshotAge ? `captured ${snapshotAge}` : "time not reported"} · complete account catalog and check-ins are reused until rebuild; <strong>Live overlay</strong> {liveSummaryDetail} · {liveFreshnessDetail}. Provider-reported UNO rewards remain unavailable when not returned, and snapshot check-ins may be up to seven days old.</span></div>
        <p id={scrollNoteId} className="license-table-scroll-note">The inventory scrolls inside its own frame; use it to reach status, uptime/health, rewards, lease end, and open controls without moving the page.</p>
        <div className="license-table-wrap" role="table" tabIndex={0} aria-describedby={`${scrollNoteId}${visibleInventory.length ? "" : ` ${emptyStateId}`}`} aria-label="License inventory table" aria-busy={tableBusy ? true : undefined} aria-rowcount={visibleInventory.length + 1} aria-colcount={7}>
          <div className="license-grid license-table-head" role="row" aria-rowindex={1}><div className="license-cell license-select-cell" role="columnheader"><input ref={headerCheckbox} type="checkbox" checked={allVisibleSelected} onChange={toggleVisible} disabled={visibleInventory.length === 0} aria-label={`Select all ${visibleInventory.length.toLocaleString()} licenses matching the current filters`} /></div><div className="license-cell" role="columnheader">License</div><div className="license-cell" role="columnheader">Status</div><div className="license-cell" role="columnheader">Uptime / health</div><div className="license-cell" role="columnheader">Rewards · {rewardWindow === "24h" ? "1D" : rewardWindow === "all" ? "All" : rewardWindow.toUpperCase()}</div><div className="license-cell" role="columnheader">Lease end</div><div className="license-cell" role="columnheader"><span className="sr-only">Open</span></div></div>
          {visibleInventory.length
            ? visibleInventory.map((row, index) => <LicenseRow key={row.id} license={row} rowIndex={index + 2} performance={performanceByLicense.get(row.id)} selected={selectedIds.has(row.id)} focused={focusedLicenseId === row.id} rewardWindow={rewardWindow} masked={masked} now={now} onToggle={toggleSelected} onFocus={focusLicense} onOpen={onOpen} />)
            : null}
        </div>
        {!visibleInventory.length && <div id={emptyStateId} className="license-empty-state" role="status" aria-live="polite">{emptyMessage}</div>}
      </CardContent>
    </Card>
    {focusedLicense ? <LicenseInspector license={focusedLicense} performance={focusedPerformance} pendingRewards={pendingRewards} pendingRewardsUnavailable={pendingRewardsUnavailable} masked={masked} onOpen={() => onOpen(focusedLicense)} onAction={kind => setAction(kind)} /> : <Card className="license-inspector license-inspector-empty"><CardHeader><CardTitle>Quick inspector</CardTitle></CardHeader><CardContent><div className="license-inspector-empty-copy"><SlidersHorizontal size={17} aria-hidden="true" /><p>Click a license identity to inspect its key facts and review actions beside the inventory.</p></div></CardContent></Card>}
    </div>
    {action && focusedLicense && <ActionDialog title={action === "alias" ? "Set license alias" : action === "management" ? "Review license settings and lease actions" : "Message the ULO for this license"} description={`${focusedLicense.alias || "Unnamed License"} · ${maskIdentifier(focusedLicense.id, masked, 8, 6)}. Review the current account-scoped record before any action.`} onClose={() => setAction(null)}>{action === "alias" && historyContext ? <LicenseAliasEditor licenseId={focusedLicense.id} currentAlias={focusedLicense.alias ?? ""} page={actionPage} onSaved={handleAliasSaved} onUnauthorized={historyContext.onUnauthorized} /> : action === "management" && historyContext ? <LicenseManagement licenseId={focusedLicense.id} page={actionPage} reportedUptime={focusedPerformance?.uptime7d ?? focusedLicense.uptime} {...historyContext} /> : action === "messaging" && historyContext && focusedLicense.isLeased === true ? <LicenseMessaging licenseId={focusedLicense.id} page={actionPage} licenseAlias={focusedLicense.alias} {...historyContext} /> : <p className="panel-note">This action is unavailable until account context is loaded.</p>}</ActionDialog>}
  </div>;
}
