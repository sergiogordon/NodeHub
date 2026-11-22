"use client";

import { useEffect, useRef, useState } from "react";
import { Download, LoaderCircle, RotateCw, TriangleAlert } from "lucide-react";
import { Button } from "../../src/components/ui/button";
import { agentErrorText, getLeaseReview, getLeaseReviewItems, type LeaseItem, type LeaseReview } from "./api";
import { POLL_MS, formatDay, percent, plural } from "./lease-format";

const HELD_SHOWN = 6;
const MAX_PAGES = 120;

// --- CSV ---------------------------------------------------------------------
const FORMULA = /^[=+\-@\t\r]/;
/** Text cells are quoted, and anything a spreadsheet could run as a formula gets a leading apostrophe. */
function text(value: unknown): string {
  let cell = value === null || value === undefined ? "" : Array.isArray(value) ? value.map(String).join("; ") : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (FORMULA.test(cell)) cell = `'${cell}`;
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}
/** A number we generated ourselves: written as is. */
const num = (value: number | null) => (value === null || !Number.isFinite(value) ? "" : String(value));
function dollars(micros: string | number | null): string {
  if (micros === null || micros === undefined || micros === "") return "";
  const value = Number(micros) / 1e6;
  return Number.isFinite(value) ? value.toFixed(6).replace(/0{1,4}$/, "") : "";
}
const HEADER = ["License ID", "Name", "Result", "Reason", "Last check-in", "Days online", "Days observed", "Rewards (USD)", "Lease start", "Lease end", "Claimed", "Groups", "Proof"];
function csvRow(item: LeaseItem): string {
  const claimed = typeof item.claimed === "boolean" ? (item.claimed ? "yes" : "no") : item.claimed;
  return [text(item.licenseId), text(item.name), text(item.verdict === "eligible" ? "Inactive" : "Held"), text(item.verdict === "eligible" ? "" : item.label ?? item.verdict), text(item.lastCheckIn), num(item.daysOnline), num(item.daysObserved), dollars(item.earnedMicros), text(item.leaseStart), text(item.leaseEnd), text(claimed), text(item.groups), text(item.proof)].join(",");
}

