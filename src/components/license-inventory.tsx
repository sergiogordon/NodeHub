import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Download, Filter, LoaderCircle, MessageSquare, MoreHorizontal, PackageOpen, Radar, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import type { LicenseGroup, LicensePendingRewards, LicenseRecord, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, maskIdentifier, useLicenseIdsMasked } from "../lib/license-display";
import { deriveUloMicros, shareLabel } from "../lib/license-share";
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
type RewardWindow = "24h" | "7d" | "14d" | "30d" | "90d" | "all";
type ShareView = "uno" | "ulo";
type NewlyLeasedWindow = "24h" | "7d" | "30d";
type ActionKind = "alias" | "management" | "messaging" | "group" | "diagnostics";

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

function displayRewardValue(performance: Performance | undefined, license: License, window: RewardWindow, share: ShareView) {
  const reported = rewardValue(performance, window);
  return share === "ulo" ? deriveUloMicros(reported, license.distribution) : reported;
}

function hasMicros(value: string | number | null | undefined) {
  if (value == null || value === "") return false;
  try {
    return BigInt(value) > 0n;
  } catch {
    return false;
  }
}

function isWithinWindow(value: string | null | undefined, window: NewlyLeasedWindow | null, now: number) {
  if (!window || !value) return false;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  const age = now - timestamp;
  const duration = window === "24h" ? 24 * 60 * 60 * 1000 : window === "7d" ? 7 * 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000;
  return age >= 0 && age <= duration;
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
  // was never returned is left as unreported so the reduced stage column cannot
  // imply the license is free when the provider said nothing.
  if (license.isBound === false) return "Unassigned";
  return "Not reported";
}

function statusTone(label: string): "success" | "warning" | "info" | "muted" {
  if (label === "Earning" || label === "Reporting" || label === "Bound") return "success";
  if (label === "Flagged") return "warning";
  if (label === "Leased" || label === "In transit") return "info";
  return "muted";
}

/**
 * Lease Evaluation only ever answers for a license that is leased and bound to
 * a running device, so the affordance is offered on exactly those rows and the
 * verdict wording stays the same on the list and the detail header.
 */
function evaluableLicense(license: License, canEvaluate?: boolean) {
  return canEvaluate ?? (license.isLeased === true && license.isBound === true);
}

