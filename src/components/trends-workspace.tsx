import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { Search } from "lucide-react";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Trend } from "./earnings-trend";
import { LicenseHistory, TrendsStat, TrendsStats, type HistoryContext } from "./license-history";
import { RewardAnalytics } from "./reward-analytics";
import { DataTable } from "./data-table";
import type { DashboardSummary, EarningLicenseCounts, StatisticsOverview } from "../lib/bff-client";
import { earningsRangeToOperatorWindow, isTrendsNinetyDay, operatorContextHref, setTrendsNinetyDay, operatorWindowToEarningsRange, useOperatorContext } from "../lib/operator-context";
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
    <label className="license-selector-label" htmlFor={`${baseId}-input`}>
      <span className="sr-only">Search licenses</span>
      <div className="license-selector-control">
        <Search className="license-selector-icon" size={15} aria-hidden="true" />
        <input
          id={`${baseId}-input`}
          type="text"
          role="combobox"
          className="ui-field license-selector-input"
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
        {choice.origin === "focused" && <span className="panel-note">Opened from another page · not in the loaded list</span>}
      </li>) : <li role="presentation" className="license-selector-empty">No license matches this search.</li>}
    </ul>}
    <p className="panel-note">
      {normalized
        ? `${visible.length.toLocaleString()}${matches.length > visible.length ? ` of ${matches.length.toLocaleString()}` : ""} matching ${matches.length === 1 ? "license" : "licenses"} shown.`
        : `${choices.length.toLocaleString()} ${choices.length === 1 ? "license" : "licenses"} available.`}
    </p>
  </div>;
}

/** Earning-license counts are NodeHub scan observations, not a provider daily series. */
function EarningLicenseObservationHistory({ history }: { history: NonNullable<EarningLicenseCounts["history"]> }) {
  const rows = history.slice().sort((left, right) => left.date.localeCompare(right.date));
  if (!rows.length) return null;
  return <details className="trends-disclosure">
    <summary>View {rows.length.toLocaleString()} scan observation{rows.length === 1 ? "" : "s"}</summary>
    <DataTable label="Earning-license scan observations" headers={["Scan date (UTC)", "Observed (UTC)", "24H", "7D", "30D"]} rows={rows.map(row => [formatDate(row.date), formatTimestampUtc(row.observedAt), row.last24h.toLocaleString(), row.last7Days.toLocaleString(), row.last30Days.toLocaleString()])} />
  </details>;
}

function EarningLicenseObservations({ scan, counts }: { scan?: FleetScanResource; counts?: EarningLicenseCounts | null }) {
  const data = scan?.data ?? counts ?? null;
  const history = counts?.history ?? [];
  const hint = data ? `${data.totalLicenses.toLocaleString()} licenses · scan ${formatTimestampUtc(data.fetchedAt)} UTC` : scan?.resource?.loading ? "Loading" : "No complete scan yet";
  return <details className="trends-disclosure trends-fold" aria-label="Earning-license observations">
    <summary>Earning-license observations<span className="trends-fold-note">{hint}</span></summary>
    <div className="trends-body">
      <p className="panel-note">Counts come from NodeHub's complete scans of your account, one reading per scan. Missing scan dates are never backfilled. Trends never starts a scan.</p>
      {data ? <>
        <TrendsStats>
          <TrendsStat label="Licenses covered" value={data.totalLicenses.toLocaleString()} note="Every owned page checked" />
          <TrendsStat label="Received" value={formatTimestampUtc(data.fetchedAt)} note="UTC, latest complete scan" />
        </TrendsStats>
        <EarningLicenseObservationHistory history={history} />
      </> : scan?.resource?.loading ? <p role="status" className="trends-empty">Loading the latest scan…</p> : scan?.resource?.error ? <p role="alert" className="state-callout p-4 text-sm">{scan.resource.error} No observation is shown until a complete scan succeeds.</p> : <div className="trends-empty-block">
        <p className="trends-empty-title">No complete-scan observation is recorded for this account here yet.</p>
        <p className="panel-note">Counts appear after a complete ownership-checked scan.</p>
        <a className="section-link" href={operatorContextHref("#/nodes")}>Open Nodes to run full fleet analysis</a>
      </div>}
    </div>
  </details>;
}

