"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Check } from "lucide-react";
import { Button } from "../../src/components/ui/button";
import { getDashboardSummary, type DashboardSummary } from "../../src/lib/bff-client";
import { formatRewardsUsd } from "../../src/lib/reward-format";

const prompts = {
  fleet: "How many licenses are active?",
  rewards: "What did I earn in the last 7 days?",
  reply: "Draft a reply to a license holder",
} as const;
type Prompt = keyof typeof prompts;
type Decision = "approve" | "decline";

function answer(prompt: Prompt, data: DashboardSummary) {
  if (prompt === "fleet") {
    const counts = data.licenseSummary;
    return counts
      ? `${counts.activeLicensesCount.toLocaleString()} of your ${counts.totalLicensesCount.toLocaleString()} licenses are active. You have ${counts.leasedLicensesCount.toLocaleString()} leased licenses.`
      : "The demo has no license totals available.";
  }
  const week = data.rewardWindows?.last7DaysMicros;
  return week == null ? "The demo has no seven-day total available." : `Your rewards totaled ${formatRewardsUsd(week)} over the last 7 days.`;
}

export default function DemoChat({ visible }: { visible: boolean }) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [decision, setDecision] = useState<Decision | null>(null);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [failed, setFailed] = useState(false);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (visible) panel.current?.focus({ preventScroll: true });
  }, [visible, prompt, decision]);

  useEffect(() => {
    if (!prompt || prompt === "reply" || summary) return;
    const controller = new AbortController();
    void getDashboardSummary(undefined, controller.signal).then(({ data }) => {
      if (controller.signal.aborted) return;
      if (data?.source === "synthetic-fixture") setSummary(data);
      else setFailed(true);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [prompt, summary]);

  return <div className="agent-chat">
    <div className="agent-scroll" ref={panel} tabIndex={0} aria-label="Guided agent demo" aria-live="polite">
      {!prompt ? <div className="agent-empty">
        <h3 className="agent-empty-title">What would you like to try?</h3>
        <p className="agent-muted">Explore sample data or review a draft. This guided demo uses no live AI and sends no messages.</p>
        <ul className="agent-suggestions">{(Object.keys(prompts) as Prompt[]).map(key =>
          <li key={key}><button type="button" onClick={() => setPrompt(key)}>{prompts[key]}<ArrowUpRight size={16} aria-hidden="true" /></button></li>
        )}</ul>
      </div> : <>
        <p className="agent-user">{prompts[prompt]}</p>
        {prompt === "reply" ? <div className="agent-reply">
          <p className="agent-tool"><Check size={15} aria-hidden="true" />Reviewed a sample conversation</p>
          <p>Alex asked, “My node stopped reporting. What should I check?”</p>
          <section className="agent-approval" data-waiting={!decision || undefined}>
            <h3 className="agent-approval-title">Review reply to Alex</h3>
            <p>Hi Alex, please check that your node is online and the app is running. When did you last see a successful check-in?</p>
            {decision ? <p role="status">{decision === "approve" ? "Approval simulated." : "Draft declined."} No message was sent.</p> :
              <div className="agent-approval-actions">
                <Button onClick={() => setDecision("approve")}>Simulate approval</Button>
                <Button variant="outline" onClick={() => setDecision("decline")}>Decline</Button>
              </div>}
          </section>
        </div> : failed ? <p role="alert">Demo data is unavailable. Try again from the menu.</p>
          : summary ? <div className="agent-reply"><p className="agent-tool"><Check size={15} aria-hidden="true" />Read the demo dashboard</p><p>{answer(prompt, summary)}</p></div>
          : <p role="status">Reading the demo dashboard…</p>}
      </>}
    </div>
    {prompt && <div className="agent-composer"><Button variant="outline" onClick={() => { setPrompt(null); setDecision(null); setFailed(false); }}>Try another question</Button></div>}
  </div>;
}
