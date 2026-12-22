"use client";

import "./agent.css";
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { usePathname } from "next/navigation";
import { History, Maximize2, MessageSquareText, Minimize2, Minus, Plus, Settings2, Trash2, X } from "lucide-react";
import { Button } from "../../src/components/ui/button";
import { subscribeSessionScope } from "../../src/lib/session-read-cache";
import type { DashboardPage } from "../../src/lib/dashboard-pages";
import { collapseWindow } from "../../src/lib/window-motion";
import { pageForSection } from "../(workspace)/workspace-sections";
import { createStatusReader } from "./status-reader";
import type { ChatActivity } from "./agent-chat";
import { agentErrorText, endConversation, getAgentStatus, getConversations, setAgentModel, type AgentConversation, type AgentStatus } from "./api";

const DemoChat = lazy(() => import("./demo-chat"));
const AgentChat = lazy(() => import("./agent-chat").then(module => ({ default: module.AgentChat })));
const loadingChat = <p className="agent-muted agent-center" role="status">Loading the conversation…</p>;

type Mode = "closed" | "open" | "expanded";
type View = "chat" | "history" | "settings";
type Available = Extract<AgentStatus, { available: true }>;
type Saved = { sessionId: string | null; mode: Mode };

// Convenience only, and keyed by owner: another account on this browser never sees it.
const storageKey = (ownerKey: string) => `nodehub-agent:${ownerKey}`;
function readSaved(ownerKey: string): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(storageKey(ownerKey)) ?? "null") as Partial<Saved> | null;
    return { sessionId: typeof value?.sessionId === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(value.sessionId) ? value.sessionId : null, mode: value?.mode === "open" || value?.mode === "expanded" ? value.mode : "closed" };
  } catch { return { sessionId: null, mode: "closed" }; }
}
function writeSaved(ownerKey: string, value: Saved) {
  try { localStorage.setItem(storageKey(ownerKey), JSON.stringify(value)); } catch { /* private mode */ }
}

