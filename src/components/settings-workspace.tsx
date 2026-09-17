import { RotateCcw, SlidersHorizontal } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { AccountStatus, WalletSettings } from "../lib/bff-client";
import { DEFAULT_ACCENT } from "../lib/theme";
import { AccentColorSettings } from "./accent-color-settings";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Switch } from "./ui/switch";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type SettingsDraft = {
  share: number;
  duration: number;
  minUptime: number;
  marketplace: boolean;
};

function draftFromSettings(settings: WalletSettings): SettingsDraft | null {
  if (!settings || typeof settings.licenseLeaseDefaultSharePercentage !== "number" || typeof settings.licenseLeaseDefaultDurationMonths !== "number" || typeof settings.licenseLeaseDefaultMinUptimePercentage !== "number" || typeof settings.licenseMarketplaceOn !== "boolean") return null;
  return {
    share: settings.licenseLeaseDefaultSharePercentage,
    duration: settings.licenseLeaseDefaultDurationMonths,
    minUptime: settings.licenseLeaseDefaultMinUptimePercentage,
    marketplace: settings.licenseMarketplaceOn,
  };
}

function valueLabel(value: number | boolean | undefined, suffix = "") {
  if (typeof value === "boolean") return value ? "Enabled" : "Disabled";
  return typeof value === "number" && Number.isFinite(value) ? `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })}${suffix}` : "—";
}

function settingRows(settings: WalletSettings): Array<[string, string]> {
  return [
    ["Default share", valueLabel(settings?.licenseLeaseDefaultSharePercentage, "%")],
    ["Default duration", valueLabel(settings?.licenseLeaseDefaultDurationMonths, " months")],
    ["Minimum uptime", valueLabel(settings?.licenseLeaseDefaultMinUptimePercentage, "%")],
    ["Marketplace", valueLabel(settings?.licenseMarketplaceOn)],
  ];
}

