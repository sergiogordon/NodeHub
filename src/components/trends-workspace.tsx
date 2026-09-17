import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { LicenseHistory, type HistoryContext } from "./license-history";
import { RewardAnalytics } from "./reward-analytics";
import { DataTable } from "./data-table";
import type { DashboardSummary, EarningLicenseCounts, StatisticsOverview } from "../lib/bff-client";
import { earningsRangeToOperatorWindow, operatorContextHref, operatorWindowToEarningsRange, useOperatorContext } from "../lib/operator-context";
import { formatDate, formatTimestampUtc } from "../lib/reward-format";
import { maskIdentifier } from "../lib/license-display";
import type { EarningsRange } from "../lib/earnings-series";
import type { FleetScanResource } from "../lib/fleet-scan-resource";

/** Trends owns the historical range; 1D stays out because the source is a UTC-day total. */
const TREND_RANGES: EarningsRange[] = ["7D", "30D", "90D", "All"];
const MAX_SELECTOR_MATCHES = 50;

const shortId = (value: string) => maskIdentifier(value, true);

type LicenseChoice = {
  licenseId: string;
  alias: string | null;
  /** Where Trends learned about this license, so the copy can stay exact. */
  origin: "scan" | "returned" | "focused";
};

/**
 * A license is selectable when a read has already named it: the current
 * returned performance page, the last complete ownership-checked scan, or the
 * focused-license context carried in from another workspace.
 */
function licenseChoices(statistics: StatisticsOverview, scan: FleetScanResource | undefined, focusedLicenseId: string | null): LicenseChoice[] {
  const byId = new Map<string, LicenseChoice>();
  const add = (row: { licenseId?: string | null; alias?: string | null } | undefined, origin: LicenseChoice["origin"]) => {
    if (!row || typeof row.licenseId !== "string" || !row.licenseId) return;
    const existing = byId.get(row.licenseId);
    if (existing) {
      if (!existing.alias && row.alias) existing.alias = row.alias;
      return;
    }
    byId.set(row.licenseId, { licenseId: row.licenseId, alias: row.alias ?? null, origin });
  };
  for (const row of scan?.data?.rows ?? []) add(row, "scan");
  for (const row of statistics.licensePerformance ?? []) add(row, "returned");
  if (focusedLicenseId && !byId.has(focusedLicenseId)) byId.set(focusedLicenseId, { licenseId: focusedLicenseId, alias: null, origin: "focused" });
  return [...byId.values()].sort((left, right) => (left.alias ?? left.licenseId).localeCompare(right.alias ?? right.licenseId) || left.licenseId.localeCompare(right.licenseId));
}

const licenseLabel = (choice: LicenseChoice) => choice.alias ? `${choice.alias} · ${shortId(choice.licenseId)}` : choice.licenseId;

/**
 * Searchable, keyboard-operable license selector. The combobox pattern keeps a
 * single tab stop: arrows move the active option, Enter selects, Escape
 * clears, and the text input stays the labelled control.
 */
