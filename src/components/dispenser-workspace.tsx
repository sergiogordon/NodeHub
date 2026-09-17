import { AlertTriangle, Check, PackageOpen, Search, ShieldCheck, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { LicenseRecord } from "../lib/bff-client";
import { formatTimestampUtc } from "../lib/reward-format";
import {
  describeLicensePassTerms,
  isCompleteLicenseSnapshot,
  licensePassEligibility,
  resolveLicensePassHandoff,
  type LicensePassEligibility,
  type LicensePassHandoff,
  type LicensePassProviderTerms,
  type LicensePassTermRow,
} from "../lib/license-pass";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";
import type { HistoryContext } from "./license-history";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";

type DeliveryFormat = "public" | "embed";

/** The cached catalog the Licenses workspace already loaded, passed through unchanged. */
type SnapshotView = {
  licenses: LicenseRecord[];
  summary?: { totalLicensesCount?: number | null; activeLicensesCount?: number | null; leasedLicensesCount?: number | null; boundLicensesCount?: number | null } | null;
  providerTotal?: number | null;
  indexedAt?: string | null;
  /** The index either finished (`complete`) or is still assembling (`building`). */
  coverage?: { state?: string | null } | null;
};

type SnapshotStatus = { phase: "idle" | "building" | "ready" | "unavailable"; progress: { indexedCount: number; providerTotal: number | null } | null; refreshing: boolean };

type LiveRow = { licenseId?: string | null; leased?: boolean | null; bound?: boolean | null; flagged?: boolean | null };

type PassDraft = { label: string; format: DeliveryFormat; licenseIds: string[]; terms: LicensePassTermRow[] };

export type DispenserWorkspaceProps = {
  /** The one authoritative account catalog, shared with the Licenses workspace. */
  snapshot: { data: SnapshotView | null; loading: boolean; error?: string | null; partial?: boolean } | null;
  /** What the shared snapshot read is doing right now, so a build is never read as failure. */
  snapshotStatus: SnapshotStatus;
  /** The selection Licenses handed over. The identity travels with it so it cannot be replayed into another account. */
  handoff?: LicensePassHandoff | null;
  /** Drops one handed-off ID. App also prunes its own handoff state so returning to Licenses does not re-seed it. */
  onRemoveLicenseId?: (id: string) => void;
  /** Reports the selection after every local change so App can keep a modified selection for the return trip. */
  onSelectionChange?: (licenseIds: string[]) => void;
  /** Provider-reported lease defaults, shown read-only. Missing values stay "Not reported". */
  terms?: LicensePassProviderTerms;
  /** Live leased/bound/flagged overlay, joined by license ID exactly like the Licenses table. */
  performance?: LiveRow[];
  performanceUnavailable?: boolean;
  performanceLoading?: boolean;
  /** Provider-reported sources the snapshot itself could not fill. */
  missing?: string[];
  historyContext?: HistoryContext;
};

const DELIVERY_FORMATS: Array<{ id: string; value: DeliveryFormat; label: string; detail: string }> = [
  { id: "license-pass-public-tab", value: "public", label: "Public link", detail: "A link the recipient opens on the new device." },
  { id: "license-pass-embed-tab", value: "embed", label: "Embed on your website", detail: "An iframe the recipient loads from a site you control." },
];

const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const normalized = (value: string | null | undefined) => value?.toLocaleLowerCase() ?? "";
const formatLabel = (value: DeliveryFormat) => DELIVERY_FORMATS.find(item => item.value === value)?.label ?? value;
const selectionKey = (ids: ReadonlySet<string> | readonly string[]) => Array.from(ids).slice().sort().join(",");

function EligibilityBadge({ eligibility }: { eligibility: LicensePassEligibility }) {
  return <Badge variant={eligibility.tone}>{eligibility.label}</Badge>;
}

// Delivery format is a single choice inside the draft, so it is a radiogroup
// rather than a tablist: nothing behind it swaps panels.
function DeliveryFormatPicker({ format, onFormatChange }: { format: DeliveryFormat; onFormatChange: (format: DeliveryFormat) => void }) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  // Arrow, Home, and End move the selection, so focus has to follow it: the
  // button that was just checked becomes the only one with tabindex="0" while
  // the one the keystroke came from drops to -1.
  const select = (value: DeliveryFormat, index: number) => {
    onFormatChange(value);
    buttons.current[index]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      const target = event.key === "Home" ? 0 : DELIVERY_FORMATS.length - 1;
      select(DELIVERY_FORMATS[target].value, target);
      return;
    }
    const offset = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!offset) return;
    event.preventDefault();
    const target = (index + offset + DELIVERY_FORMATS.length) % DELIVERY_FORMATS.length;
    select(DELIVERY_FORMATS[target].value, target);
  };
  return <div className="workspace-tabs" role="radiogroup" aria-label="License pass delivery format">
    {DELIVERY_FORMATS.map((item, index) => <button key={item.value} ref={node => { buttons.current[index] = node; }} type="button" role="radio" id={item.id} aria-checked={format === item.value} title={item.detail} tabIndex={format === item.value ? 0 : -1} onClick={() => onFormatChange(item.value)} onKeyDown={event => onKeyDown(event, index)}>{item.label}</button>)}
  </div>;
}

