import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Check, Download, Filter, MoreHorizontal, Search, SlidersHorizontal, X } from "lucide-react";
import type { LicensePendingRewards, LicensesOverview, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatUptime } from "../lib/uptime-format";
import type { HistoryContext } from "./license-history";
import { LicenseAliasEditor } from "./license-alias-editor";
import { LicenseManagement } from "./license-management";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";

type License = NonNullable<LicensesOverview["licenses"]>[number];
type Performance = StatisticsOverview["licensePerformance"][number];
type StatusFilter = "all" | "reporting" | "leased" | "bound" | "flagged" | "transit";
type SortKey = "alias" | "uptime" | "rewards" | "leaseEnd";
type RewardWindow = "24h" | "7d" | "14d" | "30d" | "90d" | "all";
type ActionKind = "alias" | "management" | "group" | "diagnostics";

const shortAddress = (value: string) => value.length > 18 ? `${value.slice(0, 8)}…${value.slice(-6)}` : value;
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
  return "Unassigned";
}

function statusTone(label: string): "success" | "warning" | "info" | "muted" {
  if (label === "Earning" || label === "Reporting" || label === "Bound") return "success";
  if (label === "Flagged") return "warning";
  if (label === "Leased" || label === "In transit") return "info";
  return "muted";
}

function ActionDialog({ title, description, onClose, children }: { title: string; description?: string; onClose: () => void; children: ReactNode }) {
  const dialogRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const controls = () => Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], summary, textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex="0"]') ?? []).filter(element => element.getClientRects().length > 0);
    controls()[0]?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
      if (event.key !== "Tab") return;
      const elements = controls(), first = elements[0], last = elements.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", onKeyDown); document.body.style.overflow = previousOverflow; previousFocus?.focus(); };
  }, [onClose]);
  return <div className="action-dialog-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <section ref={dialogRef} className="action-dialog" role="dialog" aria-modal="true" aria-labelledby="license-action-title">
      <header className="action-dialog-header">
        <div className="min-w-0"><h2 id="license-action-title" className="text-base font-semibold text-[var(--text-strong)]">{title}</h2>{description && <p className="mt-1 text-xs leading-5 text-[var(--text-muted)]">{description}</p>}</div>
        <Button variant="ghost" size="icon" aria-label="Close action dialog" onClick={onClose}><X size={18} aria-hidden="true" /></Button>
      </header>
      <div className="action-dialog-body">{children}</div>
    </section>
  </div>;
}

function FilterChip({ active, label, count: value, onClick }: { active: boolean; label: string; count: number; onClick: () => void }) {
  return <button type="button" className={`license-filter-chip${active ? " is-active" : ""}`} aria-pressed={active} onClick={onClick}><span className="license-chip-dot" aria-hidden="true" />{label}<span className="license-chip-count">{value.toLocaleString()}</span></button>;
}

