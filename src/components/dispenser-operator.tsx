import { Clipboard, Download, Ellipsis, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { LicensePassConfigData, LicensePassLeaseTerms } from "../lib/license-pass-api";
import { buildLicensePassAgentPrompt } from "../lib/license-pass-agent-prompt";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

function CopyField({ label, value, masked = false }: { label: string; value: string; masked?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const display = masked && !revealed ? "•".repeat(Math.min(24, Math.max(value.length, 8))) : value;
  const copy = async () => {
    if (!value || !navigator.clipboard) return;
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return <div className="license-pass-copy-field">
    <span className="ui-label">{label}</span>
    <div className="license-pass-copy-row">
      <code className="license-pass-copy-value">{display}</code>
      {masked ? <Button type="button" variant="ghost" onClick={() => setRevealed(current => !current)} aria-pressed={revealed} aria-label={revealed ? `Hide ${label}` : `Reveal ${label}`}>{revealed ? <EyeOff size={16} /> : <Eye size={16} />}</Button> : null}
      <Button type="button" variant="outline" onClick={() => void copy()} disabled={!value}><Clipboard size={16} aria-hidden="true" />{copied ? "Copied" : "Copy"}</Button>
    </div>
  </div>;
}

export function dispenserTermsLine(terms: Pick<LicensePassLeaseTerms, "sharePercentage" | "durationMonths" | "minUptimePercentage"> | null | undefined) {
  if (!terms) return "";
  const months = terms.durationMonths;
  const duration = months === 1 ? "1 mo" : `${months} mo`;
  return `${terms.sharePercentage}/${100 - terms.sharePercentage} · ${duration} · ${terms.minUptimePercentage}% uptime`;
}

export type DispenserOperatorProps = {
  config: LicensePassConfigData;
  token: string | null;
  working: boolean;
  liveDisabled: boolean;
  rotateDisabled: boolean;
  refreshDisabled: boolean;
  bindDisabled: boolean;
  bindToken: string;
  onBindTokenChange: (value: string) => void;
  onPauseOrResume: () => void;
  onRotate: () => void;
  onRefreshInventory: () => void;
  onRefreshPass: () => void;
  onBindToken: () => void;
};

export function DispenserOperator({
  config,
  token,
  working,
  liveDisabled,
  rotateDisabled,
  refreshDisabled,
  bindDisabled,
  bindToken,
  onBindTokenChange,
  onPauseOrResume,
  onRotate,
  onRefreshInventory,
  onRefreshPass,
  onBindToken,
}: DispenserOperatorProps) {
  const widget = config.widget;
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const prefix = widget?.hostedRequestPathPrefix ?? "/api/public/license-pass/hosted/";
  const hostedUrl = token && origin ? `${origin}${prefix}${token}` : "";
  const embedSnippet = token && origin
    ? `<div data-nodehub-license-pass data-token="${token}" data-theme="dark"></div>\n<script src="${origin}/widget.js" async></script>`
    : "";
  const docsUrl = origin ? `${origin}/docs/license-pass.md` : "";
  const envBlock = useMemo(() => (origin && token ? `NODEHUB_API_URL=${origin}\nNODEHUB_LICENSE_PASS_TOKEN=${token}` : ""), [origin, token]);
  const agentPrompt = useMemo(() => {
    if (!origin || !token || !hostedUrl || !embedSnippet || !docsUrl) return "";
    return buildLicensePassAgentPrompt({ apiOrigin: origin, token, hostedUrl, embedSnippet, docsUrl });
  }, [origin, token, hostedUrl, embedSnippet, docsUrl]);
  const [promptCopied, setPromptCopied] = useState(false);
  const [promptError, setPromptError] = useState("");
  const [confirmingRotate, setConfirmingRotate] = useState(false);
  const [seenToken, setSeenToken] = useState(token);
  const menuRef = useRef<HTMLDetailsElement>(null);
  const confirmRef = useRef<HTMLDivElement>(null);
  if (token !== seenToken) {
    setSeenToken(token);
    setConfirmingRotate(false);
  }
  const syntheticDemoToken = token?.startsWith("demo-fake-not-a-real-secret-") === true;
  const live = widget?.state === "open";
  const terms = dispenserTermsLine(config.walletOptions?.defaults ?? config.terms);
  const available = config.pool.available;
  const issued = config.pool.assigned;
  const reserved = config.pool.reserved;
  const gateNote = config.writeGate && !config.writeGate.enabled
    ? "Issuing is off until the write gate is reviewed. Copy and pause still work."
    : null;

  useEffect(() => {
    if (confirmingRotate) confirmRef.current?.focus();
  }, [confirmingRotate]);

  const closeMenu = () => menuRef.current?.removeAttribute("open");
  const copyPrompt = async () => {
    if (!agentPrompt || !navigator.clipboard) { setPromptError("Could not copy. Download the markdown file instead."); return; }
    try {
      await navigator.clipboard.writeText(agentPrompt);
      setPromptError("");
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 1800);
    } catch {
      setPromptError("Could not copy. Download the markdown file instead.");
    }
  };
  const downloadPrompt = () => {
    if (!agentPrompt) return;
    const url = URL.createObjectURL(new Blob([agentPrompt], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "nodehub-license-pass.md";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };
  const startRotate = () => {
    closeMenu();
    if (widget?.hasToken) setConfirmingRotate(true);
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
            <Button type="button" variant="outline" onClick={() => { closeMenu(); onRefreshInventory(); }} disabled={refreshDisabled || working}>Refresh inventory</Button>
            <Button type="button" variant="outline" onClick={() => { closeMenu(); onRefreshPass(); }} disabled={working}>Refresh pass</Button>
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
    {gateNote ? <p className="panel-note" role="status">{gateNote}</p> : null}
    <div className="license-pass-operator-handoff">
      {confirmingRotate ? <div className="license-pass-rotate-confirm" role="group" aria-label="Rotate integration token" tabIndex={-1} ref={confirmRef}>
        <p>Rotating replaces the integration token. Anything using the current token stops until you update it. The new token is shown once on this page and is not stored in the browser.</p>
        <div className="license-pass-operator-actions">
          <Button type="button" variant="outline" onClick={onRotate} disabled={rotateDisabled || working}>{working ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : null}Rotate token</Button>
          <Button type="button" variant="ghost" onClick={() => setConfirmingRotate(false)} disabled={working}>Keep current token</Button>
        </div>
      </div> : null}
      {token && agentPrompt ? <>
        <p className="panel-note">Paste this into your AI agent and it'll add the license dispenser to your site.</p>
        <div className="license-pass-agent-actions">
          <Button type="button" variant="outline" className="license-pass-agent-copy" onClick={() => void copyPrompt()}><Clipboard size={16} aria-hidden="true" />{promptCopied ? "Copied" : "Copy for your AI agent"}</Button>
          <Button type="button" variant="ghost" onClick={downloadPrompt}><Download size={16} aria-hidden="true" />Download as .md</Button>
          {docsUrl ? <a className="license-pass-agent-docs" href={docsUrl}>Integration reference</a> : null}
        </div>
        {promptError ? <p role="alert" className="text-xs text-[var(--danger)]">{promptError}</p> : null}
        <p className="panel-note">The copied prompt includes this token. Store it as a secret.</p>
        {syntheticDemoToken ? <p className="state-callout" role="status">This is a synthetic demo token. It is not a live dispenser credential and cannot issue a lease.</p> : null}
        <div className="license-pass-integration">
          {envBlock ? <CopyField label="Server environment" value={envBlock} masked /> : null}
          {embedSnippet ? <CopyField label="HTML embed" value={embedSnippet} /> : null}
          {hostedUrl ? <CopyField label="Hosted link" value={hostedUrl} /> : null}
        </div>
      </> : null}
      {!token ? <div className="license-pass-token-absent">
        <p>{widget?.hasToken
          ? "This browser does not keep the integration token. The token already on your site keeps working until you rotate it."
          : "This dispenser does not have an integration token yet."}</p>
        {!confirmingRotate ? <Button type="button" variant="outline" onClick={startRotate} disabled={rotateDisabled || working}>{widget?.hasToken ? "Rotate to reveal a new token" : "Create integration token"}</Button> : null}
      </div> : null}
    </div>
  </section>;
}
