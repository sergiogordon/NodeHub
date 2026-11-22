import { useCallback, useEffect, useRef, useState } from "react";
import { CreditCard, ExternalLink, LoaderCircle, RefreshCw } from "lucide-react";
import type { AccountSession } from "../lib/session";
import { createBillingCheckout, createBillingPortal, getBillingInvoices, getBillingStatus, type BillingAvailablePlan, type BillingInvoice, type BillingStatus } from "../lib/bff-client";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Button } from "./ui/button";

const statusLabels: Record<string, string> = {
  active: "Active",
  trialing: "Trial active",
  canceled: "Canceled",
  past_due: "Payment overdue",
  unpaid: "Unpaid",
  paused: "Paused",
  incomplete: "Payment setup incomplete",
  incomplete_expired: "Payment setup expired",
  not_configured: "No subscription",
};

function formatAmount(amount: number | null, currency: string) {
  if (amount === null || !Number.isFinite(amount)) return "Amount unavailable";
  try {
    const formatter = new Intl.NumberFormat(undefined, { style: "currency", currency });
    const digits = formatter.resolvedOptions().maximumFractionDigits ?? 2;
    return formatter.format(amount / (10 ** digits));
  } catch { return `${currency} amount unavailable`; }
}

function formatDate(value: string | null) {
  if (!value || !Number.isFinite(Date.parse(value))) return "Not reported";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value));
}

function billingKey(accountId: string, action: string, planId = "") {
  const key = `nodehub:billing:${accountId}:${action}:${planId}`;
  const lifetime = action === "portal" ? 4 * 60 * 1000 : 23 * 60 * 60 * 1000;
  try {
    const previous = window.sessionStorage.getItem(key);
    const match = previous?.match(/^(\d{10,13})\.([A-Za-z0-9_-]{16,128})$/);
    const createdAt = match ? Number(match[1]) : 0;
    if (match && Number.isSafeInteger(createdAt) && Date.now() >= createdAt && Date.now() - createdAt < lifetime) return match[2];
    const next = crypto.randomUUID().replaceAll("-", "");
    window.sessionStorage.setItem(key, `${Date.now()}.${next}`);
    return next;
  } catch {
    return crypto.randomUUID().replaceAll("-", "");
  }
}

function clearBillingKey(accountId: string, action: string, planId = "") {
  try { window.sessionStorage.removeItem(`nodehub:billing:${accountId}:${action}:${planId}`); } catch { /* storage can be unavailable; the request remains server-idempotent */ }
}

function stripeUrl(value: unknown, expectedHost: string) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === expectedHost ? url.toString() : null;
  } catch { return null; }
}

function errorText(error: unknown) {
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code) : "";
  if (code === "BILLING_NOT_CONFIGURED") return "Billing is not configured in this environment.";
  if (code === "BILLING_SUBSCRIPTION_ALREADY_EXISTS") return "A subscription is already in progress. Refresh billing status before trying again.";
  if (code === "BILLING_PORTAL_NOT_CONFIGURED") return "The Stripe customer portal is not configured for this environment.";
  if (code === "BILLING_PORTAL_FEATURES_NOT_READY") return "The Stripe customer portal is not ready for plan changes, payment methods, and end-of-period cancellation.";
  if (code === "BFF_READ_TIMEOUT" || code === "AUTOMATION_NETWORK_ERROR") return "The request did not complete. Retry safely; NodeHub will reuse the same request key.";
  if (code === "SIGN_IN_REQUIRED" || code === "AUTH_SESSION_REQUIRED") return "Your session expired. Sign in again to view billing.";
  return "NodeHub could not complete the billing request. Retry or contact the NodeHub administrator.";
}