function LicenseSelector({ choices, selectedId, onSelect }: { choices: LicenseChoice[]; selectedId: string | null; onSelect: (choice: LicenseChoice) => void }) {
  const baseId = useId();
  const listId = `${baseId}-list`;
  const optionId = (index: number) => `${baseId}-option-${index}`;
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const normalized = query.trim().toLocaleLowerCase();
  const matches = useMemo(
    () => choices.filter(choice => !normalized || (choice.alias ?? "").toLocaleLowerCase().includes(normalized) || choice.licenseId.toLocaleLowerCase().includes(normalized)),
    [choices, normalized],
  );
  const visible = matches.slice(0, MAX_SELECTOR_MATCHES);
  const activeIndexSafe = visible.length ? Math.min(activeIndex, visible.length - 1) : 0;
  const active = visible[activeIndexSafe] ?? null;

  useEffect(() => { setActiveIndex(0); }, [normalized]);

  const choose = (choice: LicenseChoice) => {
    onSelect(choice);
    setQuery("");
    setOpen(false);
    setActiveIndex(0);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      setActiveIndex(current => Math.max(0, Math.min(visible.length - 1, current + (event.key === "ArrowDown" ? 1 : -1))));
      return;
    }
    if (event.key === "Enter") {
      if (open && active) { event.preventDefault(); choose(active); }
      return;
    }
    if (event.key === "Escape") { setOpen(false); setQuery(""); }
  };

  return <div className="license-selector">
    <label className="chart-control-label block max-w-xl" htmlFor={`${baseId}-input`}>
      <span>Search licenses</span>
      <div className="license-selector-control">
        <Search className="license-selector-icon" size={15} aria-hidden="true" />
        <input
          id={`${baseId}-input`}
          type="text"
          role="combobox"
          className="ui-field license-selector-input min-h-11 w-full px-3"
          aria-label="Search licenses by alias or license ID"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && active ? optionId(activeIndexSafe) : undefined}
          name="trends-license-search"
          spellCheck={false}
          placeholder="Alias or license ID…"
          autoComplete="off"
          value={query}
          onChange={event => { setQuery(event.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </div>
    </label>
    {open && <ul id={listId} role="listbox" aria-label="Matching licenses" className="license-selector-list">
      {visible.length ? visible.map((choice, index) => <li
        key={choice.licenseId}
        id={optionId(index)}
        role="option"
        aria-selected={choice.licenseId === selectedId}
        data-active={index === activeIndexSafe ? "true" : "false"}
        className="license-selector-option"
        onMouseDown={event => { event.preventDefault(); choose(choice); }}
      >
        <span className="license-selector-option-title">{licenseLabel(choice)}</span>
        {choice.origin === "focused" && <span className="panel-note">Focused from another view · not in the current returned list</span>}
      </li>) : <li role="presentation" className="license-selector-empty">No license matches this search.</li>}
    </ul>}
    <p className="panel-note mt-2">
      {normalized
        ? `${visible.length.toLocaleString()}${matches.length > visible.length ? ` of ${matches.length.toLocaleString()}` : ""} matching ${matches.length === 1 ? "license" : "licenses"} shown.`
        : `${choices.length.toLocaleString()} ${choices.length === 1 ? "license is" : "licenses are"} selectable from the data already loaded on this page.`}
    </p>
  </div>;
}

/**
 * Earning-license numbers are NodeHub complete-scan observations, not provider
 * daily history: one discreet read per scan, never interpolated between reads.
 */
function EarningLicenseObservationHistory({ history }: { history: NonNullable<EarningLicenseCounts["history"]> }) {
  const rows = history.slice().sort((left, right) => left.date.localeCompare(right.date));
  if (!rows.length) return null;
  return <details className="mt-5 border-t border-[var(--border-soft)] pt-3">
    <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium text-[var(--text-strong)]">View {rows.length.toLocaleString()} scan observation{rows.length === 1 ? "" : "s"}</summary>
    <div className="mt-3"><DataTable label="Earning-license scan observations" headers={["Scan date (UTC)", "Observed (UTC)", "24H", "7D", "30D"]} rows={rows.map(row => [formatDate(row.date), formatTimestampUtc(row.observedAt), row.last24h.toLocaleString(), row.last7Days.toLocaleString(), row.last30Days.toLocaleString()])} /></div>
    <p className="panel-note mt-3">Only returned scan dates are shown. A gap means no NodeHub observation was recorded; it is never backfilled.</p>
  </details>;
}

function EarningLicenseObservations({ scan, counts }: { scan?: FleetScanResource; counts?: EarningLicenseCounts | null }) {
  const data = scan?.data ?? counts ?? null;
  const history = counts?.history ?? [];
  return <Card className="table-panel" role="region" aria-label="Earning-license observations">
    <CardHeader><CardTitle>Earning-license observations</CardTitle><p className="panel-note">Earning-license counts are NodeHub complete-scan observations: one discrete read per scan. Missing scan dates are never backfilled, and no provider-native daily license series is implied.</p></CardHeader>
    <CardContent>
      {data ? <>
        <dl className="grid gap-3 sm:grid-cols-2">
          <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><dt className="metric-label">Licenses covered</dt><dd className="metric-value mt-2 text-xl tabular-nums">{data.totalLicenses.toLocaleString()}</dd><dd className="panel-note mt-1">Every owned page checked</dd></div>
          <div className="metric-inset rounded-xl border border-[var(--border)] p-4"><dt className="metric-label">Received</dt><dd className="metric-value mt-2 text-lg tabular-nums">{formatTimestampUtc(data.fetchedAt)}</dd><dd className="panel-note mt-1">UTC · latest complete scan</dd></div>
        </dl>
        <p className="panel-note mt-4 border-t border-[var(--border-soft)] pt-4">The full scan stays on fleet-analysis surfaces, so opening Trends never starts or restarts a two-minute fleet read. One observation is one read of the account at that instant.</p>
        <EarningLicenseObservationHistory history={history} />
      </> : scan?.resource?.loading ? <p role="status" className="py-6 text-sm text-[var(--text-muted)]">Loading the last complete-scan observation…</p> : scan?.resource?.error ? <p role="alert" className="state-callout p-4 text-sm">{scan.resource.error} No observation is shown until a complete scan succeeds.</p> : <div className="empty-state rounded-lg border border-dashed border-[var(--border-strong)] p-5">
        <p className="text-sm font-medium text-[var(--text-strong)]">No complete-scan observation is recorded for this account here yet.</p>
        <p className="panel-note mt-2">Earning-license counts appear only after a complete ownership-checked scan. Trends never starts that scan and never fills a missing observation date.</p>
        <a className="section-link mt-3" href={operatorContextHref("#/nodes")}>Open Nodes to run full fleet analysis</a>
      </div>}
    </CardContent>
  </Card>;
}

function LicenseDrilldown({ choices, selectedId, onSelect, historyContext }: { choices: LicenseChoice[]; selectedId: string | null; onSelect: (choice: LicenseChoice) => void; historyContext: HistoryContext }) {
  const selected = choices.find(choice => choice.licenseId === selectedId) ?? null;
  return <Card className="table-panel">
    <CardHeader><CardTitle>License history</CardTitle><p className="panel-note">Pick one license to see its recorded rewards, uptime, and observed task categories. Days without a returned record stay visibly unavailable.</p></CardHeader>
    <CardContent>
      {!choices.length ? <p className="py-8 text-sm text-[var(--text-muted)]">No license is named by the data loaded on this page yet, so per-license history cannot be selected. Open Licenses or run a complete scan in Insights to name one.</p> : <>
        <LicenseSelector choices={choices} selectedId={selectedId} onSelect={onSelect} />
        {selected && <div className="mt-4 border-t border-[var(--border-soft)] pt-4">
          <p className="metric-label">Selected license</p>
          <p className="mt-1 break-all text-sm font-semibold text-[var(--text-strong)]">{selected.alias || shortId(selected.licenseId)}</p>
          <p className="mt-1 break-all text-xs text-[var(--text-subtle)]">{selected.licenseId}</p>
          {selected.origin === "focused" && <p className="panel-note mt-2">Focused from another view. This license is not named by the current returned list, so its history is requested directly from the account endpoint.</p>}
        </div>}
        {selected && <div className="mt-4"><LicenseHistory key={selected.licenseId} licenseId={selected.licenseId} initiallyOpened compact {...historyContext} /></div>}
      </>}
    </CardContent>
  </Card>;
}

export function Trends({ summary, summaryMissing, statistics, historyContext, scan, earningCounts = null }: { summary: DashboardSummary; summaryMissing: string[]; statistics: StatisticsOverview; historyContext: HistoryContext; scan?: FleetScanResource; earningCounts?: EarningLicenseCounts | null }) {
  const { context, updateContext } = useOperatorContext();
  const contextRange = operatorWindowToEarningsRange(context.window);
  const contextTrendRange = TREND_RANGES.includes(contextRange) ? contextRange : null;
  const [range, setRange] = useState<EarningsRange>(() => contextTrendRange ?? "30D");
  const [selectedId, setSelectedId] = useState<string | null>(context.licenseId);
  const choices = useMemo(() => licenseChoices(statistics, scan, context.licenseId), [statistics, scan, context.licenseId]);
  const unavailable = summaryMissing.includes("rewards.daily-statistics");

  // A direct link, or a context change from another workspace, always wins over
  // whatever Trends had selected locally.
  useEffect(() => { if (context.licenseId) setSelectedId(context.licenseId); }, [context.licenseId]);
  // A shared window from another workspace keeps the same meaning here, so the
  // chart follows it. A 24-hour window has no Trends series (the source returns
  // one UTC-day total, not an intra-day curve), so it is normalised to 30D
  // instead of labelling a single day a historical range.
  useEffect(() => {
    if (contextTrendRange) setRange(contextTrendRange);
    else updateContext({ window: "30d" });
  }, [contextTrendRange, updateContext]);

  const selectRange = (next: EarningsRange) => {
    setRange(next);
    const operatorWindow = earningsRangeToOperatorWindow(next);
    if (operatorWindow) updateContext({ window: operatorWindow });
  };
  const selectLicense = (choice: LicenseChoice) => {
    setSelectedId(choice.licenseId);
    updateContext({ licenseId: choice.licenseId });
  };
  const effectiveSelectedId = selectedId ?? choices[0]?.licenseId ?? null;

  return <div className="space-y-5">
    <section className="trends-history chart-toolbar" aria-labelledby="trends-history-title">
      <div><h2 id="trends-history-title">Rewards history</h2><p className="panel-note mt-1">One chart across the selected period. The range also sets the shared window used by the other workspaces.</p></div>
      <div role="group" aria-label="Rewards range" className="chart-periods">
        {TREND_RANGES.map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => selectRange(value)}>{value}</Button>)}
      </div>
    </section>
    <Trend daily={summary.daily} unavailable={unavailable} range={range} analysisMode />
    <EarningLicenseObservations scan={scan} counts={earningCounts} />
    <LicenseDrilldown choices={choices} selectedId={effectiveSelectedId} onSelect={selectLicense} historyContext={historyContext} />
    <RewardAnalytics daily={summary.daily} compact />
  </div>;
}
