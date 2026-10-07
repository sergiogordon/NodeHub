import { useEffect, useRef, useState, type FormEvent } from 'react';
import { requestCommunity, requestCommunityAudience, communityError, type CommunityAudience, type CommunityCommand, type CommunityPolicy, type CommunityStatus } from '../lib/broadcast-community';
import { LicenseMessagingError } from '../lib/bff-client';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Badge } from './ui/badge';

const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const reason = (value: string) => value.toLowerCase().replaceAll('_',' ');
const ignoreCount = (_count: number) => {};
export function BroadcastCommunity({ onUnauthorized, onReviewCount = ignoreCount }: { onUnauthorized: () => void; onReviewCount?: (count: number) => void }) {
  const [data,setData] = useState<CommunityStatus | null>(null), [draft,setDraft] = useState<CommunityPolicy | null>(null);
  const [audience,setAudience] = useState<CommunityAudience | null>(null), [cursor,setCursor] = useState<string | null>(null);
  const [busy,setBusy] = useState(false), [error,setError] = useState<string | null>(null), [notice,setNotice] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null), locked = useRef(false);
  useEffect(() => { if (data) onReviewCount(data.unreadReviews); },[data?.unreadReviews,onReviewCount]);
  useEffect(() => {
    const controller = new AbortController(); active.current = controller;
    void requestCommunity(undefined,controller.signal).then(value => { if (!controller.signal.aborted && 'policy' in value) { setData(value);setDraft(value.policy); } })
      .catch(cause => { if (!controller.signal.aborted) { setError(communityError(cause)); if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } });
    return () => { controller.abort();active.current?.abort(); };
  },[onUnauthorized]);
  async function perform(command?: CommunityCommand) {
    if (locked.current) return;
    locked.current = true;setBusy(true);setError(null);setNotice(null);
    active.current?.abort(); const controller = new AbortController();active.current = controller;
    try {
      const result = await requestCommunity(command,controller.signal);
      const value = 'policy' in result ? result : await requestCommunity(undefined,controller.signal);
      if (controller.signal.aborted || !('policy' in value)) return;
      setData(value);setDraft(value.policy);
      setNotice(command?.action === 'review' ? command.decision === 'approve' ? 'QA review recorded. Delivery remains disabled.' : 'Preview rejected. Nothing was sent.'
        : command?.action === 'contact' ? 'Recipient protections saved immediately.' : command?.action === 'settings' ? 'Community controls saved for this account.'
          : command?.action === 'preview' ? 'Preview checked. Inspect the reason below; nothing was sent.' : 'Community reviews refreshed.');
    } catch (cause) { if (!controller.signal.aborted) { setError(communityError(cause)); if (cause instanceof LicenseMessagingError && cause.status === 401) { setData(null);onUnauthorized(); } } }
    finally { locked.current = false;if (!controller.signal.aborted) setBusy(false); }
  }
  async function loadAudience(next: string | null) {
    if (locked.current) return;
    locked.current = true;setBusy(true);setError(null);
    active.current?.abort();const controller = new AbortController();active.current = controller;
    try { const value = await requestCommunityAudience(next,controller.signal);if (!controller.signal.aborted) { setAudience(value);setCursor(next); } }
    catch (cause) { if (!controller.signal.aborted) { setError(communityError(cause));if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } }
    finally { locked.current = false;if (!controller.signal.aborted) setBusy(false); }
  }
  function save(event: FormEvent) { event.preventDefault();if (data && draft) void perform({action:'settings',revision:data.revision,policy:draft}); }
  const edit = (patch: Partial<CommunityPolicy>) => setDraft(value => value ? {...value,...patch} : value);
  const dirty = Boolean(data && draft && JSON.stringify(data.policy) !== JSON.stringify(draft));
  async function preparePage() {
    if (!audience || locked.current || dirty) return;
    locked.current = true;setBusy(true);setError(null);setNotice(null);
    active.current?.abort();const controller = new AbortController();active.current = controller;
    let checked = 0;
    try {
      // One bounded server invocation per recipient, using Broadcasts' audience.
      for (const recipient of audience.recipients) { await requestCommunity({action:'preview',licenseId:recipient.licenseId},controller.signal);checked++; }
      const value = await requestCommunity(undefined,controller.signal);
      if (!controller.signal.aborted && 'policy' in value) { setData(value);setDraft(value.policy);setNotice(`Checked ${checked} community opportunities. Inspect queued and suppressed reasons below; nothing was sent.`); }
    } catch (cause) { if (!controller.signal.aborted) { setError(communityError(cause));if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } }
    finally { locked.current = false;if (!controller.signal.aborted) setBusy(false); }
  }
  return <section className="community-broadcast space-y-4" aria-label="Community manager" aria-busy={busy}>
    <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-base font-semibold">Community manager</h3><p className="panel-note mt-1">Welcome and check in with your ULOs through NodeHub conversations. Every preview starts in owner review.</p></div>{data && <Badge variant="muted">{data.unreadReviews} awaiting review</Badge>}</div>
    <p className="state-callout p-3 text-sm">Delivery is disabled. Enabling community planning includes all your enrolled ULOs automatically. Each recipient is checked for recent contact, replies, support issues and stop requests.</p>
    {error && <p role="alert" className="state-callout p-3 text-sm">{error}</p>}{notice && <p role="status" className="panel-note">{notice}</p>}
    {!data && !error && <p role="status">Loading community controls…</p>}
    {data && draft && <>
      {data.killSwitch && <p role="status">Community planning is paused by the deployment kill switch.</p>}
      <details><summary className="cursor-pointer text-sm font-medium">Cadence and protections · {data.policy.enabled ? data.policy.paused ? 'Paused' : 'Enabled for all enrolled ULOs' : 'Disabled'}</summary>
        <form className="mt-4 space-y-4" onSubmit={save}><fieldset disabled={busy} className="space-y-4"><legend className="sr-only">Community controls</legend>
          <div className="flex flex-wrap gap-4 text-sm"><label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={e => edit({enabled:e.target.checked})} />Enable for all my enrolled ULOs</label><label className="flex items-center gap-2"><input type="checkbox" checked={draft.paused} onChange={e => edit({paused:e.target.checked})} />Pause community planning</label></div>
          <div className="community-fields"><label>Timezone<Input value={draft.timezone} maxLength={80} required onChange={e => edit({timezone:e.target.value})} /></label><label>Quiet hours start<Input type="time" value={draft.quietStart} required onChange={e => edit({quietStart:e.target.value})} /></label><label>Quiet hours end<Input type="time" value={draft.quietEnd} required onChange={e => edit({quietEnd:e.target.value})} /></label></div>
          <fieldset><legend className="mb-2 text-sm">Days for community check-ins</legend><div className="flex flex-wrap gap-3 text-sm">{DAYS.map((day,i) => <label key={day} className="flex items-center gap-1"><input type="checkbox" checked={draft.weekdays.includes(i)} onChange={e => edit({weekdays:e.target.checked ? [...draft.weekdays,i].sort() : draft.weekdays.filter(v => v !== i)})} />{day}</label>)}</div></fieldset>
          <div className="community-fields">{([['cadenceDays','Engaged check-in interval (days)',1,90],['followupDays','Unanswered first message (days)',1,90],['secondPauseDays','Second nonresponse pause (days)',7,365],['sharedCooldownHours','Shared contact cooldown (hours)',24,720],['perRecipientWeek','Per ULO per week',1,3],['dailyLimit','Daily review limit',1,25],['cumulativeLimit','Cumulative review limit',1,100]] as const).map(([key,label,min,max]) => <label key={key}>{label}<Input type="number" value={draft[key]} min={min} max={max} required onChange={e => edit({[key]:Number(e.target.value)})} /></label>)}</div>
          <p className="panel-note">The first unanswered message waits {draft.followupDays} days before one useful follow-up. After a second nonresponse, pause for {draft.secondPauseDays} days, then wait for a reply. Operator and support contact share the cooldown. Open issues suppress encouragement.</p>
          <details><summary className="cursor-pointer text-sm">Preview wording</summary><div className="mt-2 space-y-2">{Object.entries(data.templates).map(([key,body]) => <p key={key} className="panel-note"><strong>{reason(key)}:</strong> {body}</p>)}</div></details>
          <p className="panel-note">No paid model calls are made. These neutral help templates contain no reward promises. Approval records QA review only; future automatic delivery requires a separate bounded activation.</p>
          <Button size="sm" type="submit" disabled={busy || draft.weekdays.length === 0}>Save community controls</Button>
        </fieldset></form>
      </details>
      {dirty && <p role="status" className="panel-note">Save community controls before preparing previews. Refresh discards unsaved changes.</p>}
      <div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" disabled={busy || dirty} onClick={() => void loadAudience(null)}>Check community audience</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void perform()}>Refresh community reviews</Button></div>
      {audience && <section className="space-y-3" aria-label="Community audience page"><p role="status" className="panel-note">Checked {audience.checked} licenses on this page of {audience.total} bound, leased licenses. {audience.unresolved} unresolved. Eligibility is checked again for each preview.</p>
        <Button size="sm" disabled={busy || dirty || !audience.recipients.length} onClick={() => void preparePage()}>Prepare this community page</Button>
        <ul className="community-review-list">{audience.recipients.map(r => <li key={r.licenseId}><div><strong>{r.alias ?? 'Unnamed license'}</strong><p className="panel-note break-all">{r.licenseId}</p></div><Button size="sm" variant="outline" disabled={busy || dirty} onClick={() => void perform({action:'preview',licenseId:r.licenseId})}>Check and preview</Button></li>)}{audience.excluded.map(r => <li key={r.licenseId}><span>{r.alias ?? 'Unnamed license'}</span><span className="panel-note">{reason(r.reason)}</span></li>)}</ul>
        <div className="flex flex-wrap gap-2">{cursor && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void loadAudience(null)}>First page</Button>}{audience.nextCursor && <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadAudience(audience.nextCursor)}>Check next page</Button>}</div>
      </section>}
      <section aria-label="Community review queue" className="space-y-3"><h4 className="text-sm font-medium">Review queue and recent checks</h4><p className="panel-note">Shows up to 50 checks, with pending reviews first. Reviews expire after 24 hours. Refresh after reviewing to see the next pending items.</p>{data.jobs.length === 0 ? <p className="panel-note">No previews yet. Check the community audience to review useful opportunities.</p> : <ul className="community-review-list">{data.jobs.map(j => <li key={j.jobId} className="community-review-item"><div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><strong>{j.alias ?? j.licenseId ?? 'Retained review'}</strong><Badge variant={j.state === 'review' ? 'warning' : 'muted'}>{j.state === 'review' ? 'Awaiting review' : reason(j.state)}</Badge></div><p className="panel-note">{reason(j.reason)}{j.nextEligibleAt ? ` · Recheck after ${new Date(j.nextEligibleAt).toLocaleString()}` : ''}</p>{j.body && <blockquote className="text-sm">{j.body}</blockquote>}<p className="panel-note">{j.observedAt ? `Checked ${new Date(j.observedAt).toLocaleString()}` : 'Message payload removed after retention'} · Delivery disabled</p></div>
        <div className="flex flex-wrap gap-2">{j.state === 'review' && <><Button size="sm" disabled={busy} onClick={() => void perform({action:'review',jobId:j.jobId,revision:j.revision,decision:'approve'})}>Approve for QA</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void perform({action:'review',jobId:j.jobId,revision:j.revision,decision:'reject'})}>Reject preview</Button></>}<Button size="sm" variant="outline" disabled={busy} onClick={() => void perform({action:'contact',contactId:j.contactId,muted:true,supportHold:false})}>Mute ULO</Button><Button size="sm" variant="ghost" disabled={busy} onClick={() => void perform({action:'contact',contactId:j.contactId,muted:false,supportHold:false})}>Resume after review</Button></div>
      </li>)}</ul>}
      {data.jobs.some(j=>j.provenance?.tenantRevisionId) && <details><summary className="cursor-pointer text-sm">Approved guidance checked for these previews</summary><ul className="panel-note mt-2 space-y-2">{data.jobs.filter(j=>j.provenance?.tenantRevisionId).map(j=><li key={j.jobId}>{j.alias??j.licenseId}: {j.provenance!.tenantRevisionId} · {j.provenance!.policyIds.join(', ')||'No private source selected'}. Wording uses the neutral help template.</li>)}</ul></details>}
      </section>
    </>}
  </section>;
}
