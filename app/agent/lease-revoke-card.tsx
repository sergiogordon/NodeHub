"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, OctagonX, TriangleAlert, X } from "lucide-react";
import { Button } from "../../src/components/ui/button";
import { AgentApiError, agentErrorText, decideAction, getAction, getLeaseRevokeList, stopAction, type AgentAction, type LeaseBatch, type LeaseRevokeItem } from "./api";
import { POLL_MS, formatDay, percent, plural, shortId } from "./lease-format";

const STOPPED: Record<string, string> = {
  first_not_confirmed: "Stopped. The first lease couldn’t be confirmed as ended, so no others were touched.",
  repeated_failures: "Stopped. Two leases in a row couldn’t be confirmed as ended.",
  stopped_by_owner: "Stopped at your request.",
  approval_window_ended: "Stopped. The approval ran out of time (12 hours). Anything left needs a new approval.",
};
const REASONS: Record<string, string> = {
  provider_refused: "uNetwork refused to end it",
  lease_still_present: "Still leased afterwards",
  readback_failed: "Couldn’t be checked afterwards",
  outcome_unclear: "No clear answer from uNetwork",
  interrupted: "Interrupted while ending",
};
const ENDED: Partial<Record<AgentAction["state"], string>> = {
  rejected: "Not approved. No leases were ended.",
  expired: "Expired. No leases were ended.",
  failed: "Not run. No leases were ended.",
  verified: "Finished.",
  unconfirmed: "Finished, but not everything could be confirmed.",
};
const reasonText = (item: { reason: string; label: string | null }) => item.label ?? REASONS[item.reason] ?? item.reason.replace(/_/g, " ");
const count = (batch: LeaseBatch, key: keyof LeaseBatch["counts"]) => batch.counts[key] ?? 0;
const tally = (batch: LeaseBatch) => ({
  ended: count(batch, "revoked"),
  alone: count(batch, "skipped") + count(batch, "already_ended") + count(batch, "failed"),
  unconfirmed: count(batch, "unconfirmed"),
  left: batch.left ?? count(batch, "queued") + count(batch, "dispatching"),
});

function Progress({ batch }: { batch: LeaseBatch }) {
  const { ended, alone, unconfirmed, left } = tally(batch);
  const settled = batch.count - left;
  return <div className="agent-lease-progress">
    <div className="agent-meter" role="progressbar" aria-label="Leases processed" aria-valuemin={0} aria-valuemax={batch.count} aria-valuenow={settled} aria-valuetext={`${settled} of ${batch.count} processed`}><i style={{ width: `${percent(settled, batch.count)}%` }} /></div>
    <Counts ended={ended} alone={alone} unconfirmed={unconfirmed} left={left} />
  </div>;
}
function Counts({ ended, alone, unconfirmed, left }: { ended: number; alone: number; unconfirmed: number; left: number }) {
  return <dl className="agent-counts">
    <div><dt>Ended</dt><dd>{ended.toLocaleString()}</dd></div>
    <div><dt>Left alone</dt><dd>{alone.toLocaleString()}</dd></div>
    <div><dt>Unconfirmed</dt><dd>{unconfirmed.toLocaleString()}</dd></div>
    <div><dt>Remaining</dt><dd>{left.toLocaleString()}</dd></div>
  </dl>;
}

function LeaseList({ actionId, total }: { actionId: string; total: number }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<LeaseRevokeItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const listId = useId();
  useEffect(() => () => controller.current?.abort(), []);
  const load = async (after: number | null) => {
    if (loading) return;
    controller.current?.abort();
    const current = controller.current = new AbortController();
    setLoading(true); setError(null);
    try {
      const page = await getLeaseRevokeList(actionId, after, current.signal);
      if (current.signal.aborted) return;
      setItems(list => after === null ? page.items : [...list, ...page.items]);
      setNext(page.next); setLoaded(true);
    } catch (reason) { if (!current.signal.aborted) setError(agentErrorText(reason)); }
    finally { if (!current.signal.aborted) setLoading(false); }
  };
  const toggle = () => { const value = !open; setOpen(value); if (value && !loaded) void load(null); };
  return <div className="agent-lease-list">
    <button type="button" className="agent-link" aria-expanded={open} aria-controls={listId} onClick={toggle}><ChevronDown size={14} aria-hidden="true" data-open={open || undefined} />{open ? "Hide the list" : `See the ${plural(total, "lease")}`}</button>
    {open && <div id={listId} className="agent-lease-rows" role="region" aria-label="Leases to end" tabIndex={0}>
      {items.length > 0 && <ul>{items.map(item => <li key={item.licenseId}>
        <span className="agent-lease-name">{item.name ?? "Unnamed license"}<small>{shortId(item.licenseId)}</small></span>
        <span className="agent-lease-dates"><span>Last check-in {item.lastCheckIn ? formatDay(item.lastCheckIn) : "never"}</span><span>Lease ends {formatDay(item.leaseEnd)}</span></span>
      </li>)}</ul>}
      {loading && <p className="agent-muted"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Loading…</p>}
      {error && <p className="agent-error-text" role="alert">{error}</p>}
      {!loading && next !== null && <Button size="sm" variant="outline" onClick={() => void load(next)}>Show more</Button>}
      {!loading && error && !loaded && <Button size="sm" variant="outline" onClick={() => void load(null)}>Try again</Button>}
    </div>}
  </div>;
}

