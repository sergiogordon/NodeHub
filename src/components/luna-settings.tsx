import { useEffect, useRef, useState, type FormEvent } from "react";
import { LicenseMessagingError } from "../lib/bff-client";
import { lunaSettingsError, requestLunaSettings, type LunaCommand, type LunaSettings as Settings } from "../lib/luna-settings";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import { Badge } from "./ui/badge";
import { useSettingsDirty } from "../lib/settings-navigation";

const noop = () => {};
export function LunaSettings({ demo = false, onUnauthorized = noop }: { demo?: boolean; onUnauthorized?: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(!demo), [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [dataConsent, setDataConsent] = useState(false), [budgetConsent, setBudgetConsent] = useState(false);
  const [keyDirty, setKeyDirty] = useState(false);
  useSettingsDirty(keyDirty || dataConsent || budgetConsent, busy);
  const [confirmDeletion, setConfirmDeletion] = useState(false);
  const keyInput = useRef<HTMLInputElement>(null), active = useRef<AbortController | null>(null);
  function handleError(cause: unknown) {
    setError(lunaSettingsError(cause));
    if (cause instanceof LicenseMessagingError && cause.status === 401) { setSettings(null); onUnauthorized(); }
  }
  useEffect(() => {
    if (demo) return;
    const controller = new AbortController(); active.current = controller;
    void requestLunaSettings(undefined, controller.signal).then(value => { if (!controller.signal.aborted) setSettings(value); })
      .catch(cause => { if (!controller.signal.aborted) { setError(lunaSettingsError(cause)); if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); active.current?.abort(); if (keyInput.current) keyInput.current.value = ""; };
  }, [demo, onUnauthorized]);
  // Accepted route changes clear credentials even if rapid back/forward
  // changes are batched before React commits an unmount.
  useEffect(() => {
    const clearOnLeave = (event: HashChangeEvent) => {
      if (new URL(event.newURL).hash.split("?")[0] === "#/settings/suggested-replies") return;
      if (keyInput.current) keyInput.current.value = "";
      setKeyDirty(false); setDataConsent(false); setBudgetConsent(false);
    };
    window.addEventListener("hashchange", clearOnLeave);
    return () => window.removeEventListener("hashchange", clearOnLeave);
  }, []);
  async function perform(command?: LunaCommand) {
    if (busy || demo) return;
    active.current?.abort(); const controller = new AbortController(); active.current = controller;
    setBusy(true); setError(null); setNotice(null); setConfirmDeletion(false);
    try {
      const value = await requestLunaSettings(command, controller.signal);
      if (controller.signal.aborted) return;
      setSettings(value); setDataConsent(false); setBudgetConsent(false);
      setNotice(command?.action === "save_key" ? "Key encrypted and model access verified. Review the terms below to enable AI suggested replies."
        : command?.action === "enable" ? "AI suggested replies enabled for this account. Open Messages and select Suggest reply; every draft requires your review."
          : command?.action === "delete_key" ? "Stored key deleted and AI suggested replies disabled. Pilot reservations are retained."
            : command?.action === "disable" ? "AI suggested replies disabled. In-flight drafts cannot continue with this key." : "Settings refreshed.");
    } catch (cause) { if (!controller.signal.aborted) handleError(cause); }
    finally { if (!controller.signal.aborted) { setBusy(false); setLoading(false); } }
  }
  function saveKey(event: FormEvent) {
    event.preventDefault();
    if (!settings || !keyInput.current) return;
    const apiKey = keyInput.current.value.trim();
    // The secret lives only in this input and the HTTPS submission, never React
    // state, browser storage, URLs, notices, analytics or a returned response.
    keyInput.current.value = ""; setKeyDirty(false);
    void perform({ action: "save_key", revision: settings.revision, apiKey });
  }
  return <Card id="luna-settings"><CardHeader><div className="flex flex-wrap items-center gap-2"><CardTitle>AI suggested replies</CardTitle><Badge variant={settings?.enabled ? "success" : "muted"}>{settings ? settings.enabled ? "Enabled" : "Disabled" : demo ? "Demo" : loading ? "Checking" : "Unavailable"}</Badge></div>
    <p className="panel-note mt-1">Use your own OpenAI key for conversation-aware drafts and a separate tone review. You review and edit every reply.</p></CardHeader><CardContent className="space-y-4">
    {demo ? <p className="state-callout p-4 text-sm">AI suggested replies setup is available after connecting your own account. Demo replies use synthetic fixtures.</p> : <>
      {loading && <p role="status">Loading AI suggested replies settings…</p>}
      {error && <p role="alert" className="state-callout p-3 text-sm">{error}</p>}
      {notice && <p role="status" className="state-callout p-3 text-sm">{notice}</p>}
      <div className="flex flex-wrap items-center gap-3"><p className="panel-note">{settings ? `${settings.keyConfigured ? "Key configured · model access checked" : "No OpenAI key configured"} · ${settings.remainingRuns} of ${settings.terms.maxRuns} reply reservations remaining` : "Account settings are required before saving a key."}</p><Button variant="outline" size="sm" disabled={busy || loading} onClick={() => void perform()}>Refresh settings</Button></div>
      {settings && <>
        <p className="panel-note">OpenAI receives selected conversation and license context for drafts. You review every reply. Each attempt consumes a cumulative reservation, including errors and interruptions.</p>
        <form onSubmit={saveKey} className="space-y-2"><label className="block text-sm font-medium" htmlFor="luna-openai-key">{settings.keyConfigured ? "Replace OpenAI API key" : "OpenAI API key"}</label>
          <Input ref={keyInput} className="w-full max-w-xl" id="luna-openai-key" name="luna-openai-key" type="password" onChange={event => setKeyDirty(Boolean(event.target.value))} autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={503} required disabled={busy} aria-describedby="luna-key-help" />
          <p id="luna-key-help" className="panel-note">Encrypted on NodeHub’s server and never returned to your browser. Saving checks model access without customer data. Replacing the key disables AI suggested replies until you accept the terms again. Never send your key in chat.</p>
          <Button type="submit" disabled={busy}>Save and verify key</Button></form>
        <details className="state-callout p-4 text-sm"><summary className="cursor-pointer font-medium">Data shared with OpenAI and pilot spending terms</summary><div className="mt-3 space-y-3">
          <p>For each requested draft and tone review, NodeHub sends the selected customer/operator conversation from the last 48 hours (up to 100 messages), your draft guidance, the current support policy, and selected owned-license online, provider-flag and lease facts. Available daily license uptime, UNO license reward aggregates and recorded task categories may be included. These are not verified ULO account earnings or open task inventory.</p>
          <p>Owner KYC and withdrawal values stay in NodeHub and are not sent to OpenAI. Cross-conversation support examples are not retrieved. Known identifiers, recognized secrets, contact details and URLs are redacted, but residual free text can still contain personal information. You must be authorized to share this conversation with OpenAI for reply drafting and tone review.</p>
          <p>Requests use OpenAI’s Responses API with store=false. This does not guarantee zero retention. Confirm that your OpenAI project’s data retention, region and processing terms are appropriate before enabling.</p>
          <p>This account has {settings.terms.maxRuns} cumulative reservations, each reserving US$0.10 against a US${settings.terms.totalReservationUsd} total envelope. {settings.terms.maxRuns === 50 ? "The $5 total includes the original $1 allowance. " : ""}There is no automatic refill. Errors, interrupted attempts and no-reply results consume reservations; disabling, changing keys, dates and restarts do not reset them. Each run allows at most two generations and two token-count requests, with 128,000 input and 2,200 output tokens per generation (including reasoning). Standard rates checked October 2, 2026: input $0.10, cached input $0.01, cache write $0.125 and output $0.50 per million tokens. A conservative allowance includes token-count inputs and a 10% regional premium; fast processing is disabled. Pricing must be reviewed again by November 1, 2026.</p>
          <p>Model access verification does not confirm billing balance or Responses permissions. This is a NodeHub reservation limit, not an OpenAI account-wide billing cap. Taxes and other project usage are excluded; confirm your project uses these Standard rates and set its own spending controls. <a className="underline" href="https://developers.openai.com/api/docs/models/gpt-6-luna" target="_blank" rel="noreferrer">OpenAI model pricing</a>.</p>
          <p>AI suggested replies create editable drafts only. Existing sensitive-topic, ownership, session and conversation protections remain. Provider flags require human review. Sending still requires the existing reviewed-send confirmation and provider delivery eligibility.</p>
        </div></details>
        {settings.enabled ? <Button variant="outline" disabled={busy} onClick={() => void perform({ action: "disable", revision: settings.revision })}>Disable AI suggested replies</Button> : <fieldset disabled={busy || !settings.keyConfigured || !settings.pricingCurrent || settings.remainingRuns === 0} className="space-y-3"><legend className="sr-only">Enable AI suggested replies consent</legend>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={dataConsent} onChange={event => setDataConsent(event.target.checked)} /><span>I authorize sharing the listed last-48-hours conversation and selected license data with OpenAI for draft and tone review, and accept the residual free-text and retention limits.</span></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={budgetConsent} onChange={event => setBudgetConsent(event.target.checked)} /><span>I approve {settings.terms.maxRuns} cumulative runs within the US${settings.terms.totalReservationUsd} reservation envelope, confirm Standard project rates, and understand the billing exclusions and consumed-reservation rules.</span></label>
          <Button disabled={!dataConsent || !budgetConsent || busy} onClick={() => void perform({ action: "enable", revision: settings.revision, termsVersion: settings.terms.version, dataConsent: true, budgetConsent: true })}>Enable AI suggested replies</Button>
        </fieldset>}
        {!settings.pricingCurrent && <p role="status">AI suggested replies are paused pending a pricing review.</p>}
        {settings.remainingRuns === 0 && <p role="status">The reply allowance is exhausted. More runs require a new reviewed budget.</p>}
        {settings.keyConfigured && (confirmDeletion ? <div role="group" aria-labelledby="luna-delete-title" className="state-callout p-4 space-y-3">
          <p id="luna-delete-title" className="text-sm font-medium">Delete the stored OpenAI key?</p>
          <p className="panel-note">This removes the encrypted key and disables AI suggested replies. To use AI suggested replies again, you must re-enter a key and accept the terms. Pilot reservations remain used.</p>
          <div className="flex flex-wrap gap-2"><Button variant="outline" disabled={busy} onClick={() => setConfirmDeletion(false)}>Cancel deletion</Button><Button disabled={busy} onClick={() => void perform({ action: "delete_key", revision: settings.revision })}>Confirm delete stored key</Button></div>
        </div> : <Button variant="ghost" disabled={busy} onClick={() => setConfirmDeletion(true)}>Delete stored key and disable AI suggested replies</Button>)}
      </>}
    </>}
  </CardContent></Card>;
}
