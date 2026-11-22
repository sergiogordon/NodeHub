"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { activeTurn, openInteractions } from "eve/events";
import { useEveAgent, type EveMessage } from "eve/react";
import { ArrowDown, ArrowUp, Check, LoaderCircle, RotateCw, Square, TriangleAlert } from "lucide-react";
import { Button } from "../../src/components/ui/button";
import type { DashboardPage } from "../../src/lib/dashboard-pages";
import { agentErrorText, isStaleConversation } from "./api";
import { ApprovalCard } from "./approval-card";
import { LeaseReportCard } from "./lease-report-card";
import { LeaseRevokeCard } from "./lease-revoke-card";
import { QuestionCard } from "./question-card";
import { AgentMarkdown } from "./markdown";
import { followUps, suggestionsFor, type Capabilities, type Suggestion } from "./suggestions";

export type ChatActivity = "idle" | "working" | "approval" | "question";
const MAX = 4000;
const LABELS: Record<string, [string, string]> = {
  get_overview: ["Reading your overview", "Read your overview"], search_licenses: ["Searching licenses", "Searched licenses"], get_license: ["Opening a license", "Opened a license"],
  get_license_history: ["Reading license history", "Read license history"], list_license_groups: ["Reading groups", "Read groups"], get_pending_rewards: ["Checking pending rewards", "Checked pending rewards"],
  list_reward_allocations: ["Reading allocations", "Read allocations"], get_task_report: ["Reading the task report", "Read the task report"], list_withdrawals: ["Reading withdrawals", "Read withdrawals"],
  get_earning_licenses: ["Counting earning licenses", "Counted earning licenses"], get_fleet_performance: ["Comparing licenses", "Compared licenses"], get_statistics: ["Reading fleet statistics", "Read fleet statistics"],
  get_bridge: ["Checking the bridge", "Checked the bridge"], get_account: ["Checking your account", "Checked your account"], list_messages: ["Reading messages", "Read messages"],
  read_conversation: ["Reading a conversation", "Read a conversation"], get_reward_review: ["Reading reward review", "Read reward review"], list_license_passes: ["Reading License Pass", "Read License Pass"],
  get_automation_status: ["Checking automations", "Checked automations"], list_reply_queue: ["Reading queued drafts", "Read queued drafts"], search_knowledge: ["Checking your policies", "Checked your policies"],
  prepare_reply: ["Preparing a reply", "Prepared a reply"], prepare_queue_reply: ["Preparing a decision", "Prepared a decision"], send_prepared_action: ["Waiting for you", "Asked for your approval"],
  survey_inactive_licenses: ["Counting quiet licenses", "Counted quiet licenses"], check_inactive_licenses: ["Checking licenses for activity", "Checked licenses for activity"], get_inactive_report: ["Reading the inactive report", "Read the inactive report"],
  prepare_lease_revoke: ["Preparing a list of leases", "Prepared a list of leases"], revoke_approved_leases: ["Waiting for you", "Asked for your approval"], ask_question: ["Asking you", "Asked you"],
};
const ACTIVE = ["streaming", "requested", "running", "blocked", "approval"];
type Part = EveMessage["parts"][number];
type ToolPart = Extract<Part, { type: "tool" }>;

function toolFailed(part: ToolPart) {
  return part.state === "failed" || (part.state === "completed" && typeof part.output === "object" && part.output !== null && (part.output as { ok?: unknown }).ok === false);
}

function ToolLine({ part }: { part: ToolPart }) {
  const [doing, done] = LABELS[part.name] ?? ["Working", "Worked"];
  const running = ACTIVE.includes(part.state);
  const failed = toolFailed(part);
  const ended = part.state === "cancelled" ? "Stopped" : part.state === "rejected" ? "Not done" : failed ? `${done} · couldn’t finish` : done;
  return <p className="agent-tool" data-failed={failed || undefined}>
    {running ? <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> : failed ? <TriangleAlert size={13} aria-hidden="true" /> : <Check size={13} aria-hidden="true" />}
    <span>{running ? `${doing}…` : ended}</span>
  </p>;
}

