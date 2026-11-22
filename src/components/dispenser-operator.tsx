import { Clipboard, Ellipsis, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { LicensePassConfigData, LicensePassLeaseTerms } from "../lib/license-pass-api";
import { buildLicensePassAgentPrompt } from "../lib/license-pass-agent-prompt";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

const TOKEN_PLACEHOLDER = "$NODEHUB_LICENSE_PASS_TOKEN";

function CopyField({ label, value, masked = false, disabled = false, visiblePrefix = "" }: { label: string; value: string; masked?: boolean; disabled?: boolean; visiblePrefix?: string }) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const display = masked && !revealed ? `${visiblePrefix}${"•".repeat(Math.min(24, Math.max(value.length - visiblePrefix.length, 8)))}` : value;
  const copy = async () => {
    if (!value || disabled) return;
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      setError("");
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
      setError(`Could not copy ${label.toLowerCase()}. ${masked && !revealed ? "Reveal it to copy manually." : "Select the text to copy manually."}`);
    }
  };
  return <div className="license-pass-copy-field">
    <span className="ui-label">{label}</span>
    <div className="license-pass-copy-row">
      <code className="license-pass-copy-value">{display}</code>
      {masked ? <Button type="button" variant="ghost" onClick={() => setRevealed(current => !current)} aria-pressed={revealed} aria-label={revealed ? `Hide ${label}` : `Reveal ${label}`}>{revealed ? <EyeOff size={16} /> : <Eye size={16} />}</Button> : null}
      <Button type="button" variant="outline" onClick={() => void copy()} disabled={!value || disabled} aria-label={`Copy ${label.toLowerCase()}`}><Clipboard size={16} aria-hidden="true" />{copied ? "Copied" : "Copy"}</Button>
    </div>
    <span className="sr-only" role="status">{copied ? `${label} copied` : ""}</span>
    {error ? <p className="panel-note" role="alert">{error}</p> : null}
  </div>;
}

export function dispenserTermsLine(terms: Pick<LicensePassLeaseTerms, "sharePercentage" | "durationMonths" | "minUptimePercentage"> | null | undefined) {
  if (!terms) return "";
  const months = terms.durationMonths;
  const duration = months === 1 ? "1 mo" : `${months} mo`;
  return `${terms.sharePercentage}/${100 - terms.sharePercentage} · ${duration} · ${terms.minUptimePercentage}% uptime`;
}

export function DispenserOverlapCredential({ credential }: { credential: string }) {
  return <div className="license-pass-manual-body">
    <p className="panel-note" role="status">Copy the overlap credential now. It is shown once. The primary credential stays active.</p>
    <CopyField label="Overlap credential" value={credential} masked />
  </div>;
}

export type DispenserOverlapAction = "issue-overlap" | "promote-secondary" | "drop-secondary";

export function DispenserOverlapActions({ widget, disabled, onAction }: {
  widget: LicensePassConfigData["widget"];
  disabled: boolean;
  onAction: (action: DispenserOverlapAction) => void;
}) {
  if (widget?.policyVersion !== 2 || !widget.hasToken) return null;
  if (!widget.hasSecondaryToken) {
    return <Button type="button" variant="outline" disabled={disabled} onClick={() => onAction("issue-overlap")}>Issue overlap credential</Button>;
  }
  return <>
    <Button type="button" variant="outline" disabled={disabled} onClick={() => {
      if (window.confirm("Promote the secondary credential? The current primary credential will stop working.")) onAction("promote-secondary");
    }}>Promote secondary</Button>
    <Button type="button" variant="outline" disabled={disabled} onClick={() => {
      if (window.confirm("Drop the secondary credential? Integrations using it will stop working.")) onAction("drop-secondary");
    }}>Drop secondary</Button>
  </>;
}

