"use client";

import { useEffect, useState } from "react";
import { Check, LoaderCircle, X } from "lucide-react";
import { Button } from "../../src/components/ui/button";
import { AgentApiError, agentErrorText, decideAction, getAction, type AgentAction } from "./api";

const ENDED: Partial<Record<AgentAction["state"], string>> = {
  rejected: "Not approved. Nothing was sent.",
  verified: "Done. NodeHub confirmed it.",
  unconfirmed: "Delivery couldn’t be confirmed. It won’t be sent again.",
  failed: "Not sent.",
  expired: "Expired. Nothing was sent.",
};

/**
 * The owner's approval. Everything shown is read from NodeHub by id, never from
 * what the model wrote, and the decision is recorded with the owner's own
 * session before the agent is told to continue.
 */
export function ApprovalCard({ actionId, callState, open, resuming, onAnswer }: {
  actionId: string;
  /** The call's state: the stored action is read again when it changes. */
  callState: string;
  open: boolean;
  resuming: boolean;
  onAnswer: (decision: "approve" | "deny") => Promise<void>;
}) {
  const [action, setAction] = useState<AgentAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [answered, setAnswered] = useState(false);
  const [reload, setReload] = useState(0);
  const [, tick] = useState(0);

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

  // Follow it to the end instead of leaving “Sending…” on screen.
  const unsettled = action !== null && (action.state === "executing" || answered && action.state === "approved");
  useEffect(() => {
    if (!unsettled) return;
    let tries = 0;
    const timer = setInterval(() => { tries += 1; if (tries > 40) clearInterval(timer); else setReload(value => value + 1); }, 3000);
    return () => clearInterval(timer);
  }, [unsettled]);

  const expired = action !== null && ["prepared", "approved"].includes(action.state) && Date.parse(action.expiresAt) <= Date.now();
  const state: AgentAction["state"] | null = expired ? "expired" : action?.state ?? null;
  // The turn moved on without a decision (a new message, Stop): close the stored
  // action too, so it can no longer be approved and stops counting as waiting.
  const abandoned = action !== null && state === "prepared" && !open && !resuming && !answered && busy === null && ["rejected", "cancelled", "failed", "completed"].includes(callState);
  useEffect(() => {
    if (!abandoned || !action) return;
    let live = true;
    decideAction(action.id, "reject", action.digest).then(next => { if (live) setAction(next); }).catch(() => {});
    return () => { live = false; };
  }, [abandoned, action]);
  const decide = async (decision: "approve" | "reject") => {
    if (!action || busy) return;
    setBusy(decision); setError(null);
    try {
      // NodeHub first: without this recorded decision the agent cannot act.
      const next = await decideAction(action.id, decision, action.digest);
      setAction(next);
      await onAnswer(decision === "approve" ? "approve" : "deny");
      setAnswered(true);
    } catch (reason) {
      setError(agentErrorText(reason));
      if (reason instanceof AgentApiError && reason.status === 409) setReload(value => value + 1);
    } finally { setBusy(null); }
  };

  if (!action) return <div className="agent-approval" role="group" aria-label="Approval">{error ? <div className="agent-approval-row"><p role="alert">{error}</p><Button size="sm" variant="outline" onClick={() => setReload(value => value + 1)}>Try again</Button></div> : <p className="agent-muted"><LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> Loading approval…</p>}</div>;

  const rejecting = action.kind === "queue_reply" && action.decision === "reject";
  const waiting = open && (state === "prepared" || state === "approved") && !answered;
  return <div className="agent-approval" role="group" aria-label={rejecting ? "Approve rejecting a draft" : "Approve this message"} data-waiting={waiting || undefined}>
    <p className="agent-approval-title">{rejecting ? "Reject this draft?" : waiting ? "Send this message?" : "Message"}</p>
    <dl>
      <div><dt>To</dt><dd>{action.recipient ?? "License user"}</dd></div>
      {action.replyingTo && <div><dt>They wrote</dt><dd className="agent-quote">{action.replyingTo.text}</dd></div>}
      {action.body && <div><dt>{rejecting ? "Draft" : waiting ? "You send" : "Text"}</dt><dd className="agent-outgoing">{action.body}</dd></div>}
    </dl>
    {error && <p className="agent-error-text" role="alert">{error}</p>}
    {waiting
      ? <div className="agent-approval-actions">
        <Button size="sm" onClick={() => void decide("approve")} disabled={busy !== null || resuming}>{busy === "approve" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Check size={14} aria-hidden="true" />}{rejecting ? "Reject draft" : "Approve and send"}</Button>
        <Button size="sm" variant="outline" onClick={() => void decide("reject")} disabled={busy !== null || resuming || state === "approved"}>{busy === "reject" ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <X size={14} aria-hidden="true" />}Don’t {rejecting ? "reject" : "send"}</Button>
      </div>
      : <p className="agent-muted" role="status">{state === "prepared" || state === "approved" ? (answered ? "Sending…" : "This request ended without a decision. Nothing was sent.") : state === "executing" ? "Sending…" : ENDED[state!] ?? ""}</p>}
  </div>;
}
