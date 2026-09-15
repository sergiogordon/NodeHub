import { Clipboard, ExternalLink, FileKey2, Link2, PackageOpen, Plus, Search, ShieldCheck, Trash2 } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { LicensesOverview } from "../lib/bff-client";
import { formatDate, formatTimestampUtc } from "../lib/reward-format";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { MetricStrip } from "./metric-strip";
import { WorkspaceActions } from "./workspace-actions";
import type { HistoryContext } from "./license-history";
import { useLicenseDirectorySearch } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";

type License = NonNullable<LicensesOverview["licenses"]>[number];

const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
const count = (value: number | null | undefined) => value == null ? "—" : value.toLocaleString();
const normalized = (value: string | null | undefined) => value?.toLocaleLowerCase() ?? "";

function licenseStage(license: License) {
  if (license.flagged === true) return "Flagged";
  if (license.isLeased === true) return "Leased";
  if (license.isBound === true) return "Bound";
  return "Available to review";
}

function stageTone(stage: string): "success" | "warning" | "info" | "muted" {
  if (stage === "Flagged") return "warning";
  if (stage === "Leased") return "info";
  if (stage === "Bound") return "success";
  return "muted";
}

function canPrepareLicense(license: License) {
  return license.isLeased === false && license.inTransit !== true;
}

function LinkPreview({ tab, onTabChange }: { tab: "public" | "embed"; onTabChange: (tab: "public" | "embed") => void }) {
  const panelId = "dispenser-link-panel";
  return <Card className="dispenser-link-panel">
    <CardHeader className="dispenser-panel-header"><div><CardTitle>Public distribution</CardTitle><p className="panel-note mt-1">The visual workflow is ready for a verified provider dispenser route.</p></div><Badge variant="muted">Not published</Badge></CardHeader>
    <CardContent>
      <div className="workspace-tabs" role="tablist" aria-label="Dispenser link format"><button type="button" role="tab" id="dispenser-public-tab" aria-selected={tab === "public"} aria-controls={panelId} onClick={() => onTabChange("public")}>Public link</button><button type="button" role="tab" id="dispenser-embed-tab" aria-selected={tab === "embed"} aria-controls={panelId} onClick={() => onTabChange("embed")}>Embed on your website</button></div>
      <div id={panelId} className="dispenser-link-preview" role="tabpanel" aria-labelledby={tab === "public" ? "dispenser-public-tab" : "dispenser-embed-tab"} tabIndex={0}><div className="dispenser-link-icon" aria-hidden="true">{tab === "public" ? <Link2 size={18} /> : <ExternalLink size={18} />}</div><div className="min-w-0 flex-1"><p className="metric-label">{tab === "public" ? "Public URL" : "Embed snippet"}</p><p id="dispenser-link-state" className="mt-2 break-words font-mono text-sm text-[var(--text-muted)]">{tab === "public" ? "No URL generated" : "No embed code generated"}</p><p className="panel-note mt-2">Publishing is unavailable until the upstream dispenser endpoint, permissions, and lease-code handling are verified.</p></div><Button variant="outline" size="sm" disabled title={tab === "public" ? "No provider public URL has been generated" : "No provider embed code has been generated"} aria-describedby="dispenser-link-state"><Clipboard size={14} aria-hidden="true" />Copy</Button></div>
      <div className="dispenser-action-row"><Button variant="outline" size="sm" disabled title="Dispenser name and terms are not writable until the upstream route is verified" aria-describedby="dispenser-publish-boundary"><PackageOpen size={14} aria-hidden="true" />Name &amp; terms</Button><Button size="sm" disabled title="Publishing and lease-code generation are not verified" aria-describedby="dispenser-publish-boundary"><Plus size={14} aria-hidden="true" />Publish dispenser</Button></div>
    </CardContent>
  </Card>;
}