export type DispenserOperatorProps = {
  config: LicensePassConfigData;
  token: string | null;
  overlapCredential: string | null;
  working: boolean;
  liveDisabled: boolean;
  rotateDisabled: boolean;
  refreshDisabled: boolean;
  bindDisabled: boolean;
  bindToken: string;
  onBindTokenChange: (value: string) => void;
  onPauseOrResume: () => void;
  onRotate: () => void;
  overlapDisabled: boolean;
  onOverlapAction: (action: DispenserOverlapAction) => void;
  onRefreshInventory: () => void;
  onStockExisting?: (licenseIds: string[]) => void;
  onRefreshPass: () => void;
  onBindToken: () => void;
};

export function DispenserOperator({
  config,
  token,
  overlapCredential,
  working,
  liveDisabled,
  rotateDisabled,
  refreshDisabled,
  bindDisabled,
  bindToken,
  onBindTokenChange,
  onPauseOrResume,
  onRotate,
  overlapDisabled,
  onOverlapAction,
  onRefreshInventory,
  onStockExisting,
  onRefreshPass,
  onBindToken,
}: DispenserOperatorProps) {
  const widget = config.widget;
  const [stockIds, setStockIds] = useState("");
  const [exclusiveStock, setExclusiveStock] = useState(false);
  const parsedStockIds = [...new Set(stockIds.split(/[\s,]+/).filter(Boolean))];
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const prefix = widget?.hostedRequestPathPrefix ?? "/api/public/license-pass/hosted/";
  const secret = token || TOKEN_PLACEHOLDER;
  const hostedUrl = origin ? `${origin}${prefix}${secret}` : "";
  const embedSnippet = origin
    ? `<div data-nodehub-license-pass data-token="${secret}" data-theme="dark"></div>\n<script src="${origin}/widget.js" async></script>`
    : "";
  const docsUrl = origin ? `${origin}/docs/license-pass.md` : "";
  const envBlock = useMemo(() => (origin ? `NODEHUB_API_URL=${origin}\nNODEHUB_LICENSE_PASS_TOKEN=${secret}` : ""), [origin, secret]);
  const agentPrompt = useMemo(() => {
    if (!origin || !hostedUrl || !embedSnippet || !docsUrl) return "";
    return buildLicensePassAgentPrompt({ apiOrigin: origin, token: secret, hostedUrl, embedSnippet, docsUrl });
  }, [origin, secret, hostedUrl, embedSnippet, docsUrl]);
  const hasSavedToken = widget?.hasToken === true;
  const clipboardPrompt = agentPrompt
    ? `Security: this prompt contains only ${TOKEN_PLACEHOLDER}, never the real dispenser token. Set the token directly in your site's server secret environment. Do not paste it into this AI chat.\n\n${agentPrompt}`
    : "";
  const hint = token
    ? "The copied prompt uses a placeholder, not the token shown here. Set the token directly in your site's server secret environment; do not paste it into an AI chat."
    : hasSavedToken
      ? `The copied prompt uses ${TOKEN_PLACEHOLDER}, not the token. Set your saved token directly in your site's server secret environment; do not paste it into an AI chat.`
      : "No integration token yet. Create one from More, then set it directly in your site's server secret environment.";
  const [promptCopied, setPromptCopied] = useState(false);
  const [promptError, setPromptError] = useState("");
  const [confirmingRotate, setConfirmingRotate] = useState(false);
  const [seenToken, setSeenToken] = useState(token);
  const [shareTab, setShareTab] = useState<"link" | "embed">("link");
  const shareId = useId();
  const shareTabsRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  if (token !== seenToken) {
    setSeenToken(token);
    setConfirmingRotate(false);
  }
  const syntheticDemoToken = token?.startsWith("demo-fake-not-a-real-secret-") === true;
  const live = widget?.state === "open";
  const terms = config.existingCodesOnly
    ? `${config.terms.sharePercentage}/${100 - config.terms.sharePercentage} · Existing codes keep their original terms`
    : dispenserTermsLine(config.walletOptions?.defaults ?? config.terms);
  const available = config.pool.available;
  const issued = config.pool.assigned;
  const reserved = config.pool.reserved;

  useEffect(() => {
    if (confirmingRotate) confirmRef.current?.focus();
  }, [confirmingRotate]);

  const closeMenu = () => menuRef.current?.removeAttribute("open");
  const copyPrompt = async () => {
    if (!clipboardPrompt || !navigator.clipboard) { setPromptError("Could not copy the prompt."); return; }
    try {
      await navigator.clipboard.writeText(clipboardPrompt);
      setPromptError("");
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 1800);
    } catch {
      setPromptError("Could not copy the prompt.");
    }
  };
  const startRotate = () => {
    closeMenu();
    if (hasSavedToken) setConfirmingRotate(true);
    else onRotate();
  };

  return <section className="license-pass-operator" aria-label={`${widget?.name || "License"} dispenser`}>
    <header className="license-pass-operator-header">
      <div className="license-pass-operator-identity">
        <h2>{widget?.name || "License dispenser"}</h2>
        <Badge variant={live ? "success" : "muted"}>{live ? "Live" : "Paused"}</Badge>
      </div>
      <div className="license-pass-operator-actions">
        <Button onClick={onPauseOrResume} disabled={liveDisabled || working}>{live ? "Pause pass" : "Go live"}</Button>
        <details className="license-pass-more" ref={menuRef}>
          <summary><Ellipsis size={16} aria-hidden="true" />More</summary>
          <div className="license-pass-more-panel">
            <Button type="button" variant="outline" onClick={startRotate} disabled={rotateDisabled || working}>Rotate integration token</Button>
            <DispenserOverlapActions widget={widget} disabled={overlapDisabled || working} onAction={action => { closeMenu(); onOverlapAction(action); }} />
            <Button type="button" variant="outline" onClick={() => { closeMenu(); onRefreshInventory(); }} disabled={refreshDisabled || working}>Refresh inventory</Button>
            <Button type="button" variant="outline" onClick={() => { closeMenu(); onRefreshPass(); }} disabled={working}>Refresh pass</Button>
            {config.existingCodesOnly && onStockExisting ? <details className="license-pass-manual-setup">
              <summary>Stock existing codes</summary>
              <form className="license-pass-manual-body" onSubmit={event => { event.preventDefault(); if (exclusiveStock && parsedStockIds.length > 0 && parsedStockIds.length <= 25) onStockExisting(parsedStockIds); }}>
                <p className="panel-note">Import codes for licenses already in this pass. Their codes and terms stay the same. No new leases are created.</p>
                <label className="license-pass-field" htmlFor={`${shareId}-stock-ids`}><span className="ui-label">License IDs (up to 25)</span><textarea id={`${shareId}-stock-ids`} className="ui-field" rows={3} value={stockIds} onChange={event => setStockIds(event.target.value)} /></label>
                <label className="panel-note"><input type="checkbox" checked={exclusiveStock} onChange={event => setExclusiveStock(event.target.checked)} /> These licenses are removed from other active dispensers.</label>
                <Button type="submit" variant="outline" disabled={refreshDisabled || working || !exclusiveStock || parsedStockIds.length < 1 || parsedStockIds.length > 25}>Verify and stock codes</Button>
              </form>
            </details> : null}
            <form className="license-pass-bind-form" onSubmit={event => { event.preventDefault(); if (!bindDisabled) onBindToken(); }}>
              <label className="license-pass-field" htmlFor="license-pass-bind-token"><span className="ui-label">Saved integration token</span><Input id="license-pass-bind-token" name="integration-token-bind" type="password" autoComplete="off" spellCheck={false} value={bindToken} onChange={event => onBindTokenChange(event.target.value)} placeholder="Paste a saved token" /></label>
              <Button type="submit" variant="outline" disabled={bindDisabled || working}>Bind token</Button>
            </form>
          </div>
        </details>
      </div>
      {terms ? <p className="license-pass-operator-terms">{terms}</p> : null}
      <dl className="license-pass-operator-facts">
        <div><dt>Available</dt><dd>{available.toLocaleString()}</dd></div>
        {reserved > 0 ? <div><dt>Reserved</dt><dd>{reserved.toLocaleString()}</dd></div> : null}
        <div><dt>Issued</dt><dd>{issued.toLocaleString()}</dd></div>
      </dl>
    </header>
    <div className="license-pass-operator-handoff">
      {overlapCredential ? <DispenserOverlapCredential credential={overlapCredential} /> : null}
      {confirmingRotate ? <div className="license-pass-rotate-confirm" role="group" aria-label="Rotate integration token" tabIndex={-1} ref={confirmRef}>
        <p>Rotating replaces the integration token. Anything using the current token stops until you update it. The new token is shown once on this page and is not stored in the browser.</p>
        <div className="license-pass-operator-actions">
          <Button type="button" variant="outline" onClick={onRotate} disabled={rotateDisabled || working}>{working ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : null}Rotate token</Button>
          <Button type="button" variant="ghost" onClick={() => setConfirmingRotate(false)} disabled={working}>Keep current token</Button>
        </div>
      </div> : null}
      <div className="license-pass-share">
        <div className="license-pass-share-tabs" role="tablist" aria-label="Share your dispenser" ref={shareTabsRef} onKeyDown={event => {
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? "link" : event.key === "End" ? "embed" : shareTab === "link" ? "embed" : "link";
          setShareTab(next);
          shareTabsRef.current?.querySelector<HTMLButtonElement>(`[data-share-tab="${next}"]`)?.focus();
        }}>
          <button type="button" role="tab" id={`${shareId}-link-tab`} aria-controls={`${shareId}-link-panel`} aria-selected={shareTab === "link"} tabIndex={shareTab === "link" ? 0 : -1} data-share-tab="link" onClick={() => setShareTab("link")}>Public link</button>
          <button type="button" role="tab" id={`${shareId}-embed-tab`} aria-controls={`${shareId}-embed-panel`} aria-selected={shareTab === "embed"} tabIndex={shareTab === "embed" ? 0 : -1} data-share-tab="embed" onClick={() => setShareTab("embed")}>Embed on your website</button>
        </div>
        <div className="license-pass-share-panel" role="tabpanel" id={`${shareId}-link-panel`} aria-labelledby={`${shareId}-link-tab`} hidden={shareTab !== "link"}>
          <p className="panel-note">Share a link so visitors can request a lease code.</p>
          <CopyField key={`link-${token}`} label="Public link" value={hostedUrl} masked={Boolean(token)} disabled={!token} visiblePrefix={`${origin}${prefix}`} />
        </div>
        <div className="license-pass-share-panel" role="tabpanel" id={`${shareId}-embed-panel`} aria-labelledby={`${shareId}-embed-tab`} hidden={shareTab !== "embed"}>
          <p className="panel-note">Paste this HTML where you want the dispenser to appear.</p>
          <CopyField key={`embed-${token}`} label="Website embed" value={embedSnippet} masked={Boolean(token)} disabled={!token} />
        </div>
        {!token ? <p className="panel-note license-pass-share-token-note">{hasSavedToken ? "Use More → Saved integration token to load your existing link and embed. This browser does not store the token." : "Create an integration token from More to get your public link and website embed."}</p> : null}
      </div>
      {syntheticDemoToken ? <p className="license-pass-note" role="status">This is a synthetic demo token. It is not a live dispenser credential and cannot issue a lease.</p> : null}
      {envBlock ? <details className="license-pass-manual-setup">
        <summary>Manual setup</summary>
        <div className="license-pass-manual-body">
          <p className="license-pass-agent-hint">{hint}</p>
          <div className="license-pass-agent-actions">
            <Button type="button" variant="outline" className="license-pass-agent-copy" onClick={() => void copyPrompt()} disabled={!clipboardPrompt}><Clipboard size={16} aria-hidden="true" />{promptCopied ? "Copied" : "Copy for your AI agent"}</Button>
          </div>
          {promptError ? <p role="alert" className="text-xs text-[var(--danger)]">{promptError}</p> : null}
          {!token ? <p className="panel-note">{hasSavedToken ? `Replace ${TOKEN_PLACEHOLDER} with the token you saved. This browser does not store it.` : `Create an integration token from More before using these values. ${TOKEN_PLACEHOLDER} is only a placeholder.`}</p> : null}
          <CopyField label="Server environment" value={envBlock} masked={Boolean(token)} />
        </div>
      </details> : null}
    </div>
  </section>;
}
