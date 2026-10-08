import { Button } from "./ui/button";
import "./beta-rewards-test.css";

export type BetaRewardsRecord = {
  id: string; licenseId: string; label: string; utcDate: string;
  uptimeBasisPoints: number | null; ownerAmountMicros: string | null; pendingAmountMicros: string;
  attribution: string; settlement: "provisional";
  result: "not_run" | "unknown" | "low_uptime" | "above_threshold" | "mock_review"; reason: string | null;
};
export type BetaRewardsState = {
  mode: "synthetic"; providerSemanticsVerified: false; notice: string;
  reportingDates: string[]; uptimeThresholdBasisPoints: number; rewardThresholdMicros: string;
  records: BetaRewardsRecord[];
  cases: { caseId: string; recordId: string; state: "open" | "dismissed" | "mock_recovered"; decision: "investigate" | "dismiss" | null; reviewedAt: string | null }[];
  draft: { recipient: string; subject: string; body: string; state: "draft" | "reviewed_mock" | "stale"; preparedAt: string; reviewedAt: string | null } | null;
  runCount: number; latestRunAt: string | null; revisionSimulated: boolean;
};

const resultLabels = { not_run: "Not evaluated", unknown: "Unknown", low_uptime: "Low mock uptime", above_threshold: "Above mock threshold", mock_review: "Mock review needed" };

function amount(value: string | null) {
  if (value === null) return "Unknown";
  const digits = value.padStart(7, "0");
  return `${digits.slice(0, -6)}.${digits.slice(-6)} test units`;
}

export function BetaRewardsTest({ state, onAction, busy }: {
  state: BetaRewardsState; onAction: (command: Record<string, unknown>) => Promise<void>; busy: boolean;
}) {
  const action = (name: string, fields: Record<string, unknown> = {}) => { void onAction({ action: name, ...fields }).catch(() => {}); };
  const eligible = state.cases.some(item => item.state === "open" && item.decision === "investigate" && state.records.find(row => row.id === item.recordId)?.result === "mock_review");
  return <section className="beta-rewards-test" aria-labelledby="beta-rewards-title" aria-busy={busy}>
    <div className="beta-rewards-heading">
      <div><h2 id="beta-rewards-title">Reward review sandbox</h2><p className="panel-note">Fixed synthetic licenses and UTC records. Practice review, draft preparation and changing evidence.</p></div>
      <Button onClick={() => action("run_review")} disabled={busy || state.runCount >= 100}>{state.runCount ? "Run mock review again" : "Run mock review"}</Button>
    </div>
    <div className="state-callout" role="note"><strong>Provider semantics unverified</strong><p>These mock results cannot certify real owner shares, UTC boundaries, pending amounts or settled rewards. Real reward review remains paused. No payout, reward claim or support message is sent.</p></div>
    <p className="panel-note">Test rule: uptime strictly above {state.uptimeThresholdBasisPoints / 100}% and provisional owner reward below {amount(state.rewardThresholdMicros)}. Pending amounts are shown separately. {state.runCount ? `${state.runCount} mock review${state.runCount === 1 ? "" : "s"} completed.` : "No mock review completed."}</p>
    <div className="beta-rewards-records" aria-label="Synthetic daily reward evidence">
      {state.records.map(row => <article key={row.id} className="beta-rewards-record" aria-label={row.label}>
        <div><h3>{row.label}</h3><p className="panel-note">{row.licenseId} · {row.utcDate} UTC</p><strong>{resultLabels[row.result]}</strong>{row.reason && <p className="panel-note">{row.reason}</p>}</div>
        <dl><div><dt>Mock uptime</dt><dd>{row.uptimeBasisPoints === null ? "Unknown" : `${row.uptimeBasisPoints / 100}%`}</dd></div><div><dt>Mock owner reward</dt><dd>{amount(row.ownerAmountMicros)}</dd></div><div><dt>Pending mock allocation</dt><dd>{amount(row.pendingAmountMicros)}</dd></div><div><dt>Settlement</dt><dd>Provisional</dd></div></dl>
      </article>)}
    </div>
    <section aria-labelledby="beta-rewards-cases-title"><h3 id="beta-rewards-cases-title">Review mock cases</h3><p className="panel-note">Choose investigation or dismiss a finding before preparing a draft.</p>
      {!state.cases.length && <p className="panel-note">Run the mock review to create the high-uptime, low-reward test case.</p>}
      {state.cases.map(item => <div className="beta-rewards-case" key={item.caseId}>
        <div><strong>{state.records.find(row => row.id === item.recordId)?.label}</strong><p className="panel-note">{item.state === "mock_recovered" ? "Mock recovery observed. Reward remains provisional." : item.state === "dismissed" ? "Dismissed for this test." : item.decision === "investigate" ? "Reviewed for mock investigation." : "Awaiting your mock case review."}</p></div>
        {item.state === "open" && <div className="beta-rewards-actions"><Button variant="outline" onClick={() => action("review_case", { caseId: item.caseId, decision: "investigate" })} disabled={busy || item.decision === "investigate"}>Review for investigation</Button><Button variant="outline" onClick={() => action("review_case", { caseId: item.caseId, decision: "dismiss" })} disabled={busy}>Dismiss mock case</Button></div>}
      </div>)}
    </section>
    <section aria-labelledby="beta-rewards-draft-title"><div className="beta-rewards-heading"><div><h3 id="beta-rewards-draft-title">Synthetic support draft</h3><p className="panel-note">The recipient is fixed to example.invalid. Draft review records only a sandbox status.</p></div><Button variant="outline" onClick={() => action("prepare_draft")} disabled={busy || !eligible}>Prepare mock draft</Button></div>
      {state.draft ? <div className="beta-rewards-draft"><p><strong>To:</strong> {state.draft.recipient}</p><p><strong>Subject:</strong> {state.draft.subject}</p><pre>{state.draft.body}</pre><p className="panel-note" role="status">{state.draft.state === "stale" ? "Evidence changed. Prepare a fresh draft from eligible reviewed cases." : state.draft.state === "reviewed_mock" ? "Mock draft reviewed. Nothing was sent." : "Read the mock draft before recording your review."}</p><Button onClick={() => action("review_draft")} disabled={busy || state.draft.state !== "draft"}>Record mock draft review</Button></div> : <p className="panel-note">No synthetic draft prepared.</p>}
    </section>
    <section className="beta-rewards-heading" aria-labelledby="beta-rewards-revision-title"><div><h3 id="beta-rewards-revision-title">Test later reward changes</h3><p className="panel-note">Raise the low-reward fixture, then run review again. Existing drafts become stale; a mock recovery does not prove settlement.</p></div><Button variant="outline" onClick={() => action("simulate_revision")} disabled={busy || !state.runCount || state.revisionSimulated}>{state.revisionSimulated ? "Mock revision applied" : "Simulate provisional revision"}</Button></section>
  </section>;
}