function LicenseDrilldown({ choices, selectedId, onSelect, historyContext }: { choices: LicenseChoice[]; selectedId: string | null; onSelect: (choice: LicenseChoice) => void; historyContext: HistoryContext }) {
  const selected = choices.find(choice => choice.licenseId === selectedId) ?? null;
  return <Card className="table-panel">
    <CardHeader><CardTitle>License history</CardTitle><p className="panel-note">Pick a license to see its daily rewards, uptime and task categories.</p></CardHeader>
    <CardContent className="trends-body">
      {!choices.length ? <p className="trends-empty">No licenses are loaded yet. Open Licenses, or run a complete scan in Insights, then come back.</p> : <>
        <LicenseSelector choices={choices} selectedId={selectedId} onSelect={onSelect} />
        {selected && <div className="trends-selected">
          <p className="trends-selected-label">Selected license</p>
          <p className="trends-selected-name">{selected.alias || shortId(selected.licenseId)}</p>
          <p className="trends-selected-id">{selected.licenseId}</p>
          {selected.origin === "focused" && <p className="panel-note">Opened from another page. It is not in the loaded list, so its history is read directly.</p>}
        </div>}
        {selected && <LicenseHistory key={selected.licenseId} licenseId={selected.licenseId} initiallyOpened compact foldDetails {...historyContext} />}
      </>}
    </CardContent>
  </Card>;
}

export function Trends({ summary, summaryMissing, statistics, historyContext, scan, earningCounts = null }: { summary: DashboardSummary; summaryMissing: string[]; statistics: StatisticsOverview; historyContext: HistoryContext; scan?: FleetScanResource; earningCounts?: EarningLicenseCounts | null }) {
  const { context, updateContext } = useOperatorContext();
  const contextRange = operatorWindowToEarningsRange(context.window);
  const contextTrendRange = TREND_RANGES.includes(contextRange) ? contextRange : null;
  const range: EarningsRange = isTrendsNinetyDay() ? "90D" : contextTrendRange ?? "30D";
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
  const ninetyDay = range === "90D";
  useEffect(() => {
    if (!ninetyDay && !contextTrendRange) updateContext({ window: "30d" });
  }, [ninetyDay, contextTrendRange, updateContext]);

  const selectRange = (next: EarningsRange) => {
    if (next === "90D") {
      setTrendsNinetyDay();
      return;
    }
    const operatorWindow = earningsRangeToOperatorWindow(next);
    if (operatorWindow) updateContext({ window: operatorWindow });
  };
  const selectLicense = (choice: LicenseChoice) => {
    setSelectedId(choice.licenseId);
    updateContext({ licenseId: choice.licenseId });
  };
  const effectiveSelectedId = selectedId ?? choices[0]?.licenseId ?? null;

  return <div className="trends-page">
    <section className="trends-history chart-toolbar" aria-labelledby="trends-history-title">
      <div><h2 id="trends-history-title">Rewards history</h2><p className="panel-note">7D, 30D and All also set the window on other pages. 90D applies to this page only.</p></div>
      <div role="group" aria-label="Rewards range" className="chart-periods">
        {TREND_RANGES.map(value => <Button key={value} variant={range === value ? "outline" : "ghost"} size="sm" aria-pressed={range === value} onClick={() => selectRange(value)}>{value}</Button>)}
      </div>
    </section>
    <Trend daily={summary.daily} unavailable={unavailable} range={range} analysisMode />
    <EarningLicenseObservations scan={scan} counts={earningCounts} />
    <LicenseDrilldown choices={choices} selectedId={effectiveSelectedId} onSelect={selectLicense} historyContext={historyContext} />
    <details className="trends-disclosure trends-fold"><summary>Reward patterns<span className="trends-fold-note">Whole account</span></summary><RewardAnalytics daily={summary.daily} compact titleHidden /></details>
  </div>;
}