export function SettingsWorkspace({ data, missing, accent = DEFAULT_ACCENT, onAccentColorChange = () => {}, onAccentColorReset = () => {} }: { data: AccountStatus; missing: string[]; accent?: string; onAccentColorChange?: (value: string) => void; onAccentColorReset?: () => void }) {
  // Account envelopes can be reconstructed on each refresh/render. Depend on
  // the returned preference values instead of the wrapper object so the draft
  // reset effect only runs when an actual setting changes.
  const wallet = data.wallet;
  const current = useMemo(() => draftFromSettings(wallet), [wallet?.licenseLeaseDefaultSharePercentage, wallet?.licenseLeaseDefaultDurationMonths, wallet?.licenseLeaseDefaultMinUptimePercentage, wallet?.licenseMarketplaceOn]);
  const [draft, setDraft] = useState<SettingsDraft | null>(current);
  const [reviewOpen, setReviewOpen] = useState(false);
  const hasSettings = current !== null;
  const dirty = Boolean(current && draft && (current.share !== draft.share || current.duration !== draft.duration || current.minUptime !== draft.minUptime || current.marketplace !== draft.marketplace));
  const unavailable = missing.includes("wallet.settings") || !data.wallet;

  useEffect(() => {
    setDraft(current);
    setReviewOpen(false);
  }, [current]);

  const resetDraft = () => {
    setDraft(current);
    setReviewOpen(false);
  };

  return <div className="space-y-5">
    <AccentColorSettings value={accent} onChange={onAccentColorChange} onReset={onAccentColorReset} />
    <Card className="settings-workspace">
      <CardHeader className="settings-workspace-header">
        <div>
          <div className="flex flex-wrap items-center gap-2"><CardTitle>Lease preferences</CardTitle><Badge variant="muted">Account defaults</Badge></div>
          <p className="panel-note mt-1">These defaults apply to new leases. Saving account defaults is not available yet; the optional draft below is a local preview only.</p>
        </div>
        <SlidersHorizontal size={18} className="text-[var(--text-subtle)]" aria-hidden="true" />
      </CardHeader>
      <CardContent>
        {unavailable ? <div className="state-callout p-4 text-sm"><strong>Lease preferences are temporarily unavailable.</strong><p className="mt-1 text-[var(--text-muted)]">NodeHub will not create a draft from missing provider values. Refresh after the account settings source becomes available.</p></div> : <div className="settings-workspace-grid">
          <div className="settings-current-panel">
            <div className="mb-3 flex items-center justify-between gap-3"><div><p className="metric-label">Current values</p><p className="panel-note mt-1">Observed from the authenticated account</p></div><Badge variant="success">Read-only source</Badge></div>
            <dl className="settings-facts">{settingRows(data.wallet).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          </div>
          {hasSettings && draft ? <details className="settings-editor-panel self-start"><summary className="cursor-pointer text-sm font-medium">Preview changes · saving unavailable</summary><div className="mt-4">
            <div className="mb-3 flex items-center justify-between gap-3"><div><p className="metric-label">Draft changes</p><p className="panel-note mt-1">Local review only · nothing is sent</p></div>{dirty ? <Badge variant="warning">Unsaved draft</Badge> : <Badge variant="muted">No changes</Badge>}</div>
            <fieldset className="settings-preference-form"><legend className="sr-only">Draft lease preference changes</legend>
              <label className="settings-range-row"><span><strong>Default share</strong><small>Reward share on new leases</small></span><output>{draft.share.toFixed(0)}%</output><input aria-label="Draft default share percentage" type="range" min="0" max="100" step="1" value={draft.share} onChange={event => { setDraft({ ...draft, share: Number(event.target.value) }); setReviewOpen(false); }} /></label>
              <label className="settings-range-row"><span><strong>Lease duration</strong><small>Default length for new leases</small></span><output>{draft.duration.toFixed(0)} months</output><input aria-label="Draft lease duration in months" type="range" min="1" max="12" step="1" value={draft.duration} onChange={event => { setDraft({ ...draft, duration: Number(event.target.value) }); setReviewOpen(false); }} /></label>
              <label className="settings-range-row"><span><strong>Minimum uptime</strong><small>Required uptime on new leases</small></span><output>{draft.minUptime.toFixed(0)}%</output><input aria-label="Draft minimum uptime percentage" type="range" min="0" max="100" step="1" value={draft.minUptime} onChange={event => { setDraft({ ...draft, minUptime: Number(event.target.value) }); setReviewOpen(false); }} /></label>
              <label className="settings-toggle-row"><span><strong>Marketplace visibility</strong><small>Make licenses discoverable to operators</small></span><Switch aria-label="Draft marketplace visibility" checked={draft.marketplace} onChange={event => { setDraft({ ...draft, marketplace: event.target.checked }); setReviewOpen(false); }} /></label>
            </fieldset>
            <div className="mt-4 flex flex-wrap gap-2"><Button variant="outline" size="sm" disabled={!dirty} onClick={() => setReviewOpen(true)}>Review proposed changes</Button><Button variant="ghost" size="sm" disabled={!dirty} onClick={resetDraft}><RotateCcw size={14} aria-hidden="true" />Reset</Button></div>
          </div></details> : <div className="state-callout p-4 text-sm"><strong>Draft controls are unavailable.</strong><p className="mt-1 text-[var(--text-muted)]">The provider returned only part of the preference object, so NodeHub is keeping this workspace read-only.</p></div>}
        </div>}
        {reviewOpen && current && draft && <div className="settings-review" role="region" aria-label="Review proposed lease preference changes"><div><p className="metric-label">Review before save</p><p className="panel-note mt-1">This is a local diff. Final saving stays disabled until authorization, request semantics, and post-write readback are verified.</p></div><div className="settings-review-grid"><div className="settings-review-cell"><span>Default share</span><strong>{current.share.toFixed(0)}% <i>→</i> {draft.share.toFixed(0)}%</strong></div><div className="settings-review-cell"><span>Lease duration</span><strong>{current.duration.toFixed(0)} months <i>→</i> {draft.duration.toFixed(0)} months</strong></div><div className="settings-review-cell"><span>Minimum uptime</span><strong>{current.minUptime.toFixed(0)}% <i>→</i> {draft.minUptime.toFixed(0)}%</strong></div><div className="settings-review-cell"><span>Marketplace</span><strong>{current.marketplace ? "Enabled" : "Disabled"} <i>→</i> {draft.marketplace ? "Enabled" : "Disabled"}</strong></div></div><div className="flex flex-wrap items-center gap-2"><p role="note" className="text-xs text-[var(--text-muted)]">Saving unavailable until provider authorization and post-write readback are verified.</p><Button variant="ghost" size="sm" onClick={() => setReviewOpen(false)}>Close review</Button></div></div>}
      </CardContent>
    </Card>
    <Card className="table-panel"><CardHeader><CardTitle>Preference guardrails</CardTitle><p className="panel-note mt-1">What NodeHub can safely tell you about this settings surface today.</p></CardHeader><CardContent><div className="settings-guardrail-grid"><div><strong>Account scoped</strong><span>Drafts are kept in this browser and are not treated as upstream state.</span></div><div><strong>Existing leases protected</strong><span>Changing defaults would not rewrite active lease terms.</span></div><div><strong>Provider writes gated</strong><span>Save remains unavailable until a verified response and fresh readback exist.</span></div></div></CardContent></Card>
  </div>;
}
