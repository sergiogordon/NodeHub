import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Button } from "./ui/button";
import { formatDate, formatRewardsUsd, parseMicros, utcDay } from "../lib/reward-format";
import { deriveUloMicros, shareLabel, type LicenseDistribution } from "../lib/license-share";
import { formatUptime } from "../lib/uptime-format";

export type ActivityDay = {
  date: string;
  amountMicros?: string | number | bigint | null;
  uptime?: number | null;
  buckets?: string[] | null;
  allocationCount?: number | null;
};

export type ActivityShare = "uno" | "ulo";

/** Pending allocations the provider has not released yet, for the license. */
export type ActivityPendingSummary = {
  amountMicros?: string | null;
  unlockState?: "scheduled" | "none" | "unknown" | null;
  nextUnlockAt?: string | null;
};

function weekday(date: string) {
  const day = utcDay(date);
  if (day === null) return "";
  return new Date(day).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
}

function pendingNote(pending: ActivityPendingSummary) {
  if (pending.unlockState === "scheduled" && pending.nextUnlockAt) return `Available ${formatDate(pending.nextUnlockAt)}`;
  if (pending.unlockState === "unknown") return "Availability date not reported";
  if (pending.unlockState === "none") return "No future availability reported";
  return "Availability not reported";
}

function hasPendingAmount(value: string | null | undefined) {
  if (!value) return false;
  try { return BigInt(value) > 0n; } catch { return false; }
}

/**
 * One returned UTC day. The summary row is itself the disclosure trigger, so a
 * day with provider detail opens in place instead of sending the operator to a
 * second lookup. Collapsed, the row keeps the same four reading columns.
 */
function ActivityRow({ day, share, distribution, alreadyEstimated = false, usualTask }: { day: ActivityDay; share: ActivityShare; distribution?: LicenseDistribution | null; alreadyEstimated?: boolean; usualTask: string | null }) {
  const [open, setOpen] = useState(false);
  const regionId = useId();
  const amount = parseMicros(day.amountMicros ?? null);
  const earned = amount !== null && amount > 0n;
  const none = amount !== null && amount === 0n;
  // ULO is derived from the current split, never read from the provider, so it
  // is rendered with an explicit estimate marker.
  const uloMicros = share === "ulo" ? deriveUloMicros(day.amountMicros ?? null, distribution) : null;
  const displayed = share === "ulo" ? uloMicros : amount;
  const estimated = share === "ulo" || alreadyEstimated;
  const tasks = [...new Set(day.buckets ?? [])].filter(Boolean);
  const hasDetail = tasks.length > 0 || typeof day.allocationCount === "number";
  // The task is only worth a cell when it differs from what most days show.
  const unusualTask = earned && tasks[0] && tasks[0] !== usualTask ? tasks[0] : null;
  return <li className="activity-item">
    <button
      type="button"
      className={"activity-row" + (earned ? " activity-row-earned" : "")}
      aria-expanded={hasDetail ? open : undefined}
      aria-controls={hasDetail ? regionId : undefined}
      disabled={!hasDetail}
      title={hasDetail ? undefined : "No task or allocation detail for this day"}
      onClick={() => setOpen(value => !value)}
    >
      <span className="activity-day">{formatDate(day.date)} <span className="activity-weekday">{weekday(day.date)}</span></span>
      <span className={"activity-uptime" + (typeof day.uptime === "number" && day.uptime < 0.6 ? " is-low" : "")} aria-label={`Uptime ${formatUptime(day.uptime)}`}>{formatUptime(day.uptime)}</span>
      <span className={"activity-reward" + (earned ? " is-earned" : "")} data-reward-label={estimated ? "ULO estimate" : "Rewards"} aria-label={`${estimated ? "Estimated ULO rewards" : "Rewards"} ${none ? "none recorded" : displayed === null ? "not reported" : formatRewardsUsd(displayed)}${estimated && displayed !== null && !none ? " estimated" : ""}`} title={estimated ? shareLabel("ulo", distribution) : shareLabel("uno", distribution)}>
        {displayed === null ? "Not reported" : none ? "None" : formatRewardsUsd(displayed)}
        {estimated && displayed !== null && !none && <span className="activity-estimate">est.</span>}
      </span>
      <span className="activity-meta">{unusualTask}</span>
      <ChevronRight size={14} aria-hidden="true" className={"activity-caret" + (open ? " is-open" : "")} />
    </button>
    {hasDetail && open && <div id={regionId} className="activity-detail">
      <div className="activity-detail-group">
        <span className="activity-detail-label">Task buckets</span>
        {tasks.length
          ? <span className="activity-detail-buckets">{tasks.map(bucket => <span key={bucket} className="activity-bucket">{bucket}</span>)}</span>
          : <span className="panel-note">No task categories returned for this day.</span>}
      </div>
      <div className="activity-detail-group">
        <span className="activity-detail-label">Allocations</span>
        <span className="activity-detail-value">{typeof day.allocationCount === "number" ? day.allocationCount.toLocaleString() : "Not returned"}</span>
      </div>
    </div>}
  </li>;
}

