import { useCallback, useEffect, useRef, useState } from "react";
import type { PlanFoundationView } from "../lib/session";
import { Button } from "./ui/button";

const labels: Record<PlanFoundationView["state"], string> = { legacy_pilot: "Existing account · access preserved", trial: "30-day free trial", free: "Free · up to 2 nodes", paid: "Paid plan", paid_canceling: "Paid · cancellation requested", evidence_required: "Node ownership evidence needed", upgrade_required: "Trial ended · paid plan required" };
const stamp = (value?: string | null) => value && Number.isFinite(Date.parse(value)) ? `${new Date(value).toISOString().replace("T", " ").replace(".000Z", " UTC")}` : "Unavailable";
const dollars = (cents: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(cents / 100);
const actionErrors: Record<string, string> = { REWARD_EVIDENCE_REQUIRED: "A complete, verified monthly owner-reward valuation is needed before a paid price can be previewed.", LIVE_BILLING_DISABLED: "Payment activation is unavailable. No charge was created.", PLAN_OPT_IN_REQUIRED: "Choose the paid plan explicitly to preview it.", PLAN_CONCURRENT_UPDATE: "The account changed during this request. Refresh its status and try again." };

export function TrialPlanPanel({ initial }: { initial: PlanFoundationView }) {
  const [plan, setPlan] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const act = useCallback(async (action: "status" | "refresh-evidence" | "checkout-preview" | "cancel", choose = false) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const abort = new AbortController(); controller.current = abort;
    const timeout = setTimeout(() => abort.abort(), 15000);
    try {
      const response = await fetch(`/api/account/plan${action === "status" ? "" : `/${action}`}`, { method: action === "status" ? "GET" : "POST", credentials: "same-origin", cache: "no-store", headers: action === "status" ? undefined : { "content-type": "application/json" }, body: action === "status" ? undefined : JSON.stringify(action === "checkout-preview" ? { consent: choose } : {}), signal: abort.signal });
      const result = await response.json();
      if (!response.ok || !result.data) throw new Error(actionErrors[result.error?.code] ?? "Plan status could not be verified. Refresh before making a plan decision.");
      if (!mounted.current) return;
      setError(null);
      if (action === "checkout-preview") {
        setNotice(`Test checkout preview: ${dollars(result.data.amountCents)} per month. No payment or invoice was created.`);
        setConsent(false);
      } else if (["off", "test_only"].includes(result.data.activation) && Object.hasOwn(labels, result.data.state)) {
        setPlan(result.data);
        if (action === "cancel") setNotice("Test cancellation recorded. Confirmed paid access continues through its deadline.");
        if (result.data.evidenceRefresh === "provider_contract_unverified") setNotice("Actual provider-owned node counts are awaiting verification. Licenses and wallets cannot qualify as nodes.");
      } else throw new Error("Plan status could not be verified. Refresh before making a plan decision.");
    } catch (failure) {
      if (mounted.current) setError(failure instanceof Error && failure.name !== "AbortError" ? failure.message : "Plan status refresh timed out. Try again.");
    } finally {
      clearTimeout(timeout); busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; controller.current?.abort(); };
  }, []);
  useEffect(() => {
    const refresh = () => { void act("status"); };
    const interval = setInterval(refresh, 15000);
    window.addEventListener("focus", refresh);
    return () => { clearInterval(interval); window.removeEventListener("focus", refresh); };
  }, [act]);
  const nextDeadline = plan.state === "trial" ? plan.trialEndsAt : plan.state === "paid" || plan.state === "paid_canceling" ? plan.paidThrough : null;
  useEffect(() => {
    // Only schedule a server refresh. The browser never grants or expires access.
    const delay = Date.parse(nextDeadline ?? "") - Date.parse(plan.serverNow);
    if (!(delay > 0)) return;
    const timer = setTimeout(() => { void act("status"); }, Math.min(delay + 50, 2147483647));
    return () => clearTimeout(timer);
  }, [act, nextDeadline, plan.serverNow]);
  const ai = plan.ai;
  const checks = ai ? Math.max(0, Math.min(ai.limitUnits - ai.usedUnits, Math.floor((ai.limitCostMicros - ai.usedCostMicros) / ai.reservationMicros))) : null;
  const legacy = plan.state === "legacy_pilot";
  const canPreview = plan.checkoutAvailable && plan.price?.state === "preview" && typeof plan.price.amountCents === "number" && !error;
  return <section aria-label="Trial and paid plan" className="border-b border-[var(--border)] pb-5 mb-5">
    <p className="font-medium text-[var(--text-strong)]" role="status">{labels[plan.state]}</p>
    {legacy ? <p className="panel-note mt-2">Your existing plan continues. New plan admission is awaiting approval; your account will not be silently moved into a trial or charged.</p> : <>
      <dl className="settings-facts mt-3">
        <div><dt>Trial deadline · UTC</dt><dd>{stamp(plan.trialEndsAt)}</dd></div>
        <div><dt>Verified owned nodes</dt><dd>{plan.verifiedNodeCount !== null ? plan.verifiedNodeCount : typeof plan.verifiedMinimumNodeCount === "number" ? `At least ${plan.verifiedMinimumNodeCount} - complete count pending` : "Unknown · verification required"}</dd></div>
        {plan.paidThrough && <div><dt>Paid access through · UTC</dt><dd>{stamp(plan.paidThrough)}</dd></div>}
        <div><dt>Included AI allowance</dt><dd>{checks === null ? "Unavailable" : `${checks} checks remaining ${ai?.period === "trial" ? "in this trial" : "this UTC month"}`}</dd></div>
        {ai && <div><dt>AI cost cap</dt><dd>{dollars(ai.limitCostMicros / 10000)} maximum {ai.period === "trial" ? "for the entire trial" : "this UTC month"}</dd></div>}
      </dl>
      {!plan.paidFeatures && <p className="state-callout p-4 mt-3 text-sm">{plan.state === "evidence_required" ? "Node ownership could not be verified. Free eligibility stays pending." : "More than 2 owned nodes requires an explicit paid-plan choice to retain paid features."} Your nodes, rewards, history and saved drafts remain available to read.</p>}
    </>}
    <p className="panel-note mt-3">Every admitted new owner gets 30 free days at any node count. Afterward, up to 2 verified owned nodes stays free. Paid plans include a small AI allowance; there is no separate AI add-on.</p>
    <p className="panel-note mt-2">Monthly paid price: 5% of attributable owner rewards (UP) valued in USD above $20, with a $5 minimum and $20 maximum. A verified USD valuation is required. Trial expiry creates no charge.</p>
    {!legacy && <p className="panel-note mt-2">{plan.activation === "test_only" ? "Test mode: plan actions cannot charge you. Luna is off; allowance values are evaluation settings." : "Payment activation is unavailable."}</p>}
    {plan.lunaMockReady && <p className="panel-note mt-2">Luna is ready for synthetic evaluation. Live model processing remains off.</p>}
    {!plan.paid && plan.subscriptionStatus === "active" && plan.paymentState === "invoice_required" && <p className="panel-note mt-2">A paid invoice has not been verified. Subscription status alone does not grant paid features.</p>}
    {plan.price?.state === "preview" && typeof plan.price.amountCents === "number" && <p className="mt-3 text-sm">Price preview: <strong>{dollars(plan.price.amountCents)} / month</strong> · owner rewards for {plan.price.rewardPeriod}.</p>}
    {!legacy && !plan.paid && <div className="mt-3">
      <label className="flex items-start gap-3 text-sm"><input type="checkbox" className="mt-1 accent-[var(--accent)]" checked={consent} disabled={!canPreview || busy} onChange={event => setConsent(event.target.checked)} /><span>I choose this $5–$20 monthly paid-plan formula, starting at the previewed price.</span></label>
      <Button className="mt-3" disabled={!canPreview || !consent || busy} onClick={() => { void act("checkout-preview", consent); }}>Preview paid plan</Button>
      {!canPreview && <p className="panel-note mt-2">Paid checkout is unavailable until complete reward evidence and payment activation are verified.</p>}
    </div>}
    <div className="flex flex-wrap gap-2 mt-4">
      <Button variant="outline" disabled={busy} onClick={() => { void act("status"); }}>Refresh plan status</Button>
      {!legacy && <Button variant="outline" disabled={busy} onClick={() => { void act("refresh-evidence"); }}>Refresh node evidence</Button>}
      {plan.paid && !plan.cancelRequested && <Button variant="outline" disabled={busy} onClick={() => { void act("cancel"); }}>Cancel test plan</Button>}
    </div>
    {error && <p role="alert" className="state-callout p-4 mt-3 text-sm">{error}</p>}
    {notice && <p role="status" className="panel-note mt-3">{notice}</p>}
  </section>;
}
