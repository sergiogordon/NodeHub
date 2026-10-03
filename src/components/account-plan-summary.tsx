import type { AccountSession } from "../lib/session";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { TrialPlanPanel } from "./trial-plan-panel";

const statusLabels: Record<string, string> = {
  active: "Active", trialing: "Trial active", canceled: "Canceled",
  past_due: "Payment overdue", unpaid: "Unpaid", paused: "Paused",
  incomplete: "Payment setup incomplete", incomplete_expired: "Payment setup expired",
  not_configured: "Billing not configured",
};

/** Session-derived account facts remain available even if provider reads fail. */
export function AccountPlanSummary({ session }: { session: AccountSession }) {
  const entitlements = session.entitlements;
  const used = entitlements?.usage.monthlyMessageAssist;
  const limit = entitlements?.limits.monthlyMessageAssist;
  const hasUsage = typeof used === "number" && Number.isSafeInteger(used) && used >= 0;
  const hasLimit = typeof limit === "number" && Number.isSafeInteger(limit) && limit >= 0;
  const remaining = hasUsage && hasLimit ? Math.max(0, limit - used) : null;
  const blocked = session.planId !== "pilot" && !["active", "trialing"].includes(session.subscriptionStatus ?? "");
  return <Card>
    <CardHeader><CardTitle>Account & plan</CardTitle><p className="panel-note mt-1">Your NodeHub membership and message-assist allowance. Refresh account to update these values.</p></CardHeader>
    <CardContent>
      {session.demo ? <p className="state-callout p-4 text-sm">Demo mode has no paid subscription or metered account. Sign in with your wallet in live mode to view your membership.</p> : <>
        {session.planFoundation && <TrialPlanPanel key={session.accountId} initial={session.planFoundation} />}
        {(!session.planFoundation || session.planFoundation.state === "legacy_pilot") && <><dl className="settings-facts">
          <div><dt>Plan</dt><dd>{entitlements?.planLabel ?? "Plan unavailable"}</dd></div>
          <div><dt>Subscription</dt><dd>{statusLabels[session.subscriptionStatus ?? ""] ?? "Status unavailable"}</dd></div>
          <div><dt>Message-assist checks</dt><dd>{hasUsage ? used.toLocaleString() : "Unavailable"}{hasUsage && (limit === null ? " · no monthly cap" : hasLimit ? ` of ${limit.toLocaleString()}` : " · limit unavailable")}</dd></div>
          <div><dt>Usage period · UTC</dt><dd>{entitlements?.usage.period ?? "Unavailable"}</dd></div>
        </dl>
        <p className="panel-note mt-3">Each processed license context counts once, including checks where no reply is needed. Usage resets at the start of each UTC calendar month.</p>
        {remaining !== null && <p className="panel-note mt-3" role="status">{remaining === 0 ? "Monthly draft allowance reached. Existing drafts remain available to review; new drafts wait until your allowance resets." : `${remaining.toLocaleString()} ${remaining === 1 ? "check" : "checks"} remaining this calendar month.`}</p>}
        {blocked && <p className="state-callout mt-3 p-4 text-sm" role="status">Subscription access is unavailable. Repeated sign-ins will not resolve a billing issue. Contact the NodeHub administrator to review this account.</p>}</>}
        <details className="mt-4"><summary className="cursor-pointer text-sm">Account identifiers</summary><dl className="settings-facts mt-3">
          <div><dt>Owner wallet</dt><dd className="break-all font-mono">{session.walletAddress ?? "Unavailable"}</dd></div>
          <div><dt>Account</dt><dd className="break-all font-mono">{session.accountId ?? "Unavailable"}</dd></div>
          <div><dt>Organization</dt><dd className="break-all font-mono">{session.organizationId ?? "Unavailable"}</dd></div>
        </dl></details>
      </>}
    </CardContent>
  </Card>;
}
