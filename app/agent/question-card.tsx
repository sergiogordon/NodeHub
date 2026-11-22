"use client";

import { useId, useRef, useState } from "react";
import { ArrowUp, Check } from "lucide-react";
import type { Interaction } from "eve/events";
import { Button } from "../../src/components/ui/button";

type Request = Interaction["request"];

/** A question the agent asked (ctx.ask): its options as buttons, and a typed answer when the request allows one. */
export function QuestionCard({ interaction, open, resuming, onAnswer }: {
  interaction: Pick<Interaction, "interactionId" | "request" | "status" | "outcome" | "answer">;
  open: boolean;
  resuming: boolean;
  onAnswer: (answer: { optionId?: string; text?: string }) => Promise<void>;
}) {
  const request: Request = interaction.request;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const inflight = useRef(false);
  const inputId = useId();
  const submit = async (answer: { optionId?: string; text?: string }) => {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(true); setFailed(false);
    try { await onAnswer(answer); setText(""); }
    catch { setFailed(true); }
    finally { inflight.current = false; setBusy(false); }
  };
  const options = request.options ?? [];
  const typed = text.trim();
  const answer = interaction.answer;
  const chosen = answer?.optionId ? options.find(option => option.id === answer.optionId)?.label ?? null : null;
  const settledText = interaction.status === "settled" || !open
    ? chosen ? `You chose: ${chosen}` : answer?.text ? `You answered: ${answer.text}` : interaction.outcome === "accepted" ? "Answered." : "Not answered."
    : null;
  return <div className="agent-approval agent-question" role="group" aria-label={request.title ?? "Question from the agent"} data-waiting={open || undefined}>
    {request.title && <p className="agent-approval-title">{request.title}</p>}
    <p>{request.prompt}</p>
    {open ? <>
      {options.length > 0 && <div className="agent-approval-actions">{options.map((option, index) => <Button key={option.id} size="sm" variant={option.style === "danger" ? "destructive" : option.style === "primary" || (index === 0 && !option.style) ? "default" : "outline"} disabled={busy || resuming} aria-describedby={option.description ? `${inputId}-${index}` : undefined} onClick={() => void submit({ optionId: option.id })}>{option.label}</Button>)}</div>}
      {options.some(option => option.description) && <dl className="agent-question-notes">{options.map((option, index) => option.description ? <div key={option.id} id={`${inputId}-${index}`}><dt>{option.label}</dt><dd>{option.description}</dd></div> : null)}</dl>}
      {request.allowFreeform && <form className="agent-question-form" onSubmit={event => { event.preventDefault(); if (typed) void submit({ text: typed }); }}>
        <label htmlFor={inputId} className={options.length ? "agent-question-label" : "sr-only"}>{options.length ? "Or type your own answer" : "Your answer"}</label>
        <div className="agent-question-row">
          <input id={inputId} type="text" value={text} onChange={event => setText(event.target.value)} maxLength={500} autoComplete="off" disabled={busy || resuming} />
          <Button size="icon" type="submit" aria-label="Send answer" disabled={!typed || busy || resuming}><ArrowUp size={16} aria-hidden="true" /></Button>
        </div>
      </form>}
      {failed && <p className="agent-error-text" role="alert">That answer couldn’t be sent. Try again.</p>}
    </> : <p className="agent-muted"><Check size={14} aria-hidden="true" />{settledText}</p>}
  </div>;
}