function LicenseRow({ license, performance, selected, rewardWindow, pendingRewards, pendingRewardsUnavailable, onToggle, onOpen }: { license: License; performance?: Performance; selected: boolean; rewardWindow: RewardWindow; pendingRewards?: LicensePendingRewards | null; pendingRewardsUnavailable: boolean; onToggle: () => void; onOpen: () => void }) {
  const stage = statusLabel(license, performance);
  const uptime = performance?.uptime7d ?? license.uptime;
  const reward = rewardValue(performance, rewardWindow);
  const pending = pendingRewards ? pendingRewards.pendingByLicense[license.id] ?? "0" : null;
  const split = license.distribution;
  const splitLabel = split ? `${split.unoPercentage}% / ${split.uloPercentage}%` : "—";
  const splitNote = split ? split.source === "active-lease" ? "active lease" : "license default" : "not returned";
  const pendingNote = pendingRewards ? "pending allocation" : pendingRewardsUnavailable ? "not returned" : "loading";
  return <div className={`license-grid license-row${selected ? " is-selected" : ""}`} role="row">
    <div className="license-cell license-select-cell"><input type="checkbox" checked={selected} onChange={onToggle} aria-label={`Select ${license.alias || license.id}`} /></div>
    <div className="license-cell license-identity-cell">
      <button type="button" className="license-identity-button min-h-11" onClick={onOpen} aria-label={"Open license " + (license.alias || license.id)}><span className="license-name">{license.alias || "Unnamed License"}</span><span className="license-subline">{shortAddress(license.id)}{license.deviceName ? ` · ${license.deviceName}` : ""}</span></button>
    </div>
    <div className="license-cell"><Badge variant={statusTone(stage)}>{stage}</Badge>{license.flagReason && <span className="license-cell-note">{license.flagReason}</span>}</div>
    <div className="license-cell license-number-cell"><span className={uptime == null ? "license-unavailable" : "license-number"}>{formatUptime(uptime)}</span><span className="license-cell-note">7D observed</span></div>
    <div className="license-cell license-number-cell"><span className={split ? "license-number" : "license-unavailable"}>{splitLabel}</span><span className="license-cell-note">{splitNote}</span></div>
    <div className="license-cell license-number-cell"><span className={reward == null ? "license-unavailable" : "license-number"}>{formatRewardsUsd(reward)}</span><span className="license-cell-note">{rewardWindow === "24h" ? "1D" : rewardWindow === "all" ? "All" : rewardWindow.toUpperCase()}</span></div>
    <div className="license-cell license-number-cell"><span className={pending == null ? "license-unavailable" : "license-number"}>{pending == null ? "—" : formatRewardsUsd(pending)}</span><span className="license-cell-note">{pendingNote}</span></div>
    <div className="license-cell"><span className="license-last-seen">{license.validationLastSuccessAt ? formatTimestampUtc(license.validationLastSuccessAt) : "—"}</span><span className="license-cell-note">validation</span></div>
    <div className="license-cell"><span className="license-last-seen">{formatDate(license.leaseTo)}</span><span className="license-cell-note">lease end</span></div>
    <div className="license-cell license-row-action"><Button variant="ghost" size="icon" onClick={onOpen} aria-label={`Open actions for ${license.alias || license.id}`}><ArrowRight size={16} aria-hidden="true" /></Button></div>
  </div>;
}