function evaluationLabel(state: LicenseEvaluationState | undefined) {
  if (!state || state.status === "idle") return null;
  if (state.status === "checking") return "Checking…";
  if (state.status === "healthy") return "Healthy";
  if (state.status === "proxy") return "Proxy detected";
  if (state.status === "rate-limited") return "Rate limited";
  return "Evaluation unavailable";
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
 * The default table carries the seven facts an operator scans for: identity,
 * stage, assignment, health, rewards, lease activity, and the open affordance.
 * Split, pending allocations, device metadata, attestation, and provider
 * identifiers stay in the inspector and the full license workspace so the row
 * stays calm when five thousand of them render at once.
 */
const LicenseRow = memo(function LicenseRow({ license, rowIndex, performance, selected, rewardWindow, share, masked, evaluation, canEvaluate, now, onToggle, onOpen, onEvaluate }: { license: License; rowIndex: number; performance?: Performance; selected: boolean; rewardWindow: RewardWindow; share: ShareView; masked: boolean; evaluation?: LicenseEvaluationState; canEvaluate?: boolean; now: number; onToggle: (id: string) => void; onOpen: (license: License) => void; onEvaluate?: (license: License) => void }) {
  const stage = statusLabel(license, performance);
  const uptime = performance?.uptime7d ?? license.uptime;
  const reward = displayRewardValue(performance, license, rewardWindow, share);
  const verdict = evaluationLabel(evaluation);
  const evaluable = evaluableLicense(license, canEvaluate);
  const maskedId = maskIdentifier(license.id, masked, 8, 6);
  const label = license.alias || maskedId;
  const assignment = license.isBound === true ? "Assigned" : license.isBound === false ? "Unassigned" : "Not reported";
  const leaseState = license.isLeased === true ? "Leased" : license.isLeased === false ? "Unleased" : "Lease not reported";
  const checkin = license.validationLastSuccessAt ? formatRelativeTime(license.validationLastSuccessAt, now) : null;
  return <div className={`license-grid license-row${selected ? " is-selected" : ""}`} role="row" aria-rowindex={rowIndex}>
    <div className="license-cell license-select-cell" role="cell"><input type="checkbox" checked={selected} onChange={() => onToggle(license.id)} aria-label={`Select ${license.alias || maskedId}`} /></div>
    <div className="license-cell license-identity-cell" role="cell">
      <button type="button" className="license-identity-button min-h-11" onClick={() => onOpen(license)} aria-label={"Open license " + label} title={maskedId}><span className="license-name">{license.alias || "Unnamed License"}</span><span className="license-subline">{maskedId}</span></button>
    </div>
    <div className="license-cell" role="cell"><Badge variant={statusTone(stage)}>{stage}</Badge>{license.flagReason ? <span className="license-cell-note">{license.flagReason}</span> : verdict ? <span className={"license-cell-note license-eval-note is-" + (evaluation?.status ?? "idle")}>{verdict}</span> : null}</div>
    <div className="license-cell" role="cell"><span className={license.isBound == null ? "license-unavailable" : "license-last-seen"}>{assignment}</span><span className="license-cell-note">{leaseState}</span></div>
    <div className="license-cell license-number-cell" role="cell"><span className={uptime == null ? "license-unavailable" : "license-number"}>{formatUptime(uptime)}</span><span className="license-cell-note">{checkin ? `Check-in ${checkin} · snapshot` : "Check-in not reported"}</span></div>
    <div className="license-cell license-number-cell" role="cell"><span className={reward == null ? "license-unavailable" : "license-number"}>{formatRewardsUsd(reward)}</span><span className="license-cell-note">{share === "ulo" ? "ULO est. · " : "UNO · "}{rewardWindow === "24h" ? "1D" : rewardWindow === "all" ? "All" : rewardWindow.toUpperCase()}</span></div>
    <div className="license-cell" role="cell"><span className="license-last-seen" title={license.leaseTo ? formatTimestampUtc(license.leaseTo) : undefined}>{formatDate(license.leaseTo)}</span><span className="license-cell-note">{license.isLeased === true ? "Lease ends" : "Lease end"}</span></div>
    <div className="license-cell license-row-action" role="cell">{evaluable && <Button variant="ghost" size="icon" onClick={() => onEvaluate?.(license)} disabled={!onEvaluate || evaluation?.status === "checking"} aria-label={`Evaluate ${label}`} title={onEvaluate ? "Check where this leased license last connected from" : "Evaluation is wired by the dashboard shell"}>{evaluation?.status === "checking" ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Radar size={16} aria-hidden="true" />}</Button>}<Button variant="ghost" size="icon" onClick={() => onOpen(license)} aria-label={`Open actions for ${label}`}><ArrowRight size={16} aria-hidden="true" /></Button></div>
  </div>;
});

export function LicenseInventory({ snapshot, snapshotStatus, performance = [], performanceUnavailable = performance.length === 0, performanceLoading = false, pendingRewards, pendingRewardsUnavailable = false, historyContext, identity, missing = [], evaluationByLicense, canEvaluate, initialSelectedIds = [], onPrepareDistribution, onRefreshInventory, onOpen, onEvaluate, onVisibleRowsChange, onAliasSaved }: {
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
  /** Per-license Lease Evaluation verdicts, keyed by license ID. */
  evaluationByLicense?: Record<string, LicenseEvaluationState>;
  /** Overrides the leased-and-bound gate on the per-row Evaluate affordance. */
  canEvaluate?: boolean;
  /** License Pass handoff prepared from this account, re-seeded into the selection on return. */
  initialSelectedIds?: string[];
  /** Hands the current selection to License Pass as a local, account-scoped preparation. */
  onPrepareDistribution?: (licenseIds: string[]) => void;
  /** Rebuilds the cached catalog. The Dashboard refresh never touches it. */
  onRefreshInventory: () => void;
  onOpen: (license: License) => void;
  /** Runs the provider-gated Lease Evaluation check for one license. */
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
  const [share, setShare] = useState<ShareView>("uno");
  const [pendingOnly, setPendingOnly] = useState(false);
  const [unlockScheduledOnly, setUnlockScheduledOnly] = useState(false);
  const [newlyLeasedWindow, setNewlyLeasedWindow] = useState<NewlyLeasedWindow | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [attestedOnly, setAttestedOnly] = useState(false);
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [inTransitOnly, setInTransitOnly] = useState(false);
  // Seeded synchronously so the handed-off rows are already checked on the
  // first paint, including the server render; the effect below keeps it in
  // step when the handoff or the catalog changes afterwards.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(initialSelectedIds));
  const [action, setAction] = useState<ActionKind | null>(null);
  const [groupNotice, setGroupNotice] = useState(false);
  const [groupQuery, setGroupQuery] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const scrollNoteId = useId();
  const emptyStateId = useId();

  const snapshotData = snapshot?.data ?? null;
  const snapshotPartial = snapshot?.partial === true;
  const snapshotGroups = snapshotData?.groups ?? [];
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
  const hasDistribution = useMemo(() => inventory.some(row => row.distribution != null), [inventory]);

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
    const pendingAmount = pendingRewards?.pendingByLicense[row.id];
    const pendingUnlock = pendingRewards?.pendingUnlocks?.byLicense[row.id];
    const matchesPending = !pendingOnly || (pendingRewards ? hasMicros(pendingAmount) : false);
    const matchesUnlock = !unlockScheduledOnly || pendingUnlock?.unlockState === "scheduled";
    const matchesNewLease = !newlyLeasedWindow || isWithinWindow(row.leaseFrom, newlyLeasedWindow, now);
    return matchesQuery && matchesStatus(row) && matchesPending && matchesUnlock && matchesNewLease && (!attestedOnly || row.attested === true) && (!onlineOnly || row.isOnline === true) && (!inTransitOnly || row.inTransit === true);
  }).slice().sort((a, b) => {
    const performanceA = performanceByLicense.get(a.id); const performanceB = performanceByLicense.get(b.id);
    if (sortBy === "uptime") return (performanceB?.uptime7d ?? b.uptime ?? -1) - (performanceA?.uptime7d ?? a.uptime ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "rewards") return Number(displayRewardValue(performanceB, b, rewardWindow, share) ?? -1) - Number(displayRewardValue(performanceA, a, rewardWindow, share) ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "leaseEnd") return (a.leaseTo ? Date.parse(a.leaseTo) : Number.POSITIVE_INFINITY) - (b.leaseTo ? Date.parse(b.leaseTo) : Number.POSITIVE_INFINITY) || (a.alias ?? "").localeCompare(b.alias ?? "");
    return (a.alias ?? "").localeCompare(b.alias ?? "") || a.id.localeCompare(b.id);
  }), [attestedOnly, inTransitOnly, inventory, newlyLeasedWindow, normalizedQuery, now, onlineOnly, pendingOnly, pendingRewards, performanceByLicense, rewardWindow, share, sortBy, statusFilter, unlockScheduledOnly]);
  const selectedRows = inventory.filter(row => selectedIds.has(row.id));
  const selected = selectedRows.length === 1 ? selectedRows[0] : undefined;
  const selectedPerformance = selected ? performanceByLicense.get(selected.id) : undefined;
  const activeFilters = Number(Boolean(query.trim())) + Number(statusFilter !== "all") + Number(attestedOnly) + Number(onlineOnly) + Number(inTransitOnly) + Number(pendingOnly) + Number(unlockScheduledOnly) + Number(Boolean(newlyLeasedWindow));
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
  // Coming back from License Pass restores the rows this account handed off, and
  // an account switch or a rebuilt catalog re-seeds instead of leaking the old
  // selection forward. Manual picks survive until the handoff or catalog moves.
  useEffect(() => {
    const known = new Set(inventoryIdKey.split(",").filter(Boolean));
    setSelectedIds(new Set(handoffSelectionKey.split(",").filter(id => known.has(id))));
  }, [handoffSelectionKey, inventoryIdKey]);
  useEffect(() => { setStatusFilter(context.status as StatusFilter); }, [context.status]);
  useEffect(() => { setRewardWindow(operatorWindowToLicenseRewardWindow(context.window)); }, [context.window]);
  useEffect(() => {
    if (!pendingRewards) {
      setPendingOnly(false);
      setUnlockScheduledOnly(false);
    }
  }, [pendingRewards]);
  useEffect(() => {
    if (!hasDistribution && share !== "uno") setShare("uno");
  }, [hasDistribution, share]);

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
  const clearFilters = () => { setQuery(""); changeStatusFilter("all"); setAttestedOnly(false); setOnlineOnly(false); setInTransitOnly(false); setPendingOnly(false); setUnlockScheduledOnly(false); setNewlyLeasedWindow(null); };
  const handleAliasSaved = (alias: string) => { if (!selected) return; setVerifiedAliases(current => ({ ...current, [selected.id]: alias })); onAliasSaved?.(selected.id, alias); };
  const exportCsv = () => {
    const headers = ["license_id", "alias", "stage", "uptime_7d", "split_uno_pct", "split_ulo_pct", "reward_view", "reward_window", "reward", "reward_estimate", "pending_reward", "pending_unlock_state", "pending_unlock_at", "is_bound", "is_leased", "is_online", "flagged", "last_checkin_snapshot", "lease_end"];
    const values = visibleInventory.map(row => {
      const performanceRow = performanceByLicense.get(row.id);
      const pending = pendingRewards?.pendingByLicense[row.id] ?? (pendingRewards ? "0" : "");
      const unlock = pendingRewards?.pendingUnlocks?.byLicense[row.id];
      const displayedReward = displayRewardValue(performanceRow, row, rewardWindow, share);
      return [row.id, row.alias ?? "", statusLabel(row, performanceRow), performanceRow?.uptime7d ?? row.uptime ?? "", row.distribution?.unoPercentage ?? "", row.distribution?.uloPercentage ?? "", shareLabel(share, row.distribution), rewardWindow, displayedReward == null ? "" : displayedReward.toString(), share === "ulo" ? "true" : "false", pending, unlock?.unlockState ?? "", unlock?.nextUnlockAt ?? "", row.isBound ?? "", row.isLeased ?? "", row.isOnline ?? "", row.flagged ?? "", row.validationLastSuccessAt ?? "", row.leaseTo ?? ""];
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
  const matchedGroups = useMemo(() => { const value = groupQuery.trim().toLocaleLowerCase(); return value ? snapshotGroups.filter(group => normalize(group.name).includes(value)) : snapshotGroups; }, [groupQuery, snapshotGroups]);
  const groupsLoading = !snapshotData || phase === "building";
  const groupsUnavailable = snapshotUnavailable || snapshotData?.groupsError != null || (missing.includes("licenses.groups") && !groupsLoading);
  const actionPage = selected?.sourcePage ?? 1;
  const tableBusy = snapshotLoading || rebuilding || searchPending || performanceLoading;
  const liveSummaryDetail = performanceUnavailable ? "Snapshot data" : performanceLoading ? "Waiting for live refresh" : "Live refresh";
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
      <CardHeader className="license-ops-header"><div><CardTitle>License inventory</CardTitle><p className="panel-note mt-1">Every license in this account, loaded once from the cached inventory snapshot and joined to live metrics.</p></div><div className="license-header-actions"><Button variant="ghost" size="icon" onClick={onRefreshInventory} disabled={rebuilding} aria-label="Refresh inventory" title="Rebuild the cached account inventory snapshot"><RefreshCw size={16} aria-hidden="true" className={rebuilding ? "animate-spin" : undefined} /></Button><Button variant="ghost" size="icon" onClick={exportCsv} disabled={visibleInventory.length === 0} aria-label="Export CSV" title="Export the filtered rows as CSV"><Download size={16} aria-hidden="true" /></Button></div></CardHeader>
      <CardContent>
        <div className="license-rail" role="search" aria-label="License inventory filters">
        <div className="license-filter-bar"><label className="license-search-field"><span className="sr-only">Search all licenses by alias, ID, node, or device</span><Input aria-label="Search all licenses by alias, ID, node, or device" name="license-search" autoComplete="off" type="search" placeholder={searchPlaceholder} value={query} onChange={event => setQuery(event.target.value)} /><Search className="license-search-icon" size={16} aria-hidden="true" /></label><label className="license-sort-field"><span>Sort</span><select aria-label="Sort licenses" className="ui-select" value={sortBy} onChange={event => setSortBy(event.target.value as SortKey)}><option value="alias">Alias</option><option value="uptime">Highest uptime</option><option value="rewards">Highest rewards</option><option value="leaseEnd">Lease ending soon</option></select></label><Button variant="ghost" size="sm" onClick={() => setAdvancedOpen(value => !value)} aria-expanded={advancedOpen} title="Snapshot-only filters and column notes"><Filter size={14} aria-hidden="true" />Filters{activeFilters > 0 && <span className="license-filter-count">{activeFilters}</span>}</Button>{activeFilters > 0 && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear <X size={14} aria-hidden="true" /></Button>}</div>
        <div className="license-chip-row" role="group" aria-label="Filter licenses by status">{chipCounts.map(([key, label, value]) => <FilterChip key={key} active={statusFilter === key} label={label} count={value} onClick={() => changeStatusFilter(key)} />)}</div>
        <div className="license-rail-row license-rail-secondary"><div className="license-window-tabs" role="group" aria-label="Reward window"><button type="button" aria-pressed={rewardWindow === "24h"} onClick={() => changeRewardWindow("24h")}>1D</button><button type="button" aria-pressed={rewardWindow === "7d"} onClick={() => changeRewardWindow("7d")}>7D</button><span className="license-window-tab inline-flex min-h-8 min-w-10 items-center justify-center rounded-md px-2 text-[11px] font-semibold text-[var(--text-subtle)] opacity-60" role="note" title="A 14-day license performance value was not returned">14D</span><button type="button" aria-pressed={rewardWindow === "30d"} onClick={() => changeRewardWindow("30d")}>30D</button><span className="license-window-tab inline-flex min-h-8 min-w-10 items-center justify-center rounded-md px-2 text-[11px] font-semibold text-[var(--text-subtle)] opacity-60" role="note" title="A 90-day license performance value was not returned">90D</span><button type="button" aria-pressed={rewardWindow === "all"} onClick={() => changeRewardWindow("all")}>All</button></div><span className="license-view-label">View</span><div className="license-window-tabs" role="group" aria-label="Reward share view"><button type="button" aria-pressed={share === "uno"} onClick={() => setShare("uno")} title={shareLabel("uno", undefined)}>UNO</button><button type="button" aria-pressed={share === "ulo"} disabled={!hasDistribution} onClick={() => setShare("ulo")} title={hasDistribution ? "ULO · estimated from the returned license split" : "ULO estimate unavailable until a license split is returned"}>ULO est.</button></div><span className="license-rail-sep" aria-hidden="true" /><span className="license-group-summary"><span className="license-chip-dot" aria-hidden="true" />{snapshotGroups.length ? `${snapshotGroups.length} groups in snapshot` : groupsUnavailable ? "Groups unavailable" : groupsLoading ? "Groups loading…" : "No groups returned"}</span><Button variant="ghost" size="sm" onClick={() => { setGroupNotice(true); setAction("group"); }}><MoreHorizontal size={14} aria-hidden="true" />Groups</Button></div>
        {advancedOpen && <div className="license-advanced-filters" aria-label="Additional license filters"><label><input type="checkbox" checked={pendingOnly} disabled={!pendingRewards} onChange={event => setPendingOnly(event.target.checked)} />Has pending rewards{!pendingRewards && <span className="panel-note"> · unavailable</span>}</label><label><input type="checkbox" checked={unlockScheduledOnly} disabled={!pendingRewards?.pendingUnlocks} onChange={event => setUnlockScheduledOnly(event.target.checked)} />Unlock scheduled{!pendingRewards?.pendingUnlocks && <span className="panel-note"> · not returned</span>}</label><label>Newly leased <select aria-label="Newly leased window" className="ui-select" value={newlyLeasedWindow ?? ""} onChange={event => setNewlyLeasedWindow((event.target.value || null) as NewlyLeasedWindow | null)}><option value="">Any lease start</option><option value="24h">Last 24 hours</option><option value="7d">Last 7 days</option><option value="30d">Last 30 days</option></select></label><label><input type="checkbox" checked={onlineOnly} onChange={event => setOnlineOnly(event.target.checked)} />Online only (snapshot)</label><label><input type="checkbox" checked={attestedOnly} onChange={event => setAttestedOnly(event.target.checked)} />Attested only</label><label><input type="checkbox" checked={inTransitOnly} onChange={event => setInTransitOnly(event.target.checked)} />In transit only (snapshot)</label><label><input type="checkbox" checked={masked} onChange={event => setMasked(event.target.checked)} />Mask IDs</label><span className="panel-note">Filters run locally across the complete cached snapshot. “Newly leased” uses the provider-reported lease start in this snapshot; it is not an inferred lease event. ULO values are estimates from the returned split.</span><span className="panel-note">Rewards are provider-reported UNO values and stay blank when the provider did not return them. Last check-in is cached snapshot data and can be up to seven days old. Unlock timing stays unavailable when the provider did not return a verifiable date.</span></div>}
        </div>
        <div className="license-action-bar" role="group" aria-label="Selected license actions"><div className="license-selection-summary"><input ref={headerCheckbox} type="checkbox" checked={allVisibleSelected} onChange={toggleVisible} aria-label={`Select all ${visibleInventory.length.toLocaleString()} licenses matching the current filters`} /><span>{selectedIds.size ? `${selectedIds.size.toLocaleString()} selected` : "Select licenses"}</span><span className="panel-note">{visibleInventory.length.toLocaleString()} of {inventory.length.toLocaleString()} filtered</span>{selectedIds.size > 0 && <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>Clear</Button>}</div><div className="license-bulk-actions"><Button className="license-action-button license-action-primary" variant="default" size="sm" disabled={selectedIds.size === 0 || !onPrepareDistribution} title="Hand the selected licenses to License Pass as a local, account-scoped preparation. No provider request is sent and no lease is created." onClick={() => onPrepareDistribution?.(Array.from(selectedIds))}><PackageOpen size={14} aria-hidden="true" />Prepare distribution</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("management")}><SlidersHorizontal size={14} aria-hidden="true" />Edit settings</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected || selected?.isLeased !== true} onClick={() => setAction("management")}>Revoke lease</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("alias")}>Set alias</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected || selected?.isLeased !== true} title={selected?.isLeased === true ? "Open the lease-scoped ULO conversation" : "Messaging is available only for an active lease"} onClick={() => setAction("messaging")}><MessageSquare size={14} aria-hidden="true" />Message ULO</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected || !evaluableLicense(selected, canEvaluate) || !onEvaluate || evaluationByLicense?.[selected.id]?.status === "checking"} title="Evaluation remains unavailable until a provider privacy and route contract is verified" onClick={() => selected && onEvaluate?.(selected)}><Radar size={14} aria-hidden="true" />Evaluate</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("group")}>Add to group</Button><span role="note" className="panel-note license-action-boundary" title="Creating leases is not available until the provider write contract is verified">Create leases unavailable</span></div></div>
        {rebuilding && <p role="status" className="loading-line mb-3">{progressLabel ?? "Loading the complete account inventory…"}</p>}
        {searchPending && !rebuilding && <p role="status" className="loading-line mb-3">Updating local filters…</p>}
        {snapshotUnavailable && <p role="alert" className="state-callout mb-3 p-3 text-sm">The complete account inventory is unavailable right now. Refresh the inventory to rebuild the snapshot.</p>}
        {snapshotPartial && snapshotData && !rebuilding && <p role="status" className="state-callout mb-3 p-3 text-sm">Some inventory metadata is unavailable. The complete license rows remain usable, and missing totals or groups will be retried on the next inventory refresh.</p>}
        {performanceLoading && !performanceUnavailable && <p role="status" className="loading-line mb-3">Loading live uptime, stage, and reward values… snapshot values remain visible until the scan completes.</p>}
        {snapshot?.error && snapshotData && phase === "ready" && !rebuilding && <p role="status" className="state-callout mb-3 p-3 text-sm">The inventory refresh could not be confirmed. Showing the previous complete snapshot; try Refresh inventory again when the provider is available.</p>}
        {performanceUnavailable && <p role="status" className="state-callout mb-3 p-3 text-sm">Live uptime, stage, and reward values are unavailable right now. Those columns fall back to the cached snapshot and may be stale.</p>}
        <div className="license-table-meta"><span>{rowLabel}</span><span className="panel-note">{snapshotAge ? `Snapshot captured ${snapshotAge} · last check-in is snapshot data` : "Snapshot time not reported · last check-in is snapshot data"}</span></div>
        <div className="license-freshness" role="note" aria-label="Inventory data freshness"><span><strong>Snapshot</strong> {snapshotAge ? `captured ${snapshotAge}` : "time not reported"} · the complete catalog is read once and reused until a rebuild.</span><span><strong>Live overlay</strong> {liveSummaryDetail} · {performanceUnavailable ? "uptime, stage, and rewards stay on cached snapshot values because the live fleet scan is unavailable." : performanceLoading ? "uptime, stage, and rewards stay on cached snapshot values until the live fleet scan lands." : "uptime, stage, and rewards come from the live fleet scan."}</span></div>
        <p id={scrollNoteId} className="license-table-scroll-note">The inventory scrolls inside its own frame; use it to reach the stage, assignment, health, reward, and lease columns without moving the page. Split, pending allocations, device metadata, attestation, and provider identifiers stay in the inspector and the full license workspace. Last check-in comes from the cached snapshot and can be up to seven days old.</p>
        <div className="license-table-wrap" role="table" tabIndex={0} aria-describedby={`${scrollNoteId}${visibleInventory.length ? "" : ` ${emptyStateId}`}`} aria-label="License inventory table" aria-busy={tableBusy ? true : undefined} aria-rowcount={visibleInventory.length + 1} aria-colcount={8}>
          <div className="license-grid license-table-head" role="row" aria-rowindex={1}><div className="license-cell license-select-cell" role="columnheader"><span className="sr-only">Select</span></div><div className="license-cell" role="columnheader">License</div><div className="license-cell" role="columnheader">Stage</div><div className="license-cell" role="columnheader">Assignment</div><div className="license-cell" role="columnheader">Health</div><div className="license-cell" role="columnheader" title={shareLabel(share, undefined)}>Rewards · {rewardWindow === "24h" ? "1D" : rewardWindow === "all" ? "All" : rewardWindow.toUpperCase()}{share === "ulo" ? " (ULO est.)" : ""}</div><div className="license-cell" role="columnheader">Lease activity</div><div className="license-cell" role="columnheader"><span className="sr-only">Open</span></div></div>
          {visibleInventory.length
            ? visibleInventory.map((row, index) => <LicenseRow key={row.id} license={row} rowIndex={index + 2} performance={performanceByLicense.get(row.id)} selected={selectedIds.has(row.id)} rewardWindow={rewardWindow} share={share} masked={masked} evaluation={evaluationByLicense?.[row.id]} canEvaluate={canEvaluate} now={now} onToggle={toggleSelected} onOpen={onOpen} onEvaluate={onEvaluate} />)
            : null}
        </div>
        {!visibleInventory.length && <div id={emptyStateId} className="license-empty-state" role="status" aria-live="polite">{emptyMessage}</div>}
      </CardContent>
    </Card>
    {selected ? <LicenseInspector license={selected} performance={selectedPerformance} pendingRewards={pendingRewards} pendingRewardsUnavailable={pendingRewardsUnavailable} masked={masked} onOpen={() => onOpen(selected)} onAction={kind => setAction(kind)} /> : <Card className="license-inspector license-inspector-empty"><CardHeader><CardTitle>Quick inspector</CardTitle></CardHeader><CardContent><div className="license-inspector-empty-copy"><SlidersHorizontal size={17} aria-hidden="true" /><p>Select one license to inspect its key facts and review actions beside the inventory.</p></div></CardContent></Card>}
    </div>
    <Card className="table-panel license-groups-panel"><CardHeader className="license-groups-header"><div className="flex flex-wrap items-center justify-between gap-3"><div><CardTitle>License groups</CardTitle><p className="panel-note mt-1">Summarized by the cached inventory snapshot; row-level membership is not returned yet.</p></div><Button variant="ghost" size="sm" onClick={() => setAction("group")}><MoreHorizontal size={14} aria-hidden="true" />Group actions</Button></div></CardHeader><CardContent><div className="group-summary-grid">{!snapshotGroups.length && groupsUnavailable ? <p className="panel-note">License groups are unavailable from the provider.</p> : snapshotGroups.length ? snapshotGroups.map((group, index) => <div key={group.id ?? group.name ?? index} className="group-summary-card"><span className="license-chip-dot" aria-hidden="true" /><span className="min-w-0"><strong>{group.name || `Group ${index + 1}`}</strong><span>{count(group.licenseCount)} licenses</span></span></div>) : groupsLoading ? <p className="panel-note">Loading license groups…</p> : <p className="panel-note">No license groups were returned.</p>}</div></CardContent></Card>
    {action && selected && action !== "group" && <ActionDialog title={action === "alias" ? "Set license alias" : action === "management" ? "Review license settings and lease actions" : action === "messaging" ? "Message the ULO for this license" : "Evaluate license"} description={`${selected.alias || "Unnamed License"} · ${maskIdentifier(selected.id, masked, 8, 6)}. Review the current account-scoped record before any action.`} onClose={() => setAction(null)}>{action === "alias" && historyContext ? <LicenseAliasEditor licenseId={selected.id} currentAlias={selected.alias ?? ""} page={actionPage} onSaved={handleAliasSaved} onUnauthorized={historyContext.onUnauthorized} /> : action === "management" && historyContext ? <LicenseManagement licenseId={selected.id} page={actionPage} reportedUptime={selectedPerformance?.uptime7d ?? selected.uptime} {...historyContext} /> : action === "messaging" && historyContext && selected.isLeased === true ? <LicenseMessaging licenseId={selected.id} page={actionPage} licenseAlias={selected.alias} {...historyContext} /> : <div className="space-y-4"><div className="diagnostic-grid"><div><span className="metric-label">Stage</span><strong>{statusLabel(selected, selectedPerformance)}</strong></div><div><span className="metric-label">7D uptime</span><strong>{formatUptime(selectedPerformance?.uptime7d ?? selected.uptime)}</strong></div><div><span className="metric-label">24H rewards</span><strong>{formatRewardsUsd(rewardValue(selectedPerformance, "24h"))}</strong></div><div><span className="metric-label">Last check-in</span><strong>{formatTimestampUtc(selected.validationLastSuccessAt)}</strong></div></div><p className="panel-note">Evaluation is read-only. NodeHub uses only the fields returned for this license and does not infer health from missing data.</p><Button variant="outline" onClick={() => { setAction(null); onOpen(selected); }}>Open full license workspace <ArrowRight size={14} aria-hidden="true" /></Button></div>}</ActionDialog>}
    {(action === "group" || groupNotice) && <ActionDialog title="License groups" description="Browse the group catalog held in the cached inventory snapshot. Group assignment is not sent because the upstream write contract is not verified." onClose={() => { setAction(null); setGroupNotice(false); setGroupQuery(""); }}><div className="space-y-4"><label className="license-search-field block"><span className="sr-only">Search all license groups</span><Input aria-label="Search all license groups" name="group-search" autoComplete="off" type="search" placeholder="Search all groups" value={groupQuery} onChange={event => setGroupQuery(event.target.value)} /><Search className="license-search-icon" size={16} aria-hidden="true" /></label><div className="group-summary-grid">{matchedGroups.length ? matchedGroups.map((group, index) => <div key={group.id ?? group.name ?? index} className="group-summary-card"><span className="license-chip-dot" aria-hidden="true" /><span className="min-w-0"><strong>{group.name || `Group ${index + 1}`}</strong><span>{count(group.licenseCount)} licenses</span></span></div>) : <p className="panel-note">{groupQuery.trim() && snapshotGroups.length ? "No groups match this search." : groupsUnavailable ? "License groups are unavailable right now." : groupsLoading ? "Loading license groups…" : "No groups returned."}</p>}</div><div className="state-callout p-3 text-sm">Add, remove, and create group actions are unavailable until NodeHub can verify the provider route, authorization scope, and post-write readback.</div></div></ActionDialog>}
  </div>;
}