function InventoryRow({ license, selected, onToggle }: { license: License; selected: boolean; onToggle: () => void }) {
  const selectable = canPrepareLicense(license);
  const stage = licenseStage(license);
  return <div className={`dispenser-inventory-row${selected ? " is-selected" : ""}`} role="listitem">
    <label className="dispenser-check"><input type="checkbox" checked={selected} disabled={!selectable} title={!selectable ? license.inTransit === true ? "License is in transit" : license.isLeased === true ? "License is already leased" : "License eligibility was not explicitly reported" : undefined} onChange={onToggle} aria-label={`Select ${license.alias || shortId(license.id)} for dispenser draft`} /><span className="sr-only">Select</span></label>
    <div className="min-w-0"><p className="dispenser-license-name">{license.alias || "Unnamed license"}</p><p className="dispenser-license-subline" title={license.id}>{shortId(license.id)}{license.deviceName ? ` · ${license.deviceName}` : ""}</p></div>
    <Badge variant={stageTone(stage)}>{stage}</Badge>
    <div className="dispenser-row-fact"><span>Last check-in</span><strong>{formatTimestampUtc(license.validationLastSuccessAt)}</strong></div>
    <div className="dispenser-row-fact"><span>Lease ends</span><strong>{formatDate(license.leaseTo)}</strong></div>
    {license.inTransit ? <span className="dispenser-row-icon" title="License is in transit"><ExternalLink size={15} aria-hidden="true" /></span> : <span className="dispenser-row-icon" aria-hidden="true"><FileKey2 size={15} /></span>}
  </div>;
}