/** Decides whether this visitor has an agent, and remounts everything when the owner changes. */
export function AgentDock() {
  const [demo, setDemo] = useState(false);
  const [status, setStatus] = useState<Available | null>(null);
  const [reader] = useState(() => createStatusReader(getAgentStatus, next => setStatus(next?.available ? next : null)));
  useEffect(() => {
    const unsubscribe = subscribeSessionScope(scope => {
      const synthetic = scope?.startsWith("demo:") === true;
      setDemo(synthetic);
      reader.changeScope(synthetic ? null : scope);
    });
    const onVisible = () => { if (document.visibilityState === "visible") reader.onVisible(); };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      unsubscribe();
      reader.reset();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [reader]);
  if (demo) return <OwnerDock key="demo" status={null} onStatus={reader.refresh} />;
  return status ? <OwnerDock key={status.ownerKey} status={status} onStatus={reader.refresh} /> : null;
}

function OwnerDock({ status, onStatus }: { status: Available | null; onStatus: () => Promise<void> }) {
  const ownerKey = status?.ownerKey;
  const [saved] = useState<Saved>(() => ownerKey ? readSaved(ownerKey) : { sessionId: null, mode: "closed" });
  const [mode, setMode] = useState<Mode>("closed");
  const [everOpened, setEverOpened] = useState(false);
  const [view, setView] = useState<View>("chat");
  // A remembered conversation is only reopened once NodeHub confirms it is still this owner's.
  const [chat, setChat] = useState<{ id: number; sessionId: string | null; ready: boolean; draft?: string }>({ id: 0, sessionId: saved.sessionId, ready: saved.sessionId === null });
  const [activity, setActivity] = useState<ChatActivity>("idle");
  const [unseen, setUnseen] = useState(false);
  const sessionId = useRef<string | null>(saved.sessionId);
  const launcher = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const lastOpen = useRef<Exclude<Mode, "closed">>(saved.mode === "expanded" ? "expanded" : "open");
  const pathname = usePathname();
  const page: DashboardPage = pageForSection(pathname.split("/")[1] ?? "");
  const isOpen = mode !== "closed";

  const open = useCallback((next: Exclude<Mode, "closed"> = lastOpen.current) => { collapsing.current?.(); collapsing.current = null; lastOpen.current = next; setEverOpened(true); setUnseen(false); setMode(next); }, []);
  const returnFocus = useRef(false);
  // Shrinks into the corner the launcher sits in, then hides. Opening again mid-way takes it back.
  const collapsing = useRef<(() => void) | null>(null);
  const minimize = useCallback(() => {
    if (collapsing.current) return;
    let closed = false;
    const reopen = collapseWindow(panel.current, () => { closed = true; collapsing.current = null; returnFocus.current = true; setMode("closed"); }, "scale(.28)");
    if (!closed) collapsing.current = reopen;
  }, []);
  useEffect(() => () => collapsing.current?.(), []);
  // After the launcher is visible again, not before.
  useEffect(() => {
    if (mode !== "closed" || !returnFocus.current) return;
    returnFocus.current = false;
    launcher.current?.focus({ preventScroll: true });
  }, [mode]);
  useEffect(() => { if (ownerKey) writeSaved(ownerKey, { sessionId: sessionId.current, mode }); }, [mode, ownerKey]);
  useEffect(() => {
    if (!everOpened || chat.ready) return;
    const controller = new AbortController();
    getConversations(controller.signal)
      .then(list => list.some(item => item.sessionId === chat.sessionId))
      // A failed lookup is not a missing conversation; the stream itself says if it is gone.
      .catch(() => true)
      .then(known => {
        if (controller.signal.aborted) return;
        if (!known) sessionId.current = null;
        setChat(current => current.ready ? current : { ...current, sessionId: known ? current.sessionId : null, ready: true });
      });
    return () => controller.abort();
  }, [everOpened, chat]);
  useEffect(() => { document.documentElement.toggleAttribute("data-agent-dock", true); return () => document.documentElement.removeAttribute("data-agent-dock"); }, []);
  useEffect(() => { if ((activity === "approval" || activity === "question") && !isOpen) setUnseen(true); }, [activity, isOpen]);

  // Ctrl/Cmd+J toggles the panel from anywhere in the workspace.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== "j" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (isOpen) minimize(); else open();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, minimize, open]);

  // On a phone the panel is the whole screen, so the page behind must not scroll.
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 639px)");
    const update = () => setSheet(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!isOpen || !sheet) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [isOpen, sheet]);

  const onSession = useCallback((id: string) => {
    if (sessionId.current === id) return;
    sessionId.current = id;
    if (ownerKey) writeSaved(ownerKey, { sessionId: id, mode: lastOpen.current });
  }, [ownerKey]);
  const openConversation = useCallback((id: string | null, draft = "") => {
    sessionId.current = id;
    setActivity("idle");
    setChat(current => ({ id: current.id + 1, sessionId: id, ready: true, draft }));
    setView("chat");
    if (ownerKey) writeSaved(ownerKey, { sessionId: id, mode: lastOpen.current });
  }, [ownerKey]);
  const onTurnEnd = useCallback(() => { void onStatus(); setUnseen(current => current || !panel.current || panel.current.hidden); }, [onStatus]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      if (view !== "chat") setView("chat"); else minimize();
      return;
    }
    if (event.key !== "Tab" || !sheet) return;
    const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), textarea:not([disabled]), input:not([disabled]), [tabindex='0']")).filter(element => element.offsetParent !== null);
    const first = controls[0], last = controls.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };

  // After a reload the conversation is not loaded yet, but an approval may already be waiting in it.
  const shown: ChatActivity | "unseen" = activity !== "idle" ? activity : !everOpened && (status?.waiting ?? 0) > 0 ? "approval" : unseen ? "unseen" : "idle";
  const label = shown === "approval" ? "Agent, needs your approval" : shown === "question" ? "Agent, has a question" : shown === "working" ? "Agent, working" : shown === "unseen" ? "Agent, new answer" : "Open the agent";
  return <div className="agent-dock">
    <button ref={launcher} type="button" className="agent-launcher" hidden={isOpen} aria-label={label} aria-expanded={isOpen} aria-keyshortcuts="Meta+J Control+J" title="Ask NodeHub (⌘J)" data-activity={shown} onClick={() => open()}>
      <MessageSquareText size={20} aria-hidden="true" /><span className="agent-launcher-text">{shown === "approval" ? "Needs approval" : shown === "question" ? "Has a question" : shown === "working" ? "Working…" : "Ask NodeHub"}</span><i className="agent-dot" aria-hidden="true" />
    </button>
    {everOpened && <section ref={panel} className="agent-panel" data-mode={mode} hidden={!isOpen} role="dialog" aria-modal={sheet || undefined} aria-label="NodeHub agent" onKeyDown={onKeyDown}>
      <header className="agent-header">
        <h2>{!status ? "Ask NodeHub · Demo" : view === "history" ? "Conversations" : view === "settings" ? "Agent settings" : "Ask NodeHub"}</h2>
        {!status ? null : view === "chat" ? <>
          <Button size="icon" variant="ghost" aria-label="New conversation" title="New conversation" onClick={() => openConversation(null)}><Plus size={17} aria-hidden="true" /></Button>
          <Button size="icon" variant="ghost" aria-label="Conversations" title="Conversations" onClick={() => setView("history")}><History size={16} aria-hidden="true" /></Button>
          <Button size="icon" variant="ghost" aria-label="Agent settings" title="Settings" onClick={() => setView("settings")}><Settings2 size={16} aria-hidden="true" /></Button>
        </> : <Button size="icon" variant="ghost" aria-label="Back to the conversation" title="Back" onClick={() => setView("chat")}><X size={17} aria-hidden="true" /></Button>}
        <span className="agent-header-gap" aria-hidden="true" />
        <Button size="icon" variant="ghost" className="agent-resize" aria-label={mode === "expanded" ? "Restore size" : "Expand"} title={mode === "expanded" ? "Restore size" : "Expand"} aria-pressed={mode === "expanded"} onClick={() => open(mode === "expanded" ? "open" : "expanded")}>{mode === "expanded" ? <Minimize2 size={16} aria-hidden="true" /> : <Maximize2 size={16} aria-hidden="true" />}</Button>
        <Button size="icon" variant="ghost" aria-label="Minimize" title="Minimize (Esc)" onClick={minimize}><Minus size={18} aria-hidden="true" /></Button>
      </header>
      {/* Kept mounted while another view or the launcher is showing, so a reply keeps streaming. */}
      <div className="agent-view" hidden={view !== "chat"}>
        {!status ? <Suspense fallback={loadingChat}><DemoChat visible={isOpen} /></Suspense> : !chat.ready ? loadingChat : <Suspense fallback={loadingChat}>
          <AgentChat key={chat.id} sessionId={chat.sessionId} initialDraft={chat.draft} page={page} writes={status.writes} leaseReview={status.leaseReview === true} leaseRevoke={status.leaseRevoke === true} visible={isOpen && view === "chat"} greeting="What would you like to know?" onSession={onSession} onActivity={setActivity} onNewConversation={draft => openConversation(null, draft)} onTurnEnd={onTurnEnd} />
        </Suspense>}
      </div>
      {status && view === "history" && <HistoryView current={sessionId.current} onOpen={openConversation} onRemoved={id => { if (id === sessionId.current) openConversation(null); }} />}
      {status && view === "settings" && <SettingsView status={status} onStatus={onStatus} />}
    </section>}
  </div>;
}