/**
 * Approving, running and stopping an approved list of lease ends. Everything is
 * read from NodeHub by id. Nothing the model wrote is shown as fact, and the
 * decision is recorded with the owner's own session before the agent is told.
 */
export function LeaseRevokeCard({ actionId, callState, open, resuming, visible = true, onAnswer }: {
  actionId: string;
  callState: string;
  open: boolean;
  resuming: boolean;
  visible?: boolean;
  onAnswer: (decision: "approve" | "deny") => Promise<void>;
}) {
  const [action, setAction] = useState<AgentAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approve" | "reject" | "continue" | "stop" | null>(null);
  const [answered, setAnswered] = useState(false);
  const [reload, setReload] = useState(0);
  const [typed, setTyped] = useState("");
  const [, tick] = useState(0);
  const inflight = useRef(false);
  const inputId = useId();

  useEffect(() => {
    const controller = new AbortController();
    getAction(actionId, controller.signal)
      .then(next => { setAction(next); setError(null); })
      .catch(reason => { if (!controller.signal.aborted) setError(agentErrorText(reason)); });
    return () => controller.abort();
  }, [actionId, callState, open, reload]);
  useEffect(() => {
    if (!open || !action) return;
    const left = Date.parse(action.expiresAt) - Date.now();
    if (left <= 0) return;
    const timer = setTimeout(() => tick(value => value + 1), Math.min(left + 250, 2_000_000));
    return () => clearTimeout(timer);
  }, [open, action]);

  const batch = action?.leases ?? null;
  // The call ended (a new message, Stop, a reload) with part of the list still to do.
  const paused = !open && ["completed", "cancelled", "failed", "rejected"].includes(callState);
  const batchOver = batch !== null && (batch.state === "finished" || batch.state === "stopped");
  const unsettled = action !== null && !batchOver && (action.state === "executing" || batch?.state === "running" || answered && action.state === "approved");
  useEffect(() => {
    if (!unsettled || !visible || paused) return;
    const timer = setInterval(() => setReload(value => value + 1), POLL_MS);
    return () => clearInterval(timer);
  }, [unsettled, visible, paused]);

  const expired = action !== null && ["prepared", "approved"].includes(action.state) && Date.parse(action.expiresAt) <= Date.now();
  const state: AgentAction["state"] | null = expired ? "expired" : action?.state ?? null;
  const abandoned = action !== null && state === "prepared" && !open && !resuming && !answered && busy === null && ["rejected", "cancelled", "failed", "completed"].includes(callState);
  useEffect(() => {
    if (!abandoned || !action) return;
    let live = true;
    decideAction(action.id, "reject", action.digest).then(next => { if (live) setAction(next); }).catch(() => {});
    return () => { live = false; };
  }, [abandoned, action]);

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(kind); setError(null);
    try { await work(); }
    catch (reason) {
      setError(agentErrorText(reason));
      if (reason instanceof AgentApiError && reason.status === 409) setReload(value => value + 1);
    } finally { inflight.current = false; setBusy(null); }
  };
  const decide = (decision: "approve" | "reject") => {
    if (!action) return;
    void run(decision, async () => {
      // NodeHub first: without this recorded decision the agent cannot act.
      const next = await decideAction(action.id, decision, action.digest, decision === "approve" ? typed : undefined);
      setAction(next);
      await onAnswer(decision === "approve" ? "approve" : "deny");
      setAnswered(true);
    });
  };
  const resume = () => void run("continue", async () => { await onAnswer("approve"); setAnswered(true); });
  const stop = (settle: boolean) => void run("stop", async () => {
    const next = await stopAction(actionId);
    setAction(next);
    if (settle) { await onAnswer("deny"); setAnswered(true); }
  });

  if (!action) return <div className="agent-approval agent-lease" role="group" aria-label="Ending leases">{error ? <div className="agent-approval-row"><p role="alert">{error}</p><Button size="sm" variant="outline" onClick={() => setReload(value => value + 1)}>Try again</Button></div> : <p className="agent-muted"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Loading approval…</p>}</div>;

  const waiting = open && (state === "prepared" || state === "approved") && !answered;
  const resumable = open && state === "executing" && !answered && !batchOver;
  const rule = batch ? `Rule: ${batch.rule ?? "inactive"}, in the last ${batch.windowDays} days` : null;
  const matches = batch !== null && typed === batch.phrase;
  const errorLine = error && <p className="agent-error-text" role="alert">{error}</p>;

  if (waiting) {
    const n = batch?.count ?? 0;
    return <div className="agent-approval agent-lease" role="group" aria-label="Approve ending leases" data-waiting>
      <p className="agent-approval-title">{batch ? `End ${plural(n, "lease")}?` : "End leases?"}</p>
      {rule && <p className="agent-lease-rule">{rule}</p>}
      {batch && batch.count < batch.eligible && <p className="agent-muted">{batch.count.toLocaleString()} of {batch.eligible.toLocaleString()} inactive</p>}
      {batch && (batch.caution || batch.checkedInRecently > 0) && <p className="agent-lease-warning"><TriangleAlert size={14} aria-hidden="true" /><span>{batch.caution}{batch.checkedInRecently > 0 && ` ${plural(batch.checkedInRecently, "license")} on this list checked in during the last ${batch.windowDays} days.`}</span></p>}
      <p className="agent-lease-warning"><TriangleAlert size={14} aria-hidden="true" /><span>This can’t be undone. Access for each holder may end.</span></p>
      {batch ? <>
        <LeaseList actionId={action.id} total={batch.count} />
        <div className="agent-field">
          <label htmlFor={inputId}>Type <code>{batch.phrase}</code> to confirm</label>
          <input id={inputId} type="text" value={typed} onChange={event => setTyped(event.target.value)} autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} inputMode="text" disabled={busy !== null || resuming} aria-invalid={typed.length > 0 && !matches && typed.length >= batch.phrase.length ? true : undefined} />
        </div>
      </> : <p className="agent-muted">The list couldn’t be loaded. Ask the agent to prepare it again.</p>}
      {errorLine}
      <div className="agent-approval-actions">
        <Button size="sm" variant="destructive" onClick={() => decide("approve")} disabled={!matches || busy !== null || resuming} aria-busy={busy === "approve"}>{busy === "approve" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <OctagonX size={14} aria-hidden="true" />}End {plural(n, "lease")}</Button>
        <Button size="sm" variant="outline" onClick={() => decide("reject")} disabled={busy !== null || resuming || state === "approved"}>{busy === "reject" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <X size={14} aria-hidden="true" />}Don’t end them</Button>
      </div>
    </div>;
  }

  if (batch && (resumable || unsettled)) {
    return <div className="agent-approval agent-lease" role="group" aria-label="Ending leases" data-running>
      <p className="agent-approval-title">{paused || resumable ? "Paused: ending " : <><LoaderCircle size={14} className="animate-spin" aria-hidden="true" />Ending </>}{plural(batch.count, "lease")}</p>
      {rule && <p className="agent-lease-rule">{rule}</p>}
      <Progress batch={batch} />
      <p className="agent-muted" role="status">{paused ? "Nothing more is ended until you ask the agent to continue." : tally(batch).ended + tally(batch).unconfirmed === 0 ? "Ending the first lease and confirming it before touching the rest…" : resumable ? "This list was approved and is partly done." : "Each lease is checked again and confirmed before the next one."}</p>
      {errorLine}
      <div className="agent-approval-actions">
        {resumable && <Button size="sm" onClick={resume} disabled={busy !== null || resuming} aria-busy={busy === "continue"}>{busy === "continue" && <LoaderCircle size={14} className="animate-spin" aria-hidden="true" />}Continue</Button>}
        <Button size="sm" variant={resumable ? "outline" : "destructive"} onClick={() => stop(resumable)} disabled={busy !== null} aria-busy={busy === "stop"}>{busy === "stop" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <OctagonX size={14} aria-hidden="true" />}{resumable ? "Stop for good" : "Stop"}</Button>
      </div>
    </div>;
  }

  if (batch && (batchOver || batch.state === "stopped" || tally(batch).ended + tally(batch).alone + tally(batch).unconfirmed > 0)) {
    const t = tally(batch);
    const reasons = batch.reasons.filter(item => item.count > 0);
    return <div className="agent-approval agent-lease" role="group" aria-label="Ended leases">
      <p className="agent-approval-title">{batch.state === "stopped" ? "Stopped" : "Finished"}: {plural(t.ended, "lease")} ended</p>
      {rule && <p className="agent-lease-rule">{rule}</p>}
      <Counts ended={t.ended} alone={t.alone} unconfirmed={t.unconfirmed} left={t.left} />
      {batch.state === "stopped" && <p className="agent-muted" role="status">{STOPPED[batch.reason ?? ""] ?? "Stopped."}</p>}
      {t.unconfirmed > 0 && <p className="agent-lease-warning"><TriangleAlert size={14} aria-hidden="true" /><span>{plural(t.unconfirmed, "lease")} couldn’t be confirmed as ended. They won’t be retried. Check the Licenses page.</span></p>}
      {reasons.length > 0 && <ul className="agent-lease-reasons" aria-label="Why some were left alone">{reasons.map(item => <li key={item.reason}><span>{reasonText(item)}</span><b>{item.count.toLocaleString()}</b></li>)}</ul>}
      {errorLine}
    </div>;
  }

  const waitingNote = state === "prepared" || state === "approved" ? (answered ? "Starting…" : "This request ended without a decision. No leases were ended.") : state === "executing" ? "Working…" : ENDED[state!] ?? "";
  return <div className="agent-approval agent-lease" role="group" aria-label="Ending leases">
    <p className="agent-approval-title">{batch ? `End ${plural(batch.count, "lease")}` : "End leases"}</p>
    {rule && <p className="agent-lease-rule">{rule}</p>}
    {errorLine}
    <p className="agent-muted" role="status">{waitingNote}</p>
  </div>;
}