export function LicenseInventory({ data, missing, performance = [], performanceUnavailable = false, pendingRewards, pendingRewardsUnavailable = false, historyContext, pagination, onOpen, onAliasSaved }: { data: LicensesOverview; missing: string[]; performance?: StatisticsOverview["licensePerformance"]; performanceUnavailable?: boolean; pendingRewards?: LicensePendingRewards | null; pendingRewardsUnavailable?: boolean; historyContext?: HistoryContext; pagination?: ReactNode; onOpen: (licenseId: string) => void; onAliasSaved?: (licenseId: string, alias: string) => void }) {
  const [verifiedAliases, setVerifiedAliases] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortBy, setSortBy] = useState<SortKey>("alias");
  const [rewardWindow, setRewardWindow] = useState<RewardWindow>("24h");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [attestedOnly, setAttestedOnly] = useState(false);
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [inTransitOnly, setInTransitOnly] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<ActionKind | null>(null);
  const [groupNotice, setGroupNotice] = useState(false);
  const headerCheckbox = useRef<HTMLInputElement>(null);
  const inventory = useMemo(() => (data.licenses ?? []).map(row => Object.hasOwn(verifiedAliases, row.id) ? { ...row, alias: verifiedAliases[row.id] } : row), [data.licenses, verifiedAliases]);
  const performanceByLicense = useMemo(() => new Map(performance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [performance]);
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matchesStatus = (license: License) => statusFilter === "all" || statusFilter === "reporting" && isReporting(license) || statusFilter === "leased" && license.isLeased === true || statusFilter === "bound" && license.isBound === true || statusFilter === "flagged" && license.flagged === true || statusFilter === "transit" && license.inTransit === true;
  const visibleInventory = useMemo(() => inventory.filter(row => {
    const searchValues = [row.alias, row.id, row.deviceName, row.nodeId, row.flagReason].map(normalize);
    const matchesQuery = !normalizedQuery || searchValues.some(value => value.includes(normalizedQuery));
    return matchesQuery && matchesStatus(row) && (!attestedOnly || row.attested === true) && (!onlineOnly || row.isOnline === true) && (!inTransitOnly || row.inTransit === true);
  }).slice().sort((a, b) => {
    const performanceA = performanceByLicense.get(a.id); const performanceB = performanceByLicense.get(b.id);
    if (sortBy === "uptime") return (performanceB?.uptime7d ?? b.uptime ?? -1) - (performanceA?.uptime7d ?? a.uptime ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "rewards") return Number(rewardValue(performanceB, rewardWindow) ?? -1) - Number(rewardValue(performanceA, rewardWindow) ?? -1) || (a.alias ?? "").localeCompare(b.alias ?? "");
    if (sortBy === "leaseEnd") return (a.leaseTo ? Date.parse(a.leaseTo) : Number.POSITIVE_INFINITY) - (b.leaseTo ? Date.parse(b.leaseTo) : Number.POSITIVE_INFINITY) || (a.alias ?? "").localeCompare(b.alias ?? "");
    return (a.alias ?? "").localeCompare(b.alias ?? "") || a.id.localeCompare(b.id);
  }), [inventory, normalizedQuery, statusFilter, attestedOnly, onlineOnly, inTransitOnly, sortBy, performanceByLicense, rewardWindow]);
  const selectedRows = inventory.filter(row => selectedIds.has(row.id));
  const selected = selectedRows.length === 1 ? selectedRows[0] : undefined;
  const selectedPerformance = selected ? performanceByLicense.get(selected.id) : undefined;
  const activeFilters = Number(Boolean(query.trim())) + Number(statusFilter !== "all") + Number(attestedOnly) + Number(onlineOnly) + Number(inTransitOnly);
  const allVisibleSelected = visibleInventory.length > 0 && visibleInventory.every(row => selectedIds.has(row.id));
  const someVisibleSelected = visibleInventory.some(row => selectedIds.has(row.id));

  useEffect(() => { if (headerCheckbox.current) headerCheckbox.current.indeterminate = someVisibleSelected && !allVisibleSelected; }, [someVisibleSelected, allVisibleSelected]);
  useEffect(() => { setSelectedIds(current => new Set(Array.from(current).filter(id => inventory.some(row => row.id === id)))); }, [inventory]);

  const toggleSelected = (id: string) => setSelectedIds(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const toggleVisible = () => setSelectedIds(current => { const next = new Set(current); if (allVisibleSelected) visibleInventory.forEach(row => next.delete(row.id)); else visibleInventory.forEach(row => next.add(row.id)); return next; });
  const clearFilters = () => { setQuery(""); setStatusFilter("all"); setAttestedOnly(false); setOnlineOnly(false); setInTransitOnly(false); };
  const handleAliasSaved = (alias: string) => { if (!selected) return; setVerifiedAliases(current => ({ ...current, [selected.id]: alias })); onAliasSaved?.(selected.id, alias); };
  const exportCsv = () => {
    const headers = ["license_id", "alias", "stage", "uptime_7d", "split_uno_pct", "split_ulo_pct", "reward_window", "reward", "pending_reward", "is_bound", "is_leased", "is_online", "flagged", "last_validation", "lease_end"];
    const values = visibleInventory.map(row => { const performanceRow = performanceByLicense.get(row.id); const pending = pendingRewards?.pendingByLicense[row.id] ?? (pendingRewards ? "0" : ""); return [row.id, row.alias ?? "", statusLabel(row, performanceRow), performanceRow?.uptime7d ?? row.uptime ?? "", row.distribution?.unoPercentage ?? "", row.distribution?.uloPercentage ?? "", rewardWindow, rewardValue(performanceRow, rewardWindow) ?? "", pending, row.isBound ?? "", row.isLeased ?? "", row.isOnline ?? "", row.flagged ?? "", row.validationLastSuccessAt ?? "", row.leaseTo ?? ""]; });
    const csv = [headers, ...values].map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = "nodehub-license-inventory.csv"; link.click(); URL.revokeObjectURL(url);
  };

  const chipCounts: Array<[StatusFilter, string, number]> = [
    ["all", "All returned", inventory.length],
    ["reporting", "Reporting", inventory.filter(isReporting).length],
    ["leased", "Leased", inventory.filter(row => row.isLeased === true).length],
    ["bound", "Bound", inventory.filter(row => row.isBound === true).length],
    ["flagged", "Flagged", inventory.filter(row => row.flagged === true).length],
    ["transit", "In transit", inventory.filter(row => row.inTransit === true).length],
  ];

  return <div className="space-y-5">
    <MetricStrip label="License summary" items={[{ label: "Total inventory", value: count(data.summary?.totalLicensesCount) }, { label: "Bound", value: count(data.summary?.boundLicensesCount) }, { label: "Leased", value: count(data.summary?.leasedLicensesCount) }]} />
    <Card className="license-ops-panel">
      <CardHeader className="license-ops-header"><div><CardTitle>License inventory</CardTitle><p className="panel-note mt-1">Search, inspect, and review account-scoped actions from this page.</p></div><div className="license-header-actions"><Button variant="outline" size="sm" onClick={exportCsv} disabled={visibleInventory.length === 0}><Download size={14} aria-hidden="true" />Export CSV</Button><Button variant="outline" size="sm" onClick={() => setAdvancedOpen(value => !value)} aria-expanded={advancedOpen}><Filter size={14} aria-hidden="true" />More filters{activeFilters > 0 && <span className="license-filter-count">{activeFilters}</span>}</Button></div></CardHeader>
      <CardContent>
        <div className="license-filter-bar" role="search" aria-label="License inventory filters"><label className="license-search-field"><span className="sr-only">Search licenses on this page</span><Input aria-label="Search licenses on this page" type="search" placeholder="Search alias, license, node, or device" value={query} onChange={event => setQuery(event.target.value)} /><Search className="license-search-icon" size={16} aria-hidden="true" /></label><label className="license-sort-field"><span>Sort</span><select aria-label="Sort licenses" className="ui-select" value={sortBy} onChange={event => setSortBy(event.target.value as SortKey)}><option value="alias">Alias</option><option value="uptime">Highest uptime</option><option value="rewards">Highest rewards</option><option value="leaseEnd">Lease ending soon</option></select></label>{activeFilters > 0 && <Button variant="ghost" size="sm" onClick={clearFilters}>Clear <X size={14} aria-hidden="true" /></Button>}</div>
        <div className="license-chip-row" aria-label="Filter licenses by status">{chipCounts.map(([key, label, value]) => <FilterChip key={key} active={statusFilter === key} label={label} count={value} onClick={() => setStatusFilter(key)} />)}</div>
        <div className="license-group-row"><span className="license-section-label">Group</span><span className="license-group-summary"><span className="license-chip-dot" aria-hidden="true" />{data.groups.length ? `${data.groups.length} groups returned` : "No groups returned"}</span><Button variant="ghost" size="sm" onClick={() => { setGroupNotice(true); setAction("group"); }}><MoreHorizontal size={14} aria-hidden="true" />Browse groups</Button></div>
        {advancedOpen && <div className="license-advanced-filters" aria-label="Additional license filters"><label><input type="checkbox" checked={onlineOnly} onChange={event => setOnlineOnly(event.target.checked)} />Online only</label><label><input type="checkbox" checked={attestedOnly} onChange={event => setAttestedOnly(event.target.checked)} />Attested only</label><label><input type="checkbox" checked={inTransitOnly} onChange={event => setInTransitOnly(event.target.checked)} />In transit only</label><span className="panel-note">Filters apply to the licenses returned on this page. Provider-wide filtering is not claimed.</span></div>}
        <div className="license-window-row"><span className="license-section-label">Reward window</span><div className="license-window-tabs" role="group" aria-label="Reward window"><button type="button" aria-pressed={rewardWindow === "24h"} onClick={() => setRewardWindow("24h")}>1D</button><button type="button" aria-pressed={rewardWindow === "7d"} onClick={() => setRewardWindow("7d")}>7D</button><button type="button" disabled title="A 14-day license performance value was not returned">14D</button><button type="button" aria-pressed={rewardWindow === "30d"} onClick={() => setRewardWindow("30d")}>30D</button><button type="button" disabled title="A 90-day license performance value was not returned">90D</button><button type="button" aria-pressed={rewardWindow === "all"} onClick={() => setRewardWindow("all")}>All</button></div><span className="panel-note">Rewards are provider-reported USD values; unavailable fields stay blank.</span></div>
        <div className="license-action-bar" aria-label="Selected license actions"><div className="license-selection-summary"><input ref={headerCheckbox} type="checkbox" checked={allVisibleSelected} onChange={toggleVisible} aria-label="Select all visible licenses" /><span>{selectedIds.size ? `${selectedIds.size} selected` : "Select licenses"}</span>{selectedIds.size > 0 && <Button variant="ghost" size="sm" onClick={() => setSelectedIds(new Set())}>Clear</Button>}</div><div className="license-bulk-actions"><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("management")}><SlidersHorizontal size={14} aria-hidden="true" />Edit settings</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected || selected?.isLeased !== true} onClick={() => setAction("management")}>Revoke lease</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("alias")}>Set alias</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("diagnostics")}><Check size={14} aria-hidden="true" />Evaluate</Button><Button className="license-action-button" variant="outline" size="sm" disabled={!selected} onClick={() => setAction("group")}>Add to group</Button><Button className="license-action-button" variant="outline" size="sm" disabled title="Creating leases is not available until the provider write contract is verified">Create leases</Button></div></div>
        <div className="license-table-meta"><span>{visibleInventory.length} of {inventory.length} licenses returned on this page</span><span className="panel-note">{performanceUnavailable ? "Per-license reward performance is unavailable for this page." : data.pagination?.totalCount != null ? `${data.pagination.totalCount.toLocaleString()} total reported by provider` : "Provider total unavailable"}</span></div>
        <p className="panel-note mb-3">Split is UNO / ULO from the license row. Pending values come from a complete account-scoped scan of provider allocations filtered to incomplete rewards; if that scan is unavailable, the account pending total remains on Rewards.</p>
        <div className="license-table-wrap" role="table" aria-label="License inventory table">
          <div className="license-grid license-table-head" role="row"><div className="license-cell license-select-cell"><span className="sr-only">Select</span></div><div className="license-cell">License</div><div className="license-cell">Stage</div><div className="license-cell">Uptime</div><div className="license-cell">Split</div><div className="license-cell">{rewardWindow === "24h" ? "1D" : rewardWindow.toUpperCase()} reward</div><div className="license-cell">Pending</div><div className="license-cell">Last check-in</div><div className="license-cell">Lease ends</div><div className="license-cell"><span className="sr-only">Open</span></div></div>
          {missing.includes("licenses.list") ? <div className="license-empty-state">License inventory is unavailable from the provider right now.</div> : visibleInventory.length ? visibleInventory.map(row => <LicenseRow key={row.id} license={row} performance={performanceByLicense.get(row.id)} selected={selectedIds.has(row.id)} rewardWindow={rewardWindow} pendingRewards={pendingRewards} pendingRewardsUnavailable={pendingRewardsUnavailable} onToggle={() => toggleSelected(row.id)} onOpen={() => onOpen(row.id)} />) : <div className="license-empty-state">{inventory.length ? "No returned licenses match these filters." : "No licenses returned for this account."}</div>}
        </div>
        {pagination}
      </CardContent>
    </Card>
    <Card className="table-panel"><CardHeader><div className="flex flex-wrap items-center justify-between gap-3"><div><CardTitle>License groups</CardTitle><p className="panel-note mt-1">Group membership is summarized by the upstream response; row-level membership is not returned yet.</p></div><Button variant="outline" size="sm" onClick={() => setAction("group")}>Review group actions</Button></div></CardHeader><CardContent><div className="group-summary-grid">{missing.includes("licenses.groups") ? <p className="panel-note">License groups are unavailable from the provider.</p> : data.groups.length ? data.groups.map((group, index) => <div key={group.id ?? group.name ?? index} className="group-summary-card"><span className="license-chip-dot" aria-hidden="true" /><span className="min-w-0"><strong>{group.name || `Group ${index + 1}`}</strong><span>{count(group.licenseCount)} licenses</span></span></div>) : <p className="panel-note">No license groups were returned.</p>}</div></CardContent></Card>
    {action && selected && action !== "group" && <ActionDialog title={action === "alias" ? "Set license alias" : action === "management" ? "Review license settings and lease actions" : "Evaluate license"} description={`${selected.alias || "Unnamed License"} · ${shortAddress(selected.id)}. Review the current account-scoped record before any action.`} onClose={() => setAction(null)}>{action === "alias" && historyContext ? <LicenseAliasEditor licenseId={selected.id} currentAlias={selected.alias ?? ""} page={data.pagination?.page ?? 1} onSaved={handleAliasSaved} onUnauthorized={historyContext.onUnauthorized} /> : action === "management" && historyContext ? <LicenseManagement licenseId={selected.id} page={data.pagination?.page ?? 1} reportedUptime={selectedPerformance?.uptime7d ?? selected.uptime} {...historyContext} /> : <div className="space-y-4"><div className="diagnostic-grid"><div><span className="metric-label">Stage</span><strong>{statusLabel(selected, selectedPerformance)}</strong></div><div><span className="metric-label">7D uptime</span><strong>{formatUptime(selectedPerformance?.uptime7d ?? selected.uptime)}</strong></div><div><span className="metric-label">24H rewards</span><strong>{formatRewardsUsd(rewardValue(selectedPerformance, "24h"))}</strong></div><div><span className="metric-label">Last validation</span><strong>{formatTimestampUtc(selected.validationLastSuccessAt)}</strong></div></div><p className="panel-note">Evaluation is read-only. NodeHub uses only the fields returned for this license and does not infer health from missing data.</p><Button variant="outline" onClick={() => { setAction(null); onOpen(selected.id); }}>Open full license workspace <ArrowRight size={14} aria-hidden="true" /></Button></div>}</ActionDialog>}
    {(action === "group" || groupNotice) && <ActionDialog title="License groups" description="Review group information returned for this account. Group assignment is not sent because the upstream write contract is not verified." onClose={() => { setAction(null); setGroupNotice(false); }}><div className="space-y-4"><div className="group-summary-grid">{missing.includes("licenses.groups") ? <p className="panel-note">License groups are unavailable from the provider.</p> : data.groups.length ? data.groups.map((group, index) => <div key={group.id ?? group.name ?? index} className="group-summary-card"><span className="license-chip-dot" aria-hidden="true" /><span className="min-w-0"><strong>{group.name || `Group ${index + 1}`}</strong><span>{count(group.licenseCount)} licenses returned</span></span></div>) : <p className="panel-note">No groups returned.</p>}</div><div className="state-callout p-3 text-sm">Add, remove, and create group actions are unavailable until NodeHub can verify the provider route, authorization scope, and post-write readback.</div></div></ActionDialog>}
  </div>;
}