function InvoiceRow({ invoice }: { invoice: BillingInvoice }) {
  const amount = invoice.amountPaid !== null && invoice.amountPaid > 0 ? invoice.amountPaid : invoice.amountDue;
  const label = invoice.number ?? invoice.id;
  return <li className="flex min-w-0 flex-col gap-3 border-t border-[var(--border-soft)] py-4 sm:flex-row sm:items-center sm:justify-between">
    <div className="min-w-0">
      <p className="break-all text-sm font-semibold text-[var(--text-strong)]">{label}</p>
      <p className="mt-1 text-xs text-[var(--text-muted)]">{formatDate(invoice.createdAt)} · {invoice.status.replaceAll("_", " ")}</p>
    </div>
    <div className="flex min-w-0 flex-wrap items-center gap-3 sm:justify-end">
      <span className="text-sm font-medium tabular-nums text-[var(--text-strong)]">{formatAmount(amount, invoice.currency)}</span>
      {invoice.hostedInvoiceUrl && <a className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-[var(--accent-strong)] underline-offset-4 hover:underline" href={invoice.hostedInvoiceUrl} target="_blank" rel="noopener noreferrer">View invoice <ExternalLink size={14} aria-hidden="true" /></a>}
      {invoice.invoicePdfUrl && <a className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--accent-strong)] underline-offset-4 hover:underline" href={invoice.invoicePdfUrl} target="_blank" rel="noopener noreferrer">PDF</a>}
    </div>
  </li>;
}

export function CheckoutUnavailableNotice({ checkoutAvailable, reason }: { checkoutAvailable: boolean; reason?: string | null }) {
  if (checkoutAvailable || !reason) return null;
  return <p className="state-callout p-4 text-sm" role="status">{reason}</p>;
}