export function AgentChat({ sessionId, initialDraft = "", page, writes, leaseReview = false, leaseRevoke = false, visible, greeting, onSession, onActivity, onNewConversation, onTurnEnd }: {
  sessionId: string | null;
  initialDraft?: string;
  page: DashboardPage;
  writes: boolean;
  leaseReview?: boolean;
  leaseRevoke?: boolean;
  visible: boolean;
  greeting: string;
  onSession: (sessionId: string) => void;
  onActivity: (activity: ChatActivity) => void;
  onNewConversation: (draft: string) => void;
  onTurnEnd: () => void;
}) {
  const [draft, setDraft] = useState(initialDraft);
  const [sendError, setSendError] = useState<{ text: string; stale: boolean; retry: string | null } | null>(null);
  const [sending, setSending] = useState(false);
  const [atEnd, setAtEnd] = useState(true);
  const pageRef = useRef(page);
  pageRef.current = page;
  const atEndRef = useRef(true);
  atEndRef.current = atEnd;
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);

  const agent = useEveAgent({
    ...(sessionId ? { initialSession: { sessionId, streamIndex: 0 }, resume: true } : {}),
    prepareSend: turn => ({ ...turn, clientContext: { page: pageRef.current } }),
    onSessionChange: session => { if (session?.sessionId) onSession(session.sessionId); },
    onFinish: onTurnEnd,
  });
  const resuming = agent.status === "resuming";
  const turn = activeTurn(agent.view);
  const open = useMemo(() => openInteractions(agent.view).filter(item => item.request.kind !== "sign-in"), [agent.view]);
  const openIds = useMemo(() => new Set(open.map(item => item.interactionId)), [open]);
  const approvalOpen = open.length > 0;
  const questionOnly = approvalOpen && open.every(item => item.request.kind === "question");
  const working = sending || turn !== undefined && !approvalOpen;
  useEffect(() => { onActivity(questionOnly ? "question" : approvalOpen ? "approval" : working ? "working" : "idle"); }, [approvalOpen, questionOnly, working, onActivity]);

  const send = useCallback(async (text: string) => {
    const message = text.trim();
    if (!message || message.length > MAX || resuming || sending) return;
    setSendError(null); setSending(true); setAtEnd(true);
    setDraft("");
    try { await agent.send(message); }
    catch (error) {
      setSendError({ text: agentErrorText(error), stale: isStaleConversation(error), retry: message });
      setDraft(current => current || message);
    } finally { setSending(false); }
  }, [agent, resuming, sending]);

  const submit = (event: FormEvent) => { event.preventDefault(); void send(draft); };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void send(draft);
  };
  const answer = async (interactionId: string, choice: string | { optionId?: string; text?: string }) => { await agent.respond([{ interactionId, ...(typeof choice === "string" ? { optionId: choice } : choice) }]); };

  // Grow with the text, up to a third of the panel.
  useLayoutEffect(() => {
    const element = input.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
    element.style.overflowY = element.scrollHeight > 160 ? "auto" : "hidden";
  }, [draft]);
  useEffect(() => { if (visible) input.current?.focus({ preventScroll: true }); }, [visible]);

  const messages = agent.messages;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element && atEnd && visible) element.scrollTop = element.scrollHeight;
  }, [messages, approvalOpen, atEnd, visible, sendError]);
  // A card or a table can grow after its message arrived; stay at the end if the reader was there.
  useEffect(() => {
    const element = scroller.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => { if (atEndRef.current) element.scrollTop = element.scrollHeight; });
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, [messages, approvalOpen]);
  const onScroll = () => {
    const element = scroller.current;
    if (element) setAtEnd(element.scrollHeight - element.scrollTop - element.clientHeight < 48);
  };

  const error = sendError ?? (agent.error ? { text: agentErrorText(agent.error), stale: isStaleConversation(agent.error), retry: null } : null);
  const lastAssistant = [...messages].reverse().find(message => message.role === "assistant");
  const usedTools = useMemo(() => (lastAssistant?.parts ?? []).flatMap(part => part.type === "tool" ? [part.name] : []), [lastAssistant]);
  const capabilities: Capabilities = { writes, leaseReview, leaseRevoke };
  const starters = suggestionsFor(page, capabilities);
  const next = !working && !approvalOpen && !error && messages.length > 0 ? followUps(usedTools, capabilities) : [];
  const revokeRunning = !approvalOpen && turn !== undefined && (lastAssistant?.parts ?? []).some(part => part.type === "tool" && part.name === "revoke_approved_leases" && ACTIVE.includes(part.state));
  const status = resuming ? "Loading the conversation" : questionOnly ? "The agent has a question for you" : approvalOpen ? "The agent needs your approval" : revokeRunning ? "The agent is ending leases" : working ? "The agent is working" : "";

  const choose = (item: Suggestion) => void send(item.prompt);
  const empty = messages.length === 0 && !resuming;

  return <div className="agent-chat">
    <div ref={scroller} className="agent-scroll" onScroll={onScroll} role="log" aria-label="Conversation" aria-busy={working || resuming} tabIndex={0}>
      {resuming && messages.length === 0 && <p className="agent-muted agent-center"><LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> Loading the conversation…</p>}
      {empty && !error && <div className="agent-empty">
        <p className="agent-empty-title">{greeting}</p>
        <p className="agent-muted">Ask about licenses, rewards and messages{writes ? ", or have me prepare a reply for you to approve" : ""}.</p>
        <ul className="agent-suggestions" aria-label="Suggestions">{starters.map(item => <li key={item.label}><button type="button" onClick={() => choose(item)} disabled={sending}><span>{item.label}</span>{item.kind === "do" && <span className="agent-kind">{item.note ?? "Asks before sending"}</span>}</button></li>)}</ul>
      </div>}
      {messages.map(message => {
        if (message.role === "user") {
          const text = message.parts.flatMap(part => part.type === "text" ? [part.text] : []).join("\n");
          if (!text) return null;
          const failed = message.metadata?.status === "failed";
          return <div key={message.id} className="agent-user" data-failed={failed || undefined}><span className="sr-only">You said: </span>{text}</div>;
        }
        return <div key={message.id} className="agent-reply"><span className="sr-only">Agent: </span>{message.parts.map((part, index) => {
          if (part.type === "text") return part.text ? <AgentMarkdown key={part.id ?? index} text={part.text} /> : null;
          if (part.type === "interaction") {
            if (part.request.kind === "sign-in") return <div key={part.interactionId} className="agent-approval"><p>{part.request.prompt}</p></div>;
            return <QuestionCard key={part.interactionId} interaction={part} open={openIds.has(part.interactionId)} resuming={resuming} onAnswer={choice => answer(part.interactionId, choice)} />;
          }
          if (part.type !== "tool") return null;
          const args = part.input && typeof part.input === "object" ? part.input as { reviewId?: unknown; actionId?: unknown } : {};
          if (part.name === "check_inactive_licenses" && typeof args.reviewId === "string") return <LeaseReportCard key={part.callId} reviewId={args.reviewId} active={ACTIVE.includes(part.state)} visible={visible} />;
          if (part.name === "revoke_approved_leases" && typeof args.actionId === "string" && part.interaction) {
            const interactionId = part.interaction.interactionId;
            return <LeaseRevokeCard key={part.callId} actionId={args.actionId} callState={part.state} open={openIds.has(interactionId)} resuming={resuming} visible={visible} onAnswer={decision => answer(interactionId, decision)} />;
          }
          if (part.interaction && part.name !== "send_prepared_action") return <QuestionCard key={part.callId} interaction={part.interaction} open={openIds.has(part.interaction.interactionId)} resuming={resuming} onAnswer={choice => answer(part.interaction!.interactionId, choice)} />;
          const actionId = part.name === "send_prepared_action" && part.input && typeof part.input === "object" ? (part.input as { actionId?: unknown }).actionId : undefined;
          if (typeof actionId === "string" && part.interaction) {
            const interactionId = part.interaction.interactionId;
            return <ApprovalCard key={part.callId} actionId={actionId} callState={part.state} open={openIds.has(interactionId)} resuming={resuming} onAnswer={decision => answer(interactionId, decision)} />;
          }
          return <ToolLine key={part.callId} part={part} />;
        })}</div>;
      })}
      {working && !resuming && <p className="agent-thinking" aria-hidden="true"><i /><i /><i /></p>}
      {error && <div className="agent-error" role="alert"><p>{error.text}</p><div className="agent-approval-actions">
        {error.stale ? <Button size="sm" onClick={() => onNewConversation(draft)}>Start a new conversation</Button>
          : error.retry ? <Button size="sm" variant="outline" onClick={() => void send(error.retry!)} disabled={sending}><RotateCw size={14} aria-hidden="true" />Try again</Button>
          : <Button size="sm" variant="outline" onClick={() => void agent.resume().catch(() => {})}><RotateCw size={14} aria-hidden="true" />Reconnect</Button>}
      </div></div>}
      {next.length > 0 && <ul className="agent-followups" aria-label="Suggested next steps">{next.map(item => <li key={item.label}><button type="button" onClick={() => choose(item)}>{item.label}</button></li>)}</ul>}
    </div>
    {!atEnd && messages.length > 0 && <button type="button" className="agent-jump" onClick={() => setAtEnd(true)} aria-label="Jump to the latest message"><ArrowDown size={16} aria-hidden="true" /></button>}
    <p className="sr-only" role="status">{status}</p>
    <form className="agent-composer" onSubmit={submit}>
      {approvalOpen && <p className="agent-composer-note">{questionOnly ? "Sending a message now answers or cancels the question above." : "Sending a message now cancels the approval above."}</p>}
      {revokeRunning && <p className="agent-composer-note">Sending a message now pauses ending leases. Ask to continue afterwards.</p>}
      <div className="agent-composer-box">
        <textarea ref={input} value={draft} onChange={event => setDraft(event.target.value)} onKeyDown={onKeyDown} rows={1} maxLength={MAX} disabled={resuming} placeholder={resuming ? "Loading…" : "Ask about your account"} aria-label="Message the agent" enterKeyHint="send" autoComplete="off" />
        {turn !== undefined && !draft.trim()
          ? <Button size="icon" variant="secondary" aria-label="Stop" onClick={() => void agent.cancel().catch(() => {})}><Square size={14} aria-hidden="true" /></Button>
          : <Button size="icon" type="submit" aria-label="Send" disabled={!draft.trim() || resuming || sending}>{sending ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <ArrowUp size={16} aria-hidden="true" />}</Button>}
      </div>
      {draft.length > MAX - 300 && <p className="agent-composer-note">{MAX - draft.length} characters left</p>}
    </form>
  </div>;
}