export function DispenserWorkspace({ data, missing, pagination, historyContext }: { data: LicensesOverview; missing: string[]; pagination?: ReactNode; historyContext?: HistoryContext }) {
  const [tab, setTab] = useState<"public" | "embed">("public");
  const [query, setQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [draftNotice, setDraftNotice] = useState(false);
  const search = useLicenseDirectorySearch({ query, page: searchPage, identity: historyContext?.identity, revision: historyContext?.revision, enabled: Boolean(historyContext?.identity && query.trim()), onUnauthorized: historyContext?.onUnauthorized });
  const searchActive = query.trim().length > 0;
  // A durable index answers with `coverage.state: "building"` while it is assembled
  // across invocations, which is progress rather than an empty result set.
  const searchPending = searchActive && (!search || search.loading || search.data?.coverage.state === "building");
  const searchUnavailable = searchActive && Boolean(search?.error && !search.data);
  const inventory = searchActive ? (search?.data?.licenses ?? []) : data.licenses ?? [];
  const filtered = useMemo(() => inventory.filter(license => [license.alias, license.id, license.deviceName, license.nodeId].map(normalized).some(value => !query.trim() || value.includes(query.trim().toLocaleLowerCase()))), [inventory, query]);
  const selectable = filtered.filter(canPrepareLicense);
  const selected = inventory.filter(license => selectedIds.has(license.id));
  const leased = data.summary?.leasedLicensesCount;
  const availableLoaded = inventory.filter(canPrepareLicense).length;
  const toggle = (id: string) => setSelectedIds(current => { const next = new Set(current); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const selectAll = () => setSelectedIds(current => { const next = new Set(current); const all = selectable.every(license => next.has(license.id)); selectable.forEach(license => all ? next.delete(license.id) : next.add(license.id)); return next; });
  return <div className="space-y-5">
    <MetricStrip label="Dispenser inventory summary" items={[
      { label: "Total inventory", value: count(data.summary?.totalLicensesCount), details: ["Provider-reported"] },
      { label: "Leased licenses", value: count(leased), details: ["Account summary"] },
      { label: "Unleased on page", value: count(availableLoaded), details: ["Eligible status is explicit only"] },
      { label: "Public dispenser", value: "Unavailable", details: ["No verified provider route"] },
    ]} />

    <LinkPreview tab={tab} onTabChange={setTab} />

    <Card className="dispenser-inventory-panel"><CardHeader className="dispenser-panel-header"><div><CardTitle>Your licenses</CardTitle><p className="panel-note mt-1">Select explicit unleased licenses to prepare a local draft. Nothing is published or changed.</p></div><div className="flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={!selectable.length} title={!selectable.length ? "No explicitly unleased, not-in-transit licenses are loaded on this page" : "Select every eligible license on this page"} aria-describedby="dispenser-selection-boundary" onClick={selectAll}>{selected.length && selectable.every(license => selectedIds.has(license.id)) ? "Clear available" : "Select available"}</Button><Button size="sm" disabled={!selected.length} title={!selected.length ? "Select an eligible license before preparing a local draft" : "Prepare a local draft without sending a provider request"} aria-describedby="dispenser-selection-boundary" onClick={() => setDraftNotice(true)}><PackageOpen size={14} aria-hidden="true" />Prepare draft</Button></div></CardHeader><CardContent>
      {draftNotice && <div role="status" className="coverage-callout mb-4"><ShieldCheck size={16} aria-hidden="true" /><div><strong>Local dispenser draft prepared</strong><p>{selected.length.toLocaleString()} license{selected.length === 1 ? "" : "s"} selected in this browser only. No provider request was sent and no lease terms changed.</p></div><Button variant="ghost" size="sm" onClick={() => setDraftNotice(false)} aria-label="Dismiss draft notice"><Trash2 size={14} aria-hidden="true" /></Button></div>}
      <div className="dispenser-filter-row"><label className="dispenser-search"><span className="sr-only">Search all licenses by alias, ID, node, or device</span><Input aria-label="Search all licenses by alias, ID, node, or device" name="dispenser-search" autoComplete="off" type="search" placeholder="Search all licenses by alias or last 4" value={query} onChange={event => { setQuery(event.target.value); setSearchPage(1); }} /><Search size={16} aria-hidden="true" /></label><span className="panel-note">{searchActive ? searchPending ? "Preparing complete inventory search…" : `${filtered.length.toLocaleString()} of ${search?.data?.pagination.totalCount?.toLocaleString() ?? "—"} indexed matches` : `${filtered.length.toLocaleString()} of ${inventory.length.toLocaleString()} loaded on this page`}</span></div>
      <div id="dispenser-selection-boundary" className="dispenser-selection-row"><span>{selected.length ? `${selected.length.toLocaleString()} selected` : "No licenses selected"}</span><span className="panel-note">Only rows explicitly unleased and not in transit can be selected.</span></div>
      {searchPending && <p role="status" className="loading-line">Searching the complete provider-reported inventory…</p>}
      {searchUnavailable && <p role="alert" className="state-callout mb-3 p-3 text-sm">The complete inventory search is unavailable right now. Clear the query to browse the loaded page.</p>}
      {missing.includes("licenses.list") ? <div className="dispenser-empty">License inventory is unavailable from the provider right now.</div> : searchPending ? <div className="dispenser-empty">Searching the account index…</div> : searchUnavailable ? <div className="dispenser-empty">Search is unavailable. Clear the query to browse the loaded page.</div> : filtered.length ? <div className="dispenser-inventory-list" role="list" aria-label="Dispenser license inventory">{filtered.map(license => <InventoryRow key={license.id} license={license} selected={selectedIds.has(license.id)} onToggle={() => toggle(license.id)} />)}</div> : <div className="dispenser-empty">{inventory.length ? "No licenses match this search." : "No licenses returned for this account."}</div>}
      {searchActive ? <LicenseDirectoryPagination label="Dispenser license search" info={search?.data?.pagination} loading={Boolean(search?.loading)} onChange={setSearchPage} /> : pagination}
    </CardContent></Card>

    <div id="dispenser-publish-boundary" className="coverage-callout" role="note"><ShieldCheck size={16} aria-hidden="true" /><div><strong>Why publishing stays disabled</strong><p>The discovered route inventory does not contain a verified dispenser read or write contract. NodeHub will not manufacture public links or expose lease codes until route permissions, subject binding, and post-write behavior are captured.</p></div></div>
    <WorkspaceActions title="Dispenser actions" description="Keep distribution preparation close to inventory while the provider publishing contract is still under review." actions={[{ label: "Manage license inventory", href: "#/licenses", detail: "Open full filters, groups, aliases, and review-only actions." }, { label: "Review lease settings", href: "#/settings", detail: "Inspect provider-reported defaults before publishing is enabled." }, { label: "Publish a public dispenser", detail: "Upstream route and lease-code lifecycle are not verified.", disabled: true }]} />
  </div>;
}
