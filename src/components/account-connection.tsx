import { Check, ChevronRight, LoaderCircle, WalletCards } from "lucide-react";
import { Button } from "./ui/button";
import { Card, CardContent } from "./ui/card";
import { Badge } from "./ui/badge";
import type { ConnectionPresentation } from "../lib/connection-state";
import type { BridgeChain } from "../lib/bff-client";

export function ConnectionStatus({ state, className = "" }: { state: ConnectionPresentation; className?: string }) {
  const healthy = state.phase === "signed-in";
  const warning = ["ready", "blocked", "wallet-error"].includes(state.phase);
  return <span className={"inline-flex items-center gap-2 " + className}>
    <span aria-hidden="true" className={"status-dot " + (healthy ? "status-dot-live " : warning ? "status-dot-warning " : "") + state.dotClass} />
    <span>{state.label}</span>
  </span>;
}

export function ConnectAccountCard({ state, onSignIn, rememberDevice = false, onRememberDeviceChange, onEnterDemo, onCancel, chains = [], walletMessage }: { state: ConnectionPresentation; onSignIn: () => void; rememberDevice?: boolean; onRememberDeviceChange?: (value: boolean) => void; onEnterDemo?: () => void; onCancel?: () => void; chains?: BridgeChain[]; walletMessage?: string | null }) {
  const blocked = state.phase === "blocked";
  const unsupported = state.phase === "unsupported";
  const walletError = state.phase === "wallet-error";
  const title = blocked ? "Unetwork sign-in is blocked" : unsupported ? "A browser wallet is needed" : walletError ? "Wallet connection needs attention" : state.walletReady ? "Unetwork sign-in required" : "Connect your wallet";
  const detail = blocked
    ? "Unetwork rejected the authentication audience. No account session was created. Retry sign-in; if this persists, the integration configuration needs attention."
    : unsupported
      ? "Open this NodeHub address in the browser where your wallet extension is enabled, then reload the page. No compatible wallet was detected in this browser."
      : walletError
      ? (walletMessage ?? "The browser wallet did not respond. Check the wallet extension, then try again.")
      : state.walletReady
      ? "Your wallet is ready. Authenticate with Unetwork to load your rewards, licenses, and network activity here in NodeHub."
      : "Connect Coinbase Wallet or another compatible browser wallet, then confirm a sign-in message to access your Unetwork account.";
  return <Card className={(blocked ? "state-callout " : "") + "auth-card"}><CardContent className="p-7 sm:p-9">
    <div className="auth-card-mark mb-5"><WalletCards size={22} aria-hidden="true" /></div>
    <h2 className="text-2xl font-semibold tracking-tight text-[var(--text-strong)]">{title}</h2>
    <p role={blocked ? "alert" : undefined} className="mt-3 max-w-xl text-sm leading-6 text-[var(--text-muted)]">{detail}</p>
    {!unsupported && <ol aria-label="Account connection steps" className="mt-6 grid gap-3 sm:grid-cols-2">
      <li className={"auth-step flex items-center gap-3 rounded-xl border p-4 " + (state.walletReady ? "auth-step-complete" : "")}>
        <span aria-hidden="true" className={"flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs " + (state.walletReady ? "bg-[var(--accent-soft)] text-[var(--accent-strong)]" : "bg-[var(--surface)] text-[var(--text-subtle)]")}>{state.walletReady ? <Check size={15} /> : state.busy ? <LoaderCircle size={15} className="animate-spin" /> : "1"}</span>
        <div><p className="text-sm font-semibold text-[var(--text-strong)]">Connect wallet</p><p className="mt-1 text-xs text-[var(--text-subtle)]">{state.walletReady ? "Complete · Wallet ready" : walletError ? "Needs attention · Try again" : "Not connected yet"}</p></div>
      </li>
      <li className={"auth-step auth-step-pending flex items-center gap-3 rounded-xl border p-4 " + ((blocked || walletError) ? "state-callout" : "")}>
        <span aria-hidden="true" className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--surface)] text-xs text-[var(--text-muted)]">{state.busy && state.walletReady ? <LoaderCircle size={15} className="animate-spin" /> : "2"}</span>
        <div><p className="text-sm font-semibold text-[var(--text-strong)]">Sign in to Unetwork</p><p className="mt-1 text-xs text-[var(--text-subtle)]">{blocked ? "Authentication failed · Retry available" : walletError ? "Needs attention · Try again" : state.busy && state.walletReady ? "In progress…" : state.walletReady ? "Required · Account access" : "After wallet connection"}</p></div>
      </li>
    </ol>}
    {!unsupported && onRememberDeviceChange && <div className="mt-6">
      <label className="flex cursor-pointer items-center gap-3 text-sm text-[var(--text-strong)]">
        <input type="checkbox" checked={rememberDevice} disabled={state.busy} onChange={event => onRememberDeviceChange(event.target.checked)} aria-describedby="remember-device-description" className="h-4 w-4 accent-[var(--accent-strong)]" />
        Remember this device for 30 days
      </label>
      <p id="remember-device-description" className="mt-2 text-xs leading-5 text-[var(--text-subtle)]">Use only on a device you trust. Unchecked, your session lasts eight hours. Unetwork may require sign-in sooner.</p>
    </div>}
    {!unsupported && <div className="mt-6 flex flex-wrap items-center gap-5">
      {blocked ? <>
        <Button variant="ghost" onClick={onSignIn} disabled={state.busy}>Retry sign-in</Button>
      </> : <>
        <Button onClick={onSignIn} disabled={state.busy}>{state.busy ? <LoaderCircle size={16} className="animate-spin" /> : null}{state.busy ? "Signing in…" : walletError ? "Try wallet again" : state.walletReady ? "Sign in to Unetwork" : "Connect wallet & sign in"}<ChevronRight size={16} /></Button>
        {onEnterDemo && !state.busy && <Button variant="outline" onClick={onEnterDemo}>Enter Demo</Button>}
        {state.busy && onCancel && <Button variant="outline" onClick={onCancel}>Cancel sign-in</Button>}
      </>}
    </div>}
    <p className="mt-5 text-sm text-[var(--text-muted)]">After sign-in, review and accept the <a className="underline" href="/terms" target="_blank" rel="noreferrer">NodeHub terms</a> and <a className="underline" href="/privacy#google-ocr" target="_blank" rel="noreferrer">privacy policy</a>, including your choice about Google OCR. Signing in does not accept them.</p>
    <p className="mt-5 text-sm text-[var(--text-muted)]">Your dashboard stays in NodeHub. Unetwork provides authentication and account data.</p>
    {!unsupported && <p className="mt-5 text-xs leading-5 text-[var(--text-subtle)]">The signature names Unetwork’s authentication domain, unitynodes.io, and identifies this NodeHub address in its statement. Your wallet may flag the different domain; review the message before deciding whether to sign. No transfer or spending approval is requested.</p>}
    {chains.length > 0 && <div className="mt-7 border-t border-[var(--border-soft)] pt-5"><p className="text-xs font-medium text-[var(--text-subtle)]">Bridge networks available</p><div className="mt-3 flex flex-wrap gap-2">{chains.map(chain => <Badge key={chain.chainId} variant="muted">{chain.name}</Badge>)}</div></div>}
  </CardContent></Card>;
}
