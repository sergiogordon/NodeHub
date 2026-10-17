import { LoaderCircle, RefreshCw, RotateCcw, Save, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BffClientError, getAccountStatus, saveAccountSettings, type AccountLeaseSettings, type AccountStatus, type WalletSettings } from "../lib/bff-client";
import { DEFAULT_ACCENT } from "../lib/theme";
import { AccentColorSettings } from "./accent-color-settings";
import { IntegrationTokensSettings } from "./integration-tokens-settings";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type SettingsDraft = { share: number; duration: number; minUptime: number; marketplace: boolean };
function draftFromSettings(settings: WalletSettings): SettingsDraft | null {
  const share = settings?.licenseLeaseDefaultSharePercentage, duration = settings?.licenseLeaseDefaultDurationMonths, minUptime = settings?.licenseLeaseDefaultMinUptimePercentage;
  if (typeof share !== "number" || !Number.isInteger(share) || share < 0 || share > 100 || typeof duration !== "number" || !Number.isInteger(duration) || duration < 1 || duration > 12 || typeof minUptime !== "number" || !Number.isInteger(minUptime) || minUptime < 0 || minUptime > 100 || typeof settings?.licenseMarketplaceOn !== "boolean") return null;
  return { share, duration, minUptime, marketplace: settings.licenseMarketplaceOn };
}
function walletFromDraft(draft: SettingsDraft): AccountLeaseSettings {
  return { licenseLeaseDefaultSharePercentage: draft.share, licenseLeaseDefaultDurationMonths: draft.duration, licenseLeaseDefaultMinUptimePercentage: draft.minUptime, licenseMarketplaceOn: draft.marketplace };
}
const same = (left: SettingsDraft | null, right: SettingsDraft | null) => Boolean(left && right && left.share === right.share && left.duration === right.duration && left.minUptime === right.minUptime && left.marketplace === right.marketplace);
function errorMessage(cause: unknown) {
  if (cause instanceof BffClientError) return ({
    ACCOUNT_SETTINGS_CHANGED_SINCE_REVIEW: "Your account preferences changed after this review. Refresh preferences, then review your draft again.",
    ACCOUNT_SETTINGS_IN_PROGRESS: "Another preference save is in progress. Refresh preferences before trying again.",
    ACCOUNT_SETTINGS_UNAVAILABLE: "Unetwork did not return complete preferences. Refresh before saving.",
    LIVE_MUTATION_NOT_ACCEPTED: "Preference saving is not enabled on this deployment.",
    SIGN_IN_REQUIRED: "Sign in again to save account preferences.",
    UPSTREAM_SUBJECT_MISMATCH: "The account settings could not be matched to your wallet. Sign in again.",
  } as Record<string, string>)[cause.code] ?? "The save could not be confirmed. Refresh preferences to check the current account values before trying again.";
  return "The save could not be confirmed. Refresh preferences before trying again.";
}