async function downloadCsv(review: LeaseReview, signal: AbortSignal) {
  const rows = [HEADER.map(text).join(",")];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result: { items: LeaseItem[]; next: string | null } = await getLeaseReviewItems(review.reviewId, after, signal);
    for (const item of result.items) rows.push(csvRow(item));
    if (!result.next) break;
    after = result.next;
  }
  if (signal.aborted) return;
  const url = URL.createObjectURL(new Blob(["﻿", rows.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" }));
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = `inactive-licenses-${(review.asOf ?? new Date().toISOString()).slice(0, 10)}.csv`;
    link.rel = "noopener";
    document.body.append(link);
    link.click();
    link.remove();
  } finally { setTimeout(() => URL.revokeObjectURL(url), 4000); }
}

/**
 * An inactive-license report, read from NodeHub by id. While the check runs it
 * is polled only as long as the agent's call is active and the panel is showing.
 */
export function LeaseReportCard({ reviewId, active, visible }: { reviewId: string; active: boolean; visible: boolean }) {
  const [review, setReview] = useState<LeaseReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const settled = review !== null && ["complete", "failed"].includes(review.state);

  useEffect(() => {
    if (!visible || settled) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const next = await getLeaseReview(reviewId, controller.signal);
        if (controller.signal.aborted) return;
        setReview(next); setError(null);
        if (["surveyed", "checking"].includes(next.state) && active) timer = setTimeout(() => void read(), Math.max(POLL_MS, next.retryAfterMs || 0));
      } catch (reason) { if (!controller.signal.aborted) setError(agentErrorText(reason)); }
    };
    void read();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [reviewId, visible, active, settled, attempt]);

  const saveRef = useRef<AbortController | null>(null);
  useEffect(() => () => saveRef.current?.abort(), []);
  const save = async () => {
    if (!review || saving) return;
    const controller = new AbortController();
    saveRef.current = controller;
    setSaving(true); setSaveError(null);
    try { await downloadCsv(review, controller.signal); }
    catch (reason) { if (!controller.signal.aborted) setSaveError(agentErrorText(reason)); }
    finally { if (saveRef.current === controller) saveRef.current = null; setSaving(false); }
  };

  if (!review) return <div className="agent-approval agent-lease" role="group" aria-label="Inactive licenses">{error
    ? <div className="agent-approval-row"><p className="agent-error-text" role="alert">{error}</p><Button size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}><RotateCw size={14} aria-hidden="true" />Try again</Button></div>
    : <p className="agent-muted"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Loading the report…</p>}</div>;

  const rule = review.criteria ? `Rule: ${review.criteria.meaning}, in the last ${review.windowDays} days` : `Last ${review.windowDays} days`;
  const checking = review.state === "checking" || review.state === "surveyed";
  const complete = review.state === "complete";
  const pct = percent(review.checked, review.toCheck);
  const held = showAll ? review.held : review.held.slice(0, HELD_SHOWN);
  return <div className="agent-approval agent-lease" role="group" aria-label="Inactive licenses report">
    <p className="agent-approval-title">{checking ? "Checking licenses" : complete ? "Inactive licenses" : "Report"}</p>
    <p className="agent-lease-rule">{rule}</p>

    {checking && <>
      <div className="agent-meter" role="progressbar" aria-label="Licenses checked" aria-valuemin={0} aria-valuemax={review.toCheck} aria-valuenow={review.checked} aria-valuetext={`${review.checked} of ${review.toCheck} checked`}><i style={{ width: `${pct}%` }} /></div>
      <p className="agent-muted" role="status">{review.toCheck > 0 ? `${review.checked.toLocaleString()} of ${review.toCheck.toLocaleString()} checked` : "Starting…"}{!active && " · paused"}</p>
      {!active && <p className="agent-muted">The check stopped before it finished. Ask the agent to continue it.</p>}
      {review.pause === "rate_limited" && active && <p className="agent-muted">uNetwork is limiting requests. Waiting a moment…</p>}
    </>}

    {complete && <>
      <p className="agent-lease-figure"><strong>{review.eligible.toLocaleString()}</strong><span>inactive{review.leased !== null ? ` of ${review.leased.toLocaleString()} leased` : ""}</span></p>
      {review.held.length > 0 && <div className="agent-lease-held">
        <p className="agent-subhead">Left out</p>
        <ul>{held.map(item => <li key={item.reason}><span>{item.label}</span><b>{item.count.toLocaleString()}</b></li>)}</ul>
        {review.held.length > HELD_SHOWN && <button type="button" className="agent-link" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>{showAll ? "Show fewer" : `Show all ${review.held.length}`}</button>}
      </div>}
      {review.history?.since && <p className="agent-muted agent-lease-note">Checked against daily history since {formatDay(review.history.since)}{review.history.controls > 0 ? `, tested on ${plural(review.history.controls, "known-active license")}` : ""}.</p>}
      {review.fresh && <p className="agent-muted agent-lease-note">Report expires for revoking 24 hours after it finished.</p>}
      {!review.fresh && <p className="agent-muted agent-lease-note">This report is more than 24 hours old, so it can’t be used to end leases. Run it again first.</p>}
    </>}

    {review.state === "failed" && <p className="agent-lease-failed"><TriangleAlert size={14} aria-hidden="true" /><span>{review.help ?? "The check couldn’t be completed, so nothing was marked inactive."}</span></p>}
    {error && <div className="agent-approval-row"><p className="agent-error-text" role="alert">{error}</p><Button size="sm" variant="outline" onClick={() => setAttempt(value => value + 1)}><RotateCw size={14} aria-hidden="true" />Try again</Button></div>}
    {complete && <div className="agent-approval-actions">
      <Button size="sm" variant="outline" onClick={() => void save()} disabled={saving} aria-busy={saving}>{saving ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}{saving ? "Preparing…" : "Download CSV"}</Button>
    </div>}
    {saveError && <div className="agent-approval-row"><p className="agent-error-text" role="alert">{saveError}</p><Button size="sm" variant="outline" onClick={() => void save()}><RotateCw size={14} aria-hidden="true" />Try again</Button></div>}
  </div>;
}