function HistoryView({ current, onOpen, onRemoved }: { current: string | null; onOpen: (id: string) => void; onRemoved: (id: string) => void }) {
  const [items, setItems] = useState<AgentConversation[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    getConversations(controller.signal).then(setItems).catch(reason => { if (!controller.signal.aborted) setError(agentErrorText(reason)); });
    return () => controller.abort();
  }, []);
  const remove = async (id: string) => {
    setRemoving(id); setError(null);
    try { await endConversation(id); setItems(list => list?.filter(item => item.sessionId !== id) ?? null); onRemoved(id); }
    catch (reason) { setError(agentErrorText(reason)); }
    finally { setRemoving(null); setConfirming(null); }
  };
  return <div className="agent-scroll agent-list">
    {error && <p className="agent-error-text" role="alert">{error}</p>}
    {items === null && !error && <p className="agent-muted agent-center">Loading…</p>}
    {items?.length === 0 && <p className="agent-muted agent-center">No conversations yet.</p>}
    {items && items.length > 0 && <ul>{items.map(item => <li key={item.sessionId} data-current={item.sessionId === current || undefined}>
      <button type="button" className="agent-list-open" onClick={() => onOpen(item.sessionId)} aria-current={item.sessionId === current || undefined}><span>{item.title}</span><time dateTime={new Date(item.updatedAt).toISOString()}>{new Date(item.updatedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time></button>
      {confirming === item.sessionId
        ? <span className="agent-list-confirm"><Button size="sm" variant="destructive" disabled={removing !== null} onClick={() => void remove(item.sessionId)}>Delete</Button><Button size="sm" variant="outline" onClick={() => setConfirming(null)}>Keep</Button></span>
        : <Button size="icon" variant="ghost" aria-label={`Delete ${item.title}`} onClick={() => setConfirming(item.sessionId)}><Trash2 size={15} aria-hidden="true" /></Button>}
    </li>)}</ul>}
  </div>;
}

function SettingsView({ status, onStatus }: { status: Available; onStatus: () => Promise<void> }) {
  const [model, setModel] = useState(status.model);
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const choose = async (next: string) => {
    const previous = model;
    setModel(next); setSaving(true); setNote(null);
    try { await setAgentModel(next); await onStatus(); setNote("Saved. Your next message uses it."); }
    catch (reason) { setModel(previous); setNote(agentErrorText(reason)); }
    finally { setSaving(false); }
  };
  return <div className="agent-scroll agent-settings">
    <fieldset disabled={saving}><legend>Model</legend>{status.models.map(item => <label key={item.id} data-checked={item.id === model || undefined}><input type="radio" name="agent-model" value={item.id} checked={item.id === model} onChange={() => void choose(item.id)} /><span><strong>{item.label}</strong><small>{item.note}</small></span></label>)}</fieldset>
    <p className="agent-muted" role="status">{note}</p>
    <dl><div><dt>Messages today</dt><dd>{status.limits.turnsToday} of {status.limits.dailyTurns}</dd></div><div><dt>Spent this month</dt><dd>${status.limits.monthUsd.toFixed(2)} of ${status.limits.monthlyUsd.toFixed(2)}</dd></div><div><dt>Sending replies</dt><dd>{status.writes ? "On, with your approval each time" : "Off"}</dd></div>{status.leaseReview && <div><dt>Ending leases</dt><dd>{status.leaseRevoke ? "On, with your approval each time" : "Off"}</dd></div>}</dl>
    <p className="agent-muted">Conversations are private to this account. Messages are sent to the model provider with zero data retention.</p>
  </div>;
}