export function SettingsWorkspace({ data, missing, accent = DEFAULT_ACCENT, demo = false, onAccentColorChange = () => {}, onAccentColorReset = () => {}, onSaved = () => {}, onUnauthorized = () => {} }: { data: AccountStatus; missing: string[]; accent?: string; demo?: boolean; onAccentColorChange?: (value: string) => void; onAccentColorReset?: () => void; onSaved?: () => void; onUnauthorized?: () => void }) {
  const wallet = data.wallet;
  const [observedWallet, setObservedWallet] = useState(wallet);
  const current = useMemo(() => draftFromSettings(observedWallet), [observedWallet?.licenseLeaseDefaultSharePercentage, observedWallet?.licenseLeaseDefaultDurationMonths, observedWallet?.licenseLeaseDefaultMinUptimePercentage, observedWallet?.licenseMarketplaceOn]);
  const [draft, setDraft] = useState<SettingsDraft | null>(current);
  const [reviewOpen, setReviewOpen] = useState(false), [busy, setBusy] = useState(false), [requiresRefresh, setRequiresRefresh] = useState(false);
  const [notice, setNotice] = useState<string | null>(null), [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false), request = useRef<AbortController | null>(null);
  const dirty = Boolean(current && draft && !same(current, draft));
  // Track operator edits against the values they saw, before a fresh read
  // changes the baseline. A new baseline alone must not create a dirty draft.
  const dirtyRef = useRef(false);
  const writable = data.source === "upstream" && data.leasePreferencesWritable === true;

  useEffect(() => { setObservedWallet(wallet); }, [wallet?.licenseLeaseDefaultSharePercentage, wallet?.licenseLeaseDefaultDurationMonths, wallet?.licenseLeaseDefaultMinUptimePercentage, wallet?.licenseMarketplaceOn]);
  useEffect(() => { setDraft(previous => { if (dirtyRef.current && current && !same(current, previous)) return previous; dirtyRef.current = false; return current; }); setReviewOpen(false); }, [current]);
  useEffect(() => () => { request.current?.abort(); }, []);
  function edit(update: Partial<SettingsDraft>) { setDraft(previous => { const next = previous ? { ...previous, ...update } : previous; dirtyRef.current = !same(current, next); return next; }); setReviewOpen(false); setNotice(null); setError(null); }
  async function refreshPreferences() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null);
    const controller = new AbortController(); request.current = controller;
    try {
      const result = await getAccountStatus(undefined, controller.signal);
      if (result.data?.source !== "upstream" || result.sources.some(source => source.id === "wallet.settings" && source.state !== "ok") || !draftFromSettings(result.data.wallet)) throw new BffClientError("ACCOUNT_SETTINGS_UNAVAILABLE", 503);
      if (controller.signal.aborted) return;
      setObservedWallet(result.data.wallet); setRequiresRefresh(false); setReviewOpen(false);
      setNotice("Current account preferences refreshed. Review any draft changes before saving."); onSaved();
    } catch (cause) { if (!controller.signal.aborted) { if (cause instanceof BffClientError && cause.status === 401) onUnauthorized(); else setError(errorMessage(cause)); } }
    finally { busyRef.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  async function save() {
    if (busyRef.current || !writable || !dirty || !current || !draft || !reviewOpen || requiresRefresh) return;
    busyRef.current = true; setBusy(true); setError(null); setNotice(null);
    const controller = new AbortController(); request.current = controller;
    try {
      const result = await saveAccountSettings(walletFromDraft(current), walletFromDraft(draft), controller.signal);
      if (controller.signal.aborted) return;
      setReviewOpen(false);
      if (result.state === "verified") {
        dirtyRef.current = false; setObservedWallet(result.wallet); setDraft(draftFromSettings(result.wallet));
        setNotice("Lease preferences saved and verified on your Unetwork account."); onSaved();
      } else {
        setRequiresRefresh(true); setError("Unetwork did not confirm the requested values. The save may have reached your account. Refresh preferences before making another change.");
      }
    } catch (cause) { if (!controller.signal.aborted) { if (cause instanceof BffClientError && cause.status === 401) onUnauthorized(); else { setError(errorMessage(cause)); setRequiresRefresh(true); setReviewOpen(false); } } }
    finally { busyRef.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  return <div className="space-y-5">
    <AccentColorSettings value={accent} onChange={onAccentColorChange} onReset={onAccentColorReset} />
    <IntegrationTokensSettings demo={demo} onUnauthorized={onUnauthorized} />
    <Card className="settings-workspace">
      <CardHeader className="settings-workspace-header">
        <div><div className="flex flex-wrap items-center gap-2"><CardTitle>Lease preferences</CardTitle><Badge variant="muted">Account defaults</Badge></div><p className="panel-note mt-1">Set the account defaults used for new leases. Review the changes, then save them to your Unetwork account.</p></div>
        <SlidersHorizontal size={18} className="text-[var(--text-subtle)]" aria-hidden="true" />
      </CardHeader>
      <CardContent>
        {error && <p className="state-callout mb-4 p-4 text-sm" role="alert">{error}</p>}
        {notice && <p className="state-callout mb-4 p-4 text-sm" role="status">{notice}</p>}
        {!current ? <div className="state-callout p-4 text-sm"><strong>Lease preferences are temporarily unavailable.</strong><p className="mt-1 text-[var(--text-muted)]">Unetwork did not return all four valid preferences. Refresh to load the account values.</p></div> : <div className="settings-workspace-grid">
          <div className="settings-current-panel">
            <div className="mb-3 flex items-center justify-between gap-3"><div><p className="metric-label">Current values</p><p className="panel-note mt-1">Observed from the authenticated account</p></div><Badge variant="success">{writable ? "Account values" : "Read-only source"}</Badge></div>
            <dl className="settings-facts">{([
              ["Owner share (UNO)", `${current.share}%`], ["Default duration", `${current.duration} months`], ["Minimum uptime", `${current.minUptime}%`], ["Marketplace", current.marketplace ? "Enabled" : "Disabled"],
            ] as Array<[string, string]>).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          </div>
          {draft && <div className="settings-editor-panel">
            <div className="mb-3 flex items-center justify-between gap-3"><div><p className="metric-label">Edit preferences</p><p className="panel-note mt-1">{writable ? "Changes are saved after your review" : data.source === "synthetic-fixture" ? "Connect your Unetwork account to save preferences" : "Saving is not enabled on this deployment"}</p></div><Badge variant={dirty ? "warning" : "muted"}>{dirty ? "Unsaved changes" : "No changes"}</Badge></div>
            <fieldset className="settings-preference-form" disabled={busy || requiresRefresh || !writable}><legend className="sr-only">Account lease preferences</legend>
              <label className="settings-range-row"><span><strong>Owner share (UNO)</strong><small>Operator (ULO) receives {100 - draft.share}%</small></span><output>{draft.share}%</output><input aria-label="Default owner share percentage" type="range" min="0" max="100" step="1" value={draft.share} onChange={event => edit({ share: Number(event.target.value) })} /></label>
              <label className="settings-range-row"><span><strong>Lease duration</strong><small>Default length for new leases</small></span><output>{draft.duration} months</output><input aria-label="Default lease duration in months" type="range" min="1" max="12" step="1" value={draft.duration} onChange={event => edit({ duration: Number(event.target.value) })} /></label>
              <label className="settings-range-row"><span><strong>Minimum uptime</strong><small>Required uptime on new leases</small></span><output>{draft.minUptime}%</output><input aria-label="Default minimum uptime percentage" type="range" min="0" max="100" step="1" value={draft.minUptime} onChange={event => edit({ minUptime: Number(event.target.value) })} /></label>
              <label className="settings-toggle-row"><span><strong>Marketplace visibility</strong><small>Account default for license discovery</small></span><Switch aria-label="Default marketplace visibility" checked={draft.marketplace} onChange={event => edit({ marketplace: event.target.checked })} /></label>
            </fieldset>
            <div className="mt-4 flex flex-wrap gap-2"><Button size="sm" disabled={!dirty || !writable || busy || requiresRefresh} onClick={() => { setReviewOpen(true); setError(null); }}>Review changes</Button><Button variant="ghost" size="sm" disabled={!dirty || busy} onClick={() => { dirtyRef.current = false; setDraft(current); setReviewOpen(false); setNotice(null); }}><RotateCcw size={14} aria-hidden="true" />Discard changes</Button></div>
          </div>}
        </div>}
        {(requiresRefresh || !current || missing.includes("wallet.settings")) && data.source === "upstream" && <Button className="mt-4" variant="outline" size="sm" disabled={busy} onClick={() => void refreshPreferences()}><RefreshCw size={14} aria-hidden="true" />Refresh preferences</Button>}
        {reviewOpen && current && draft && <div className="settings-review" role="region" aria-label="Review proposed lease preference changes"><div><p className="metric-label">Review before save</p><p className="panel-note mt-1">Save these four defaults to the signed-in Unetwork account. NodeHub will check the account values again after saving.</p></div>
          <div className="settings-review-grid">{([
            ["Owner share (UNO)", `${current.share}%`, `${draft.share}%`], ["Lease duration", `${current.duration} months`, `${draft.duration} months`], ["Minimum uptime", `${current.minUptime}%`, `${draft.minUptime}%`], ["Marketplace", current.marketplace ? "Enabled" : "Disabled", draft.marketplace ? "Enabled" : "Disabled"],
          ] as Array<[string, string, string]>).map(([label, before, after]) => <div className="settings-review-cell" key={label}><span>{label}</span><strong>{before} <i>→</i> {after}</strong></div>)}</div>
          <div className="flex flex-wrap items-center gap-2"><Button size="sm" disabled={busy} onClick={() => void save()}>{busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <Save size={14} aria-hidden="true" />}{busy ? "Saving and verifying…" : "Save lease preferences"}</Button><Button variant="ghost" size="sm" disabled={busy} onClick={() => setReviewOpen(false)}>Keep editing</Button></div>
        </div>}
      </CardContent>
    </Card>
  </div>;
}