export function ActivityList({ days, empty, share = "uno", distribution, pending, alreadyEstimated = false, initialLimit }: { days: ActivityDay[]; empty: string; share?: ActivityShare; distribution?: LicenseDistribution | null; pending?: ActivityPendingSummary | null; alreadyEstimated?: boolean; /** Rows shown before "Show all"; omitted shows every day. */ initialLimit?: number }) {
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  if (!days.length) return <p className="trends-empty">{empty}</p>;
  const uloView = share === "ulo" || alreadyEstimated;
  const hasPending = Boolean(pending && hasPendingAmount(pending.amountMicros));
  const taskCounts = new Map<string, number>();
  for (const day of days) { const first = [...new Set(day.buckets ?? [])].filter(Boolean)[0]; if (first) taskCounts.set(first, (taskCounts.get(first) ?? 0) + 1); }
  const limited = initialLimit !== undefined && days.length > initialLimit;
  const shown = limited && !expanded ? days.slice(0, initialLimit) : days;
  const usualTask = [...taskCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return <>
    {(hasPending || uloView) && <div className="activity-summary">
      {hasPending && pending && <div className="activity-summary-item">
        <span className="activity-detail-label">{uloView ? "Pending unlock (UNO)" : "Pending unlock"}</span>
        <span className="activity-detail-value">{formatRewardsUsd(pending.amountMicros)}</span>
        <span className="panel-note">{pendingNote(pending)}</span>
      </div>}
      {uloView && <div className="activity-summary-item">
        <span className="activity-detail-label">ULO view</span>
        <span className="panel-note">{distribution ? `Estimated from this license's current ${distribution.unoPercentage}% UNO / ${distribution.uloPercentage}% ULO split. Past splits and operator credits may differ.` : "No license split was returned, so a ULO estimate is not available."}</span>
      </div>}
    </div>}
    <div className="activity-list-table">
      <div className="activity-list-header" aria-hidden="true"><span>Date (UTC)</span><span>Uptime</span><span>{uloView ? "ULO estimate" : "Rewards"}</span><span /><span /></div>
      <ol id={listId} className="activity-list" aria-label="License daily activity">
        {shown.map(day => <ActivityRow key={day.date} day={day} share={share} distribution={distribution} alreadyEstimated={alreadyEstimated} usualTask={usualTask} />)}
      </ol>
      {limited && <div className="activity-more"><span>Showing {shown.length.toLocaleString()} of {days.length.toLocaleString()} days</span><Button variant="outline" size="sm" aria-expanded={expanded} aria-controls={listId} onClick={() => setExpanded(value => !value)}>{expanded ? "Show fewer days" : `Show all ${days.length.toLocaleString()} days`}</Button></div>}
    </div>
  </>;
}
