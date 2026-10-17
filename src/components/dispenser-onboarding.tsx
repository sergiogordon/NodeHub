import { Check, Clipboard, Download, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { LicensePassConfigData } from "../lib/license-pass-api";
import { buildLicensePassAgentPrompt } from "../lib/license-pass-agent-prompt";

const DEFAULT_VISITOR_TERMS = "Each successful request issues one lease code. Keep it private and redeem it in the official Unetwork app.";

function CopyField({ label, value, masked = false, recommended = false }: { label: string; value: string; masked?: boolean; recommended?: boolean }) {
  const [revealed, setRevealed] = useState(false);
  const [copied, setCopied] = useState(false);
  const display = masked && !revealed ? "•".repeat(Math.min(24, value.length)) : value;
  const copy = async () => {
    if (!value || !navigator.clipboard) return;
    await navigator.clipboard.writeText(value);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return <div className="license-pass-copy-field">
    <div className="license-pass-copy-field-head">
      <span className="ui-label">{label}</span>
      {recommended ? <Badge variant="info">Recommended</Badge> : null}
    </div>
    <div className="license-pass-copy-row">
      <code className="license-pass-copy-value">{display}</code>
      {masked ? <Button type="button" size="sm" variant="ghost" onClick={() => setRevealed(!revealed)} aria-pressed={revealed} aria-label={revealed ? "Hide value" : "Reveal value"}>{revealed ? <EyeOff size={14} /> : <Eye size={14} />}</Button> : null}
      <Button type="button" size="sm" variant="outline" onClick={() => void copy()} disabled={!value}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy"}</Button>
    </div>
  </div>;
}

export type DispenserOnboardingProps = {
  config: LicensePassConfigData | null;
  token: string | null;
  signedIn: boolean;
  working: boolean;
  mutationBlocked: boolean;
  onCreate: () => void;
  onGoLive: () => void;
};

export function hasWalletDispenserPass(config: LicensePassConfigData | null) {
  return Boolean(config?.passes?.some(pass => pass.scalableMode === true));
}

export function DispenserOnboardingStepCreate({ signedIn, working, mutationBlocked, walletModeEnabled, onCreate }: {
  signedIn: boolean;
  working: boolean;
  mutationBlocked: boolean;
  walletModeEnabled: boolean;
  onCreate: () => void;
}) {
  return <Card className="license-pass-panel"><CardHeader><CardTitle>Create my dispenser</CardTitle></CardHeader><CardContent className="space-y-3">
    <p className="panel-note">One paused wallet-inventory pass with your signed-in wallet defaults, a 1,000 license ceiling, and an integration token minted immediately. No site origins are required to start.</p>
    {!signedIn ? <p className="state-callout" role="status">Sign in with your operator wallet to create a dispenser.</p> : null}
    {walletModeEnabled === false ? <p className="state-callout" role="status">Wallet inventory dispensers are not enabled on this deployment.</p> : null}
    <Button size="default" onClick={onCreate} disabled={!signedIn || walletModeEnabled !== true || mutationBlocked || working}>
      {working ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}
      Create my dispenser
    </Button>
  </CardContent></Card>;
}

export function DispenserOnboardingStepLive({ config, token, mutationBlocked, working, onGoLive, issuingPaused = false }: DispenserOnboardingProps & { issuingPaused?: boolean }) {
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const widget = config?.widget;
  const prefix = widget?.hostedRequestPathPrefix ?? "/api/public/license-pass/hosted/";
  const hostedUrl = token && origin ? `${origin}${prefix}${token}` : "";
  const embedSnippet = token && origin
    ? `<div data-nodehub-license-pass data-token="${token}" data-theme="dark"></div>\n<script src="${origin}/widget.js" async></script>`
    : "";
  const docsUrl = origin ? `${origin}/docs/license-pass.md` : "";
  const envBlock = useMemo(() => {
    if (!origin || !token) return "";
    return `NODEHUB_API_URL=${origin}\nNODEHUB_LICENSE_PASS_TOKEN=${token}`;
  }, [origin, token]);
  const agentPrompt = useMemo(() => {
    if (!origin || !token || !hostedUrl || !embedSnippet || !docsUrl) return "";
    return buildLicensePassAgentPrompt({ apiOrigin: origin, token, hostedUrl, embedSnippet, docsUrl });
  }, [origin, token, hostedUrl, embedSnippet, docsUrl]);
  const [promptCopied, setPromptCopied] = useState(false);
  const [promptError, setPromptError] = useState("");
  const syntheticDemoToken = token?.startsWith("demo-fake-not-a-real-secret-") === true;
  const liveBlocked = mutationBlocked || working || !widget || widget.scalableMode !== true || widget.explicitOptIn !== true || config?.walletModeEnabled !== true
    || (issuingPaused && widget.state !== "open");
  const gateNote = config?.writeGate && !config.writeGate.enabled
    ? "Issuing stays disabled until provider write gates and deployment switches are reviewed. You can still copy integration details and pause or resume the pass."
    : null;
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
  return <Card className="license-pass-panel"><CardHeader className="license-pass-panel-header">
    <div><CardTitle>Copy and go live</CardTitle><p className="panel-note mt-1">Hand the dispenser to your site, or to the coding agent that will add it. Turn the pass on only when you are ready.</p></div>
    <Badge variant={widget?.state === "open" ? "success" : "muted"}>{widget?.state === "open" ? "Live" : "Paused"}</Badge>
  </CardHeader><CardContent className="space-y-4">
    {!token && widget?.hasToken ? <p className="state-callout" role="status">Integration credentials are hidden after you leave this page. Open Advanced settings, paste your saved token, and choose Bind existing token to copy env vars and links again without rotating.</p> : null}
    {agentPrompt ? <div className="license-pass-agent-handoff">
      <p className="panel-note">Paste this into your AI agent and it'll add the license dispenser to your site.</p>
      <div className="license-pass-agent-actions">
        <Button type="button" className="license-pass-agent-copy" onClick={() => void copyPrompt()}><Clipboard size={16} aria-hidden="true" />{promptCopied ? "Copied" : "Copy for your AI agent"}</Button>
        <Button type="button" variant="outline" onClick={downloadPrompt}><Download size={16} aria-hidden="true" />Download as .md</Button>
        <a className="license-pass-agent-docs" href={docsUrl}>Integration reference</a>
      </div>
      {promptError ? <p role="alert" className="text-xs text-[var(--danger)]">{promptError}</p> : null}
      <p className="panel-note">The copied prompt includes this dispenser&apos;s token and tells the agent to store it as a secret. The value stays masked here.</p>
      {syntheticDemoToken ? <p className="state-callout" role="status">This is a synthetic demo token. It is not a live dispenser credential and cannot issue a lease.</p> : null}
    </div> : null}
    {envBlock || embedSnippet || hostedUrl ? <details className="license-pass-copy-details">
      <summary>Server environment, HTML embed, and hosted page</summary>
      {envBlock ? <CopyField label="Server environment" value={envBlock} masked recommended /> : null}
      {embedSnippet ? <CopyField label="HTML embed" value={embedSnippet} /> : null}
      {hostedUrl ? <CopyField label="Hosted request page" value={hostedUrl} /> : null}
    </details> : null}
    <div className="license-pass-config-actions">
      <Button size="sm" onClick={onGoLive} disabled={liveBlocked || !widget?.hasToken}>{widget?.state === "open" ? "Pause pass" : "Go live"}</Button>
    </div>
    {gateNote ? <p className="state-callout license-pass-gate-note" role="status">{gateNote}</p> : null}
  </CardContent></Card>;
}

export { DEFAULT_VISITOR_TERMS };