function HandoffRow({ selection, onRemove }: { selection: { id: string; license: LicenseRecord | null; eligibility: LicensePassEligibility }; onRemove?: () => void }) {
  return <div className={`license-pass-handoff-row${selection.eligibility.ready ? "" : " is-flagged"}`} role="listitem">
    {selection.eligibility.ready ? <Check size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
    <div className="min-w-0">
      <p className="license-pass-license-name">{selection.license?.alias || "Unnamed license"}</p>
      <p className="license-pass-license-subline" title={selection.id}>{shortId(selection.id)}</p>
    </div>
    <EligibilityBadge eligibility={selection.eligibility} />
    <p className="license-pass-row-reason">{selection.eligibility.detail}</p>
    {onRemove
      ? <Button variant="ghost" size="sm" onClick={onRemove} title={`Remove ${selection.license?.alias || shortId(selection.id)} from this handoff`} aria-label={`Remove ${selection.license?.alias || shortId(selection.id)} from this handoff`}><X size={14} aria-hidden="true" />Remove</Button>
      : <span className="panel-note">Handed off</span>}
  </div>;
}

function InventoryRow({ license, index, eligibility, selected, onToggle }: { license: LicenseRecord; index: number; eligibility: LicensePassEligibility; selected: boolean; onToggle: () => void }) {
  const reasonId = `license-pass-reason-${index}`;
  return <div className={`license-pass-inventory-row${selected ? " is-selected" : ""}`} role="listitem">
    {/* A selected row stays checkable even after it stops being pass-ready, so a
        license that was leased or flagged after the selection can be dropped. */}
    <label className="license-pass-check"><input type="checkbox" checked={selected} disabled={!eligibility.ready && !selected} title={eligibility.ready ? undefined : eligibility.detail} aria-describedby={eligibility.ready ? undefined : reasonId} onChange={onToggle} aria-label={`Select ${license.alias || shortId(license.id)} for a license pass draft`} /><span className="sr-only">Select</span></label>
    <div className="min-w-0"><p className="license-pass-license-name">{license.alias || "Unnamed license"}</p><p className="license-pass-license-subline" title={license.id}>{shortId(license.id)}{license.deviceName ? ` · ${license.deviceName}` : ""}</p></div>
    <EligibilityBadge eligibility={eligibility} />
    <p id={reasonId} className="license-pass-row-reason">{eligibility.detail}</p>
    <div className="license-pass-row-fact"><span>Last check-in (snapshot)</span><strong>{formatTimestampUtc(license.validationLastSuccessAt)}</strong></div>
    <div className="license-pass-row-fact"><span>Lease ends</span><strong>{formatTimestampUtc(license.leaseTo)}</strong></div>
  </div>;
}

export function DispenserWorkspace({ snapshot, snapshotStatus, handoff = null, onRemoveLicenseId, onSelectionChange, terms = null, performance = [], performanceUnavailable = performance.length === 0, performanceLoading = false, missing = [], historyContext }: DispenserWorkspaceProps) {
  const identity = historyContext?.identity ?? "signed-out";
  // A handoff belongs to the account that prepared it. A selection made in
  // another account never seeds this surface's checkboxes.
  const seedIds = handoff && handoff.identity === identity ? handoff.licenseIds : [];
  const [format, setFormat] = useState<DeliveryFormat>("public");
  const [query, setQuery] = useState("");
  const [directoryPage, setDirectoryPage] = useState(1);
  const [selectedIds, setSelectedIdsState] = useState<Set<string>>(() => new Set(seedIds));
  const [known, setKnown] = useState<Map<string, LicenseRecord>>(() => new Map());
  const [showFlagged, setShowFlagged] = useState(false);
  const [label, setLabel] = useState("");
  const [draft, setDraft] = useState<PassDraft | null>(null);
  const appliedHandoff = useRef<string | null>(null);

  const snapshotData = snapshot?.data ?? null;
  // Only a finished index counts as an available catalog. While coverage says
  // `building` the rows are empty by contract, so search has to fall back to the
  // directory instead of presenting an empty account as a fact.
  const snapshotAvailable = snapshotData !== null && isCompleteLicenseSnapshot(snapshotData.coverage);
  const phase = snapshotStatus?.phase ?? (snapshot?.loading ? "building" : snapshotData ? "ready" : snapshot?.error ? "unavailable" : "idle");
  const rebuilding = snapshotStatus?.refreshing === true || phase === "building" || snapshot?.loading === true;
  const snapshotAge = snapshotData?.indexedAt ? formatTimestampUtc(snapshotData.indexedAt) : null;
  const inventoryUnavailable = missing.includes("licenses.inventory") || missing.includes("licenses.list");

  // The catalog is shared with Licenses, so the live half folds in the same way
  // there: a badge or an eligibility verdict reads the fresher provider value
  // whenever a fleet scan returned one.
  const performanceByLicense = useMemo(() => new Map(performance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [performance]);
  const inventory = useMemo(() => (snapshotData?.licenses ?? []).map(row => {
    const live = performanceByLicense.get(row.id);
    if (!live) return row;
    return { ...row, isLeased: live.leased ?? row.isLeased, isBound: live.bound ?? row.isBound, flagged: live.flagged ?? row.flagged };
  }), [performanceByLicense, snapshotData?.licenses]);
  const liveOverlayJoined = performanceByLicense.size > 0 && !performanceUnavailable;

  // Every handed-off ID is revalidated against the catalog on screen right now.
  const resolution = useMemo(() => resolveLicensePassHandoff({ handoff, identity, licenses: inventory }), [handoff, identity, inventory]);

  // A handoff seeded from Licenses becomes this surface's starting selection. A
  // direct open (no handoff, or after a reload) starts empty and builds the same
  // selection from search instead.
  const handoffKey = handoff ? `${handoff.identity}\u0000${seedIds.join(",")}` : "";
  useEffect(() => {
    if (appliedHandoff.current === handoffKey) return;
    appliedHandoff.current = handoffKey;
    if (!seedIds.length) return;
    setSelectedIdsState(new Set(seedIds));
  }, [seedIds, handoffKey]);

  // The directory is a fallback for the one case the snapshot cannot cover: no
  // complete catalog has been read yet. When the snapshot is on screen, search
  // is local and no provider query is made.
  const directoryEnabled = Boolean(!snapshotAvailable && historyContext?.identity && query.trim());
  const directory = useLicenseDirectorySearch({ query, page: directoryPage, identity: historyContext?.identity, revision: historyContext?.revision, enabled: directoryEnabled, onUnauthorized: historyContext?.onUnauthorized });
  const directoryLicenses = directory?.data?.licenses;
  const rows = useMemo(() => snapshotAvailable ? inventory : (directoryLicenses ?? []), [snapshotAvailable, inventory, directoryLicenses]);

  // Rows stay known once loaded, so a selection made from a paged directory
  // result is still verifiable after the query that found it is cleared.
  useEffect(() => {
    setKnown(current => {
      let next: Map<string, LicenseRecord> | null = null;
      for (const row of [...inventory, ...rows]) {
        if (current.has(row.id) && next === null) continue;
        next ??= new Map(current);
        next.set(row.id, row);
      }
      return next ?? current;
    });
  }, [inventory, rows]);

  const directorySearching = directoryEnabled && Boolean(!directory || directory.loading || directory.data?.coverage.state === "building");
  const directoryUnavailable = directoryEnabled && Boolean(directory?.error && !directory.data);
  const filterQuery = query.trim().toLocaleLowerCase();
  const filtered = useMemo(() => rows.filter(license => !filterQuery || [license.alias, license.id, license.deviceName, license.nodeId, license.flagReason].map(normalized).some(value => value.includes(filterQuery))), [rows, filterQuery]);
  const eligibilityById = useMemo(() => new Map(filtered.map(license => [license.id, licensePassEligibility(license)])), [filtered]);
  // A flagged row is only hidden while it is not selected; once an operator has
  // selected it, the row stays on screen so it can be seen and unchecked.
  const shown = useMemo(() => showFlagged ? filtered : filtered.filter(license => license.flagged !== true || selectedIds.has(license.id)), [filtered, selectedIds, showFlagged]);
  const handoffOrder = useMemo(() => new Map(resolution.selections.map((selection, index) => [selection.id, index])), [resolution.selections]);
  // Selected licenses lead the list, which is what keeps a handed-off selection
  // in the same order the operator built it in Licenses.
  const ordered = useMemo(() => shown.slice().sort((a, b) => {
    const selectedA = selectedIds.has(a.id), selectedB = selectedIds.has(b.id);
    if (selectedA !== selectedB) return selectedA ? -1 : 1;
    const indexA = handoffOrder.get(a.id), indexB = handoffOrder.get(b.id);
    if (indexA != null && indexB != null) return indexA - indexB;
    if (indexA != null) return -1;
    if (indexB != null) return 1;
    return (a.alias ?? "").localeCompare(b.alias ?? "");
  }), [handoffOrder, selectedIds, shown]);
  const readyRows = shown.filter(license => eligibilityById.get(license.id)?.ready === true);
  const hiddenFlagged = showFlagged ? 0 : filtered.filter(license => license.flagged === true && !selectedIds.has(license.id)).length;
  const readyInSnapshot = inventory.filter(license => licensePassEligibility(license).ready).length;

  const selected = Array.from(selectedIds);
  // Every selected ID is judged by the freshest verdict NodeHub holds for it:
  // the revalidated handoff first, then the catalog on screen, then a row a
  // paged directory result showed earlier.
  const selectedEligibility = useMemo(() => {
    const verdicts = new Map<string, LicensePassEligibility>();
    for (const row of known.values()) verdicts.set(row.id, licensePassEligibility(row));
    for (const selection of resolution.selections) verdicts.set(selection.id, selection.eligibility);
    for (const row of rows) verdicts.set(row.id, licensePassEligibility(row));
    for (const row of inventory) verdicts.set(row.id, licensePassEligibility(row));
    return verdicts;
  }, [inventory, known, resolution.selections, rows]);
  const unverifiable = selected.filter(id => !selectedEligibility.has(id));
  const notReady = selected.filter(id => selectedEligibility.get(id)?.ready === false);
  // A handoff can only be trusted once it has been re-checked against a complete
  // catalog; an index that is still building cannot clear or condemn an ID. An
  // empty handoff is the direct-open case, so it must not gate a selection the
  // operator builds here from directory search.
  const handoffNeedsSnapshot = Boolean(handoff?.licenseIds.length) && resolution.accountScoped && !snapshotAvailable;
  const termRows = useMemo(() => describeLicensePassTerms(terms), [terms]);
  const termKey = termRows.map(row => `${row.key}=${row.value}`).join("|");
  const currentSelectionKey = selectionKey(selectedIds);
  const draftStale = draft !== null && (draft.licenseIds.join(",") !== currentSelectionKey || draft.label !== label.trim() || draft.format !== format || draft.terms.map(row => `${row.key}=${row.value}`).join("|") !== termKey);
  const canPrepare = selected.length > 0 && label.trim().length > 0 && unverifiable.length === 0 && notReady.length === 0 && !handoffNeedsSnapshot;
  // Every local selection change is reported to App so a modified selection
  // survives the trip back to Licenses. Seeding above deliberately uses the raw
  // state setter: echoing an App-initiated handoff straight back would make the
  // handoff and this surface chase each other.
  const commitSelection = (next: Set<string>) => { setSelectedIdsState(next); onSelectionChange?.(Array.from(next)); };
  const setSelectedIds = commitSelection;
  const toggle = (id: string) => { const next = new Set(selectedIds); if (next.has(id)) next.delete(id); else next.add(id); commitSelection(next); };
  const removeSelected = (id: string) => { const next = new Set(selectedIds); next.delete(id); commitSelection(next); onRemoveLicenseId?.(id); };
  const selectReady = () => { const next = new Set(selectedIds); const all = readyRows.every(license => next.has(license.id)); readyRows.forEach(license => all ? next.delete(license.id) : next.add(license.id)); commitSelection(next); };
  const prepareDraft = () => { if (canPrepare) setDraft({ label: label.trim(), format, licenseIds: selected.slice().sort(), terms: termRows }); };

  return <div className="space-y-5">
    <MetricStrip label="License pass summary" items={[
      { label: "Handed off", value: count(resolution.selections.length), details: [resolution.selections.length ? `${resolution.readyCount} pass-ready · ${resolution.ineligibleCount} changed · ${resolution.missingCount} not in snapshot` : "Nothing handed off"] },
      { label: "Pass-ready in snapshot", value: count(snapshotAvailable ? readyInSnapshot : null), details: ["No lease, no device"] },
      { label: "Leased licenses", value: count(snapshotData?.summary?.leasedLicensesCount), details: ["Account summary"] },
      { label: "Publishing", value: "Not available", details: ["No verified provider route"] },
    ]} />

    <div className="license-pass-freshness" role="note">
      <p><span className="license-pass-freshness-label">Complete snapshot</span>{snapshotAvailable ? `All ${count(inventory.length)} licenses in this account, captured ${snapshotAge ?? "at a time the provider did not report"}.` : rebuilding ? "Building the complete account inventory. Search falls back to the provider directory until it lands." : "The complete account inventory is unavailable right now."}</p>
      <p><span className="license-pass-freshness-label">Live lease state</span>{liveOverlayJoined ? "Lease, bound, and flagged state was refreshed against the current fleet scan." : performanceLoading ? "The live fleet scan is still loading, so these verdicts reflect snapshot state only." : performanceUnavailable ? "The live fleet scan is unavailable, so these verdicts reflect snapshot state only." : "No live fleet scan is joined on this screen, so these verdicts reflect snapshot state only."}</p>
    </div>

    <div className="coverage-callout" role="note"><ShieldCheck size={16} aria-hidden="true" /><div><strong>What makes a license pass-ready</strong><ul className="license-pass-rules"><li>The provider reports the license as unleased — a license with any open lease, claimed or not, is unavailable.</li><li>No device assigned — a license already bound to another device cannot be passed on.</li><li>Not flagged and not in transit.</li><li>Anything the provider leaves unreported is treated as not ready.</li></ul></div></div>

    {/* A direct open arrives with an empty handoff object, which is not a
        handoff to report: the surface falls straight through to search and add. */}
    {Boolean(handoff?.licenseIds.length) && <Card className="license-pass-inventory-panel license-pass-handoff-panel"><CardHeader className="license-pass-panel-header"><div><CardTitle>Handed off from Licenses</CardTitle><p className="panel-note mt-1">Each license in the handoff was re-checked against the current complete snapshot. Nothing has been issued or changed.</p></div><Badge variant={resolution.selections.length && resolution.readyCount === resolution.selections.length ? "success" : resolution.selections.length ? "warning" : "muted"}>{resolution.selections.length ? `${resolution.readyCount} of ${resolution.selections.length} pass-ready` : "Empty handoff"}</Badge></CardHeader><CardContent>
      {!resolution.accountScoped
        ? <p role="alert" className="state-callout p-3 text-sm">This handoff was prepared in a different account, so NodeHub dropped it. Select licenses from this account to prepare a pass.</p>
        : handoffNeedsSnapshot
          ? <p role="status" className="state-callout p-3 text-sm">The complete account inventory is still being built, so this handoff has not been re-checked yet. Its licenses stay listed below once the snapshot lands; nothing is issued or changed either way.</p>
          : resolution.selections.length
          ? <>
            {resolution.ineligibleCount + resolution.missingCount > 0 && <p role="status" className="license-pass-handoff-note"><AlertTriangle size={14} aria-hidden="true" />{resolution.ineligibleCount + resolution.missingCount} of {resolution.selections.length} handed-off {resolution.selections.length === 1 ? "license is" : "licenses are"} no longer pass-ready. Each one is named below so it can be removed before preparing a draft.</p>}
            <div className="license-pass-handoff-list" role="list" aria-label="Handed-off licenses">{resolution.selections.map(selection => <HandoffRow key={selection.id} selection={selection} onRemove={onRemoveLicenseId ? () => removeSelected(selection.id) : undefined} />)}</div>
          </>
          : <p className="panel-note">The handoff was empty. Select licenses below to prepare a pass.</p>}
    </CardContent></Card>}

    <Card className="license-pass-inventory-panel"><CardHeader className="license-pass-panel-header"><div><CardTitle>Choose licenses to pass on</CardTitle><p className="panel-note mt-1">Selected licenses stay at the top. Nothing is issued, published, or changed.</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={!readyRows.length} title={!readyRows.length ? "No pass-ready licenses are loaded here" : "Select every pass-ready license shown"} aria-describedby="license-pass-selection-boundary" onClick={selectReady}>{selected.length && readyRows.length && readyRows.every(license => selectedIds.has(license.id)) ? "Clear ready" : "Select ready"}</Button><Button variant="ghost" size="sm" disabled={!selected.length} title={!selected.length ? "Nothing is selected" : "Clear the current selection"} aria-describedby="license-pass-selection-boundary" onClick={() => setSelectedIds(new Set())}>Clear selection</Button></div></CardHeader><CardContent>
      <div className="license-pass-filter-row"><label className="license-pass-search"><span className="sr-only">Search licenses by alias, ID, node, or device</span><Input aria-label="Search licenses by alias, ID, node, or device" name="license-pass-search" autoComplete="off" type="search" placeholder="Search licenses by alias, ID, node, or device" value={query} onChange={event => { setQuery(event.target.value); setDirectoryPage(1); }} /><Search size={16} aria-hidden="true" /></label><span className="panel-note">{snapshotAvailable ? `${shown.length.toLocaleString()} of ${inventory.length.toLocaleString()} shown from the complete account snapshot` : directorySearching ? "Preparing directory search…" : query.trim() ? `${shown.length.toLocaleString()} of ${directory?.data?.pagination.totalCount?.toLocaleString() ?? "—"} directory matches` : "Search the provider directory to add licenses"}</span></div>
      <div id="license-pass-selection-boundary" className="license-pass-selection-row"><span>{selected.length ? `${selected.length.toLocaleString()} selected` : "No licenses selected"}</span><span className="panel-note">{snapshotAvailable ? "Only rows the provider reports as unleased, unassigned, and unflagged can be selected." : "Search the provider directory, then select from the results."}</span></div>
      <label className="license-pass-toggle" htmlFor="license-pass-show-flagged"><input id="license-pass-show-flagged" type="checkbox" checked={showFlagged} onChange={event => setShowFlagged(event.target.checked)} /><span>Show flagged licenses</span></label>
      {hiddenFlagged > 0 && <p className="panel-note license-pass-hidden-note">{hiddenFlagged.toLocaleString()} flagged {hiddenFlagged === 1 ? "license is" : "licenses are"} hidden. Flagged licenses are never pass-ready.</p>}
      {unverifiable.length > 0 && <p role="status" className="state-callout license-pass-handoff-note"><AlertTriangle size={14} aria-hidden="true" />{unverifiable.length.toLocaleString()} selected {unverifiable.length === 1 ? "license is" : "licenses are"} not loaded on this screen, so NodeHub cannot re-check {unverifiable.length === 1 ? "it" : "them"}. Select them again from an inventory search, or clear the selection.</p>}
      {directorySearching && <p role="status" className="loading-line">Searching the provider directory…</p>}
      {directoryUnavailable && <p role="alert" className="state-callout mb-3 p-3 text-sm">Directory search is unavailable right now. Refresh the complete inventory to search the whole account instead.</p>}
      {inventoryUnavailable && !snapshotAvailable ? <div className="license-pass-empty">License inventory is unavailable from the provider right now.</div> : directorySearching ? <div className="license-pass-empty">Searching the provider directory…</div> : directoryUnavailable ? <div className="license-pass-empty">Search is unavailable. Refresh the complete inventory to try again.</div> : ordered.length ? <div className="license-pass-inventory-list" role="list" aria-label="License pass inventory">{ordered.map((license, index) => <InventoryRow key={license.id} license={license} index={index} eligibility={eligibilityById.get(license.id) ?? licensePassEligibility(license)} selected={selectedIds.has(license.id)} onToggle={() => toggle(license.id)} />)}</div> : <div className="license-pass-empty">{query.trim() ? "No licenses match this search." : snapshotAvailable ? "No licenses returned in the complete account snapshot." : "Search the provider directory to find a license to pass on."}</div>}
      {!snapshotAvailable && directoryEnabled ? <LicenseDirectoryPagination label="License pass inventory search" info={directory?.data?.pagination} loading={Boolean(directory?.loading)} onChange={setDirectoryPage} /> : null}
    </CardContent></Card>

    <Card className="license-pass-panel"><CardHeader className="license-pass-panel-header"><div><CardTitle>Build a license pass</CardTitle><p className="panel-note mt-1">Name the pass, choose how it is delivered, then prepare a local draft. Nothing is published or changed.</p></div><Badge variant={canPrepare ? "info" : "muted"}>{selected.length ? `${selected.length.toLocaleString()} selected` : "No selection"}</Badge></CardHeader><CardContent>
      <form className="license-pass-builder" onSubmit={event => { event.preventDefault(); prepareDraft(); }}>
        <div className="license-pass-field">
          <label className="ui-label" htmlFor="license-pass-label">Pass label</label>
          <Input id="license-pass-label" name="license-pass-label" autoComplete="off" maxLength={48} required value={label} onChange={event => setLabel(event.target.value)} aria-describedby="license-pass-label-hint" placeholder="For example: Spring partner handoff…" />
          <p id="license-pass-label-hint" className="panel-note">Shown to whoever opens the pass. 48 characters or fewer.</p>
        </div>
        <div className="license-pass-field">
          <span className="ui-label" id="license-pass-format-label">Delivery format</span>
          <DeliveryFormatPicker format={format} onFormatChange={setFormat} />
          <p id="license-pass-format-hint" className="panel-note">{DELIVERY_FORMATS.find(item => item.value === format)?.detail}</p>
        </div>
        <div className="license-pass-terms">
          <div className="license-pass-terms-head"><span className="ui-label">Provider-reported defaults</span><Badge variant="muted">Read-only</Badge></div>
          <dl className="license-pass-terms-list">{termRows.map(row => <div key={row.key}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>
          <p className="panel-note">These are the account defaults the provider reports for a new lease. NodeHub cannot change them here, and a value the provider did not return stays “Not reported.”</p>
        </div>
        <div className="license-pass-builder-actions">
          <p id="license-pass-builder-status" role="status" className="panel-note">{!selected.length ? "Select at least one pass-ready license before preparing a draft." : handoffNeedsSnapshot ? "The complete account inventory is still building, so this handoff cannot be re-checked yet." : unverifiable.length ? "Every selected license must be re-checked against the current inventory first." : notReady.length ? `${notReady.length.toLocaleString()} selected ${notReady.length === 1 ? "license is" : "licenses are"} not pass-ready. Uncheck ${notReady.length === 1 ? "it" : "them"} before preparing a draft.` : !label.trim() ? "Add a pass label before preparing a draft." : `${selected.length.toLocaleString()} license${selected.length === 1 ? "" : "s"} ready to prepare as a ${formatLabel(format).toLocaleLowerCase()} handoff.`}</p>
          <Button type="submit" size="sm" disabled={!canPrepare} title={canPrepare ? "Build a local draft without sending a provider request" : "A pass label and at least one re-checked, pass-ready license are required"} aria-describedby="license-pass-builder-status"><PackageOpen size={14} aria-hidden="true" />Prepare local draft</Button>
        </div>
      </form>
      {draft && <div role="status" className="coverage-callout license-pass-draft mt-4"><Check size={16} aria-hidden="true" /><div><strong>Local pass draft ready</strong><p>{draft.licenseIds.length.toLocaleString()} license{draft.licenseIds.length === 1 ? "" : "s"} · {formatLabel(draft.format).toLocaleLowerCase()}, stored in this browser only. No provider request was sent, no lease terms changed, and no pass was issued.</p><dl className="license-pass-terms-list license-pass-draft-terms">{draft.terms.map(row => <div key={row.key}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl>{draftStale && <p className="license-pass-draft-warning">The label, format, selection, or reported defaults changed since this draft was prepared. Prepare it again to refresh the record.</p>}</div><Button variant="ghost" size="sm" onClick={() => setDraft(null)} aria-label="Discard local pass draft"><Trash2 size={14} aria-hidden="true" /></Button></div>}
    </CardContent></Card>

    {/* One compact unavailable state. There is deliberately no second disabled
        publish control and no separate boundary note: with no verified issuing
        route there is nothing to preview, copy, or act on. */}
    <section className="license-pass-delivery" aria-labelledby="license-pass-publish-heading">
      <div className="license-pass-delivery-head"><div><h3 id="license-pass-publish-heading" className="license-pass-delivery-title">Publishing unavailable</h3><p className="panel-note mt-1">No public link, embed snippet, or lease code exists for this pass, for {formatLabel(format).toLocaleLowerCase()} or any other format, so there is nothing to publish or copy.</p><p className="panel-note mt-1"><strong>Why publishing stays unavailable.</strong> The discovered route inventory does not contain a verified license-pass read or write contract, so NodeHub will not manufacture public links, embed snippets, or lease codes until route permissions, subject binding, and post-write behavior are captured.</p></div><Badge variant="muted">Not published</Badge></div>
    </section>

    <WorkspaceActions title="License pass actions" description="Keep handoff preparation close to inventory while the provider issuing contract is still under review." actions={[{ label: "Manage license inventory", href: "#/licenses", detail: "Open the account-wide inventory and focus a license for its full workspace." }, { label: "Review lease settings", href: "#/settings", detail: "Inspect provider-reported defaults before a pass can be issued." }]} />
  </div>;
}