export function BillingWorkspace({ session, onUnauthorized }: { session: AccountSession; onUnauthorized: () => void }) {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [invoices, setInvoices] = useState<BillingInvoice[]>([]);
  const [invoiceError, setInvoiceError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const pending = useRef(false);
  const refreshGeneration = useRef(0);

  const refresh = useCallback(async () => {
    if (session.demo) return;
    const generation = ++refreshGeneration.current;
    setLoading(true);
    setError(null);
    try {
      const current = await getBillingStatus(undefined);
      if (generation !== refreshGeneration.current) return;
      setStatus(current);
      if (current.invoiceHistoryAvailable) {
        setInvoiceError(null);
        try {
          const history = await getBillingInvoices(undefined);
          if (generation !== refreshGeneration.current) return;
          setInvoices(history.invoices);
          if (!history.available) setInvoiceError("Invoice history is currently unavailable.");
        } catch (invoiceReadError) {
          if (generation !== refreshGeneration.current) return;
          setInvoiceError(errorText(invoiceReadError));
          const code = typeof invoiceReadError === "object" && invoiceReadError !== null && "status" in invoiceReadError ? Number((invoiceReadError as { status?: unknown }).status) : 0;
          if (code === 401 && !session.demo) onUnauthorized();
        }
      } else {
        setInvoices([]);
        setInvoiceError(null);
      }
    } catch (readError) {
      if (generation !== refreshGeneration.current) return;
      setError(errorText(readError));
      const code = typeof readError === "object" && readError !== null && "status" in readError ? Number((readError as { status?: unknown }).status) : 0;
      if (code === 401 && !session.demo) onUnauthorized();
    } finally { if (generation === refreshGeneration.current) setLoading(false); }
  }, [onUnauthorized, session.demo]);

  useEffect(() => { if (!session.demo) void refresh(); }, [refresh, retry, session.demo]);
  useEffect(() => {
    if (!session.accountId || !status?.subscription.customerLinked) return;
    for (const planId of ["starter", "operator", "pro"]) clearBillingKey(session.accountId, "checkout", planId);
  }, [session.accountId, status?.subscription.customerLinked]);
  useEffect(() => {
    const restore = () => {
      setBusy(null);
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", restore);
    return () => {
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", restore);
    };
  }, [refresh]);

  const startCheckout = async (plan: BillingAvailablePlan) => {
    if (session.demo || pending.current || busy || !session.accountId) return;
    pending.current = true;
    setBusy(`checkout:${plan.planId}`);
    setActionError(null);
    try {
      const result = await createBillingCheckout(plan.planId, billingKey(session.accountId, "checkout", plan.planId));
      const safe = stripeUrl(result.url, "checkout.stripe.com");
      if (!safe) throw new Error("STRIPE_REDIRECT_INVALID");
      window.location.assign(safe);
    } catch (actionFailure) {
      setActionError(errorText(actionFailure));
      setBusy(null);
      const code = typeof actionFailure === "object" && actionFailure !== null && "status" in actionFailure ? Number((actionFailure as { status?: unknown }).status) : 0;
      if (code === 401 && !session.demo) onUnauthorized();
    } finally { pending.current = false; }
  };

  const openPortal = async () => {
    if (session.demo || pending.current || busy || !session.accountId) return;
    pending.current = true;
    setBusy("portal");
    setActionError(null);
    try {
      const result = await createBillingPortal(billingKey(session.accountId, "portal"));
      const safe = stripeUrl(result.url, "billing.stripe.com");
      if (!safe) throw new Error("STRIPE_REDIRECT_INVALID");
      window.location.assign(safe);
    } catch (actionFailure) {
      setActionError(errorText(actionFailure));
      setBusy(null);
      const code = typeof actionFailure === "object" && actionFailure !== null && "status" in actionFailure ? Number((actionFailure as { status?: unknown }).status) : 0;
      if (code === 401 && !session.demo) onUnauthorized();
    } finally { pending.current = false; }
  };

  if (session.demo) return <p role="status" className="panel-note">Billing is unavailable in demo mode. Sign in with your wallet to view this account’s billing.</p>;
  if (loading && !status) return <p role="status" className="loading-line flex items-center gap-3 text-sm"><LoaderCircle className="animate-spin" size={16} aria-hidden="true" />Loading billing status…</p>;
  if (error && !status) return <div role="alert" className="state-callout p-4 text-sm"><p>{error}</p><Button className="mt-3" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Retry billing</Button></div>;
  if (!status) return null;

  const currentStatus = statusLabels[status.subscription.status] ?? "Status unavailable";
  const subscriptionState = status.subscription.status;
  const periodLabel = status.subscription.cancelAtPeriodEnd ? "Access ends"
    : subscriptionState === "active" ? "Renews"
      : subscriptionState === "trialing" ? "Trial ends"
        : subscriptionState === "canceled" ? "Subscription ended"
          : subscriptionState === "not_configured" ? "Renewal"
            : subscriptionState === "incomplete" ? "Setup period ends"
              : subscriptionState === "incomplete_expired" ? "Setup expired"
                : "Billing period ends";
  const periodValue = subscriptionState === "not_configured" ? "Not applicable"
    : status.subscription.currentPeriodEnd ? formatDate(status.subscription.currentPeriodEnd) : "Not reported";
  return <div className="space-y-5">
    {error && <div role="alert" className="state-callout state-callout-refresh p-4 text-sm"><span>{error}</span><Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Retry</Button></div>}
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div><CardTitle>Subscription</CardTitle><p className="panel-note mt-1">Plan and renewal for this account.</p></div>
        <Button variant="outline" size="sm" onClick={() => setRetry(value => value + 1)} disabled={loading || busy !== null}><RefreshCw size={14} aria-hidden="true" />Refresh</Button>
      </CardHeader>
      <CardContent>
        <dl className="account-facts">
          <div><dt>Plan</dt><dd>{status.currentPlan.label}</dd></div>
          {status.currentPlan.recommendedFor && <div><dt>Recommended for</dt><dd>{status.currentPlan.recommendedFor}</dd></div>}
          <div><dt>Subscription status</dt><dd>{currentStatus}</dd></div>
          <div><dt>{periodLabel}</dt><dd>{periodValue}</dd></div>
        </dl>
        {status.subscription.cancelAtPeriodEnd && <p className="state-callout mt-4 p-4 text-sm" role="status">Cancellation is scheduled for the end of this billing period. Use the Stripe billing portal if you need to review or change that setting.</p>}
        {!status.configured && <p className="state-callout mt-4 p-4 text-sm" role="status">{status.configurationMessage ?? "Stripe billing is unavailable in this environment."}</p>}
        {actionError && <p className="state-callout mt-4 p-4 text-sm" role="alert">{actionError}</p>}
        {status.portalAvailable && <div className="mt-5"><Button onClick={() => void openPortal()} disabled={busy !== null} aria-busy={busy === "portal"}>
          {busy === "portal" ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <CreditCard size={16} aria-hidden="true" />}
          Manage billing in Stripe
        </Button><p className="panel-note mt-2">Opens Stripe, where you can update payment methods, change plans, review invoices, or cancel at the end of the billing period.</p></div>}
        {!status.portalAvailable && status.portalUnavailableReason && <p className="state-callout mt-4 p-4 text-sm" role="status">{status.portalUnavailableReason}</p>}
      </CardContent>
    </Card>

    {status.checkoutAvailable && status.availablePlans.length > 0 && <Card>
      <CardHeader><CardTitle>Available plans</CardTitle><p className="panel-note mt-1">Confirm the amount and recurring interval on Stripe Checkout before purchasing.</p></CardHeader>
      <CardContent><ul className="divide-y divide-[var(--border-soft)]">
        {status.availablePlans.map(plan => <li key={plan.planId} className="flex flex-col gap-4 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0"><h3 className="font-semibold text-[var(--text-strong)]">{plan.label}</h3><p className="panel-note mt-1">{plan.monthlyAiRuns.toLocaleString()} AI runs per UTC month · Recommended for {plan.recommendedFor}</p><p className="mt-2 text-sm font-medium tabular-nums text-[var(--text-strong)]">{formatAmount(plan.amount, plan.currency)} / {plan.interval}</p></div>
          <Button className="w-full sm:w-auto" onClick={() => void startCheckout(plan)} disabled={busy !== null} aria-busy={busy === `checkout:${plan.planId}`}>
            {busy === `checkout:${plan.planId}` ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : null}Continue to secure checkout
          </Button>
        </li>)}
      </ul></CardContent>
    </Card>}
    <CheckoutUnavailableNotice checkoutAvailable={status.checkoutAvailable} reason={status.checkoutUnavailableReason} />

    <Card>
      <CardHeader><CardTitle>Invoices</CardTitle><p className="panel-note mt-1">Invoices for the Stripe customer linked to this account.</p></CardHeader>
      <CardContent>
        {!status.invoiceHistoryAvailable ? <p className="panel-note">Invoices are unavailable until billing is configured and a Stripe customer is linked to this account.</p>
          : loading ? <p role="status" className="text-sm text-[var(--text-muted)]">Loading invoices…</p>
            : invoiceError ? <div role="alert" className="state-callout p-4 text-sm"><p>Invoice history could not be loaded. {invoiceError}</p><Button className="mt-3" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Retry invoices</Button></div>
              : error ? <div role="status" className="state-callout p-4 text-sm"><p>Billing status could not be refreshed, so invoice history may be outdated.</p><Button className="mt-3" variant="outline" size="sm" onClick={() => setRetry(value => value + 1)}><RefreshCw size={14} aria-hidden="true" />Retry invoices</Button></div>
                : invoices.length ? <div><p className="sr-only" role="status">{invoices.length} invoice{invoices.length === 1 ? "" : "s"} loaded.</p><ul aria-label="Invoice history">{invoices.map(invoice => <InvoiceRow key={invoice.id} invoice={invoice} />)}</ul></div>
                  : <p className="panel-note" role="status">No invoices were found for this Stripe customer.</p>}
      </CardContent>
    </Card>
    {status.liveBillingBlocked && <p className="panel-note">Live charges are not enabled. Billing actions stay closed until NodeHub completes launch review.</p>}
  </div>;
}
