import type { AccountSession } from "../lib/session";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

const statusLabels: Record<string, string> = {
  active: "Active", trialing: "Trial active", canceled: "Canceled",
  past_due: "Payment overdue", unpaid: "Unpaid", paused: "Paused",
  incomplete: "Payment setup incomplete", incomplete_expired: "Payment setup expired",
  not_configured: "Billing not configured",
};

const DEMO_FACTS: Array<[string, string]> = [
  ["Plan", "Demo plan (sample)"],
  ["Subscription", "No subscription in demo"],
  ["AI runs this month", "12 of 100 · 88 remaining (sample)"],
  ["Message-assist checks", "34 of 500 (sample)"],
  ["Usage period · UTC", "Current month (sample)"],
];

/** Session-derived account facts remain available even if provider reads fail. */
export function AccountPlanSummary({ session }: { session: AccountSession }) {
  const entitlements = session.entitlements;
  const used = entitlements?.usage.monthlyMessageAssist;
  const limit = entitlements?.limits.monthlyMessageAssist;
  const hasUsage = typeof used === "number" && Number.isSafeInteger(used) && used >= 0;
  const hasLimit = typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0;
  const remaining = hasUsage && hasLimit ? Math.max(0, limit - used) : null;
  const requiresActiveSubscription = entitlements?.requiresActiveSubscription ?? !["free", "pilot"].includes(session.planId ?? "");
  const aiRunLimit = entitlements?.limits.monthlyAiRuns;
  const aiUsage = session.aiRunUsage ?? null;
  const hasAiUsage = aiUsage !== null && Number.isSafeInteger(aiUsage.used) && Number.isSafeInteger(aiUsage.limit)
    && Number.isSafeInteger(aiUsage.remaining) && aiUsage.used >= 0 && aiUsage.limit >= 0 && aiUsage.remaining >= 0;
  const aiReset = hasAiUsage ? new Date(aiUsage.resetsAt).toLocaleString("en-US", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short" }) : null;
  const blocked = requiresActiveSubscription && !["active", "trialing"].includes(session.subscriptionStatus ?? "");
  return <Card>
    <CardHeader><CardTitle>Account & plan</CardTitle><p className="panel-note mt-1">Membership, AI run allowance, and message-assist usage.</p></CardHeader>
    <CardContent>
      {session.demo ? <>
        <dl className="account-facts">
          {DEMO_FACTS.map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}
        </dl>
        <p className="panel-note mt-3">These are demo values, not a real plan or usage. Signing in with your wallet in live mode shows your actual plan and allowance.</p>
      </> : <>
        <dl className="account-facts">
          <div><dt>Plan</dt><dd>{entitlements?.planLabel ?? "Plan unavailable"}</dd></div>
          {entitlements?.recommendedFor && <div><dt>Recommended for</dt><dd>{entitlements.recommendedFor}</dd></div>}
          <div><dt>Subscription</dt><dd>{statusLabels[session.subscriptionStatus ?? ""] ?? "Status unavailable"}</dd></div>
          <div><dt>AI runs this month</dt><dd>{hasAiUsage ? `${aiUsage.used.toLocaleString()} of ${aiUsage.limit.toLocaleString()} · ${aiUsage.remaining.toLocaleString()} remaining` : typeof aiRunLimit === "number" ? `${aiRunLimit.toLocaleString()} included · usage unavailable` : "No AI run allowance on this plan"}</dd></div>
          {hasAiUsage && <div><dt>AI usage period · UTC</dt><dd>{aiUsage.period}</dd></div>}
          {aiReset && <div><dt>AI allowance resets</dt><dd>{aiReset} UTC</dd></div>}
          <div><dt>Message-assist checks</dt><dd>{hasUsage ? used.toLocaleString() : "Unavailable"}{hasUsage && (limit === null ? " · no monthly cap" : hasLimit ? ` of ${limit.toLocaleString()}` : " · limit unavailable")}</dd></div>
          <div><dt>Usage period · UTC</dt><dd>{entitlements?.usage.period ?? "Unavailable"}</dd></div>
        </dl>
        {hasAiUsage && <p className="panel-note mt-3">AI usage counts every dispatched attempt, including failed ones. It resets at the start of the UTC month.</p>}
        <p className="panel-note mt-3">Each processed license counts once toward message-assist, including checks that need no reply.</p>
        {hasAiUsage && aiUsage.remaining === 0 && <p className="panel-note mt-3" role="status">Monthly AI run allowance reached. Existing drafts remain available to review; new provider runs wait until the UTC reset.</p>}
        {remaining !== null && <p className="panel-note mt-3" role="status">{remaining === 0 ? "Monthly draft allowance reached. Existing drafts remain available to review; new drafts wait until your allowance resets." : `${remaining.toLocaleString()} ${remaining === 1 ? "check" : "checks"} remaining this calendar month.`}</p>}
        {blocked && <p className="state-callout mt-3 p-4 text-sm" role="status">Subscription access is unavailable. Repeated sign-ins will not resolve a billing issue. Contact the NodeHub administrator to review this account.</p>}
        <details className="mt-4"><summary className="cursor-pointer text-sm">Account identifiers</summary><dl className="account-facts mt-3">
          <div><dt>Owner wallet</dt><dd className="break-all font-mono">{session.walletAddress ?? "Unavailable"}</dd></div>
          <div><dt>Account</dt><dd className="break-all font-mono">{session.accountId ?? "Unavailable"}</dd></div>
          <div><dt>Organization</dt><dd className="break-all font-mono">{session.organizationId ?? "Unavailable"}</dd></div>
        </dl></details>
      </>}
    </CardContent>
  </Card>;
}
