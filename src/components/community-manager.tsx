import { CommunityActivationControls } from './community-activation-controls';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { requestCommunity, requestCommunityAudience, communityError, type CommunityBroadcast, type CommunityAudience, type CommunityCommand, type CommunityPolicy, type CommunityStatus } from '../lib/broadcast-community';
import { LicenseMessagingError } from '../lib/bff-client';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Badge } from './ui/badge';
import { DEMO_COMMUNITY_AUDIENCE, DEMO_COMMUNITY_STATUS } from '../lib/community-demo';

const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
// Planner and state codes arrive as UPPER_SNAKE_CASE. Known codes get a plain
// label; anything else falls back to sentence case so a new code never leaks raw.
const REASON_LABELS: Record<string,string> = {
  NEW_ENROLLMENT: 'New enrollment', RECENT_ENROLLMENT: 'Recently enrolled', ENGAGED_CHECK_IN_DUE: 'Engaged check-in due', ENGAGED_CHECK_IN: 'Engaged check-in due',
  ONE_USEFUL_FOLLOWUP: 'One useful follow-up', HELP_AFTER_PREVIOUS_ENGAGEMENT: 'Help after earlier engagement',
  SHARED_COOLDOWN_ACTIVE: 'Shared contact cooldown', SHARED_CONTACT_COOLDOWN: 'Shared contact cooldown', ENGAGED_RECIPIENT_COOLDOWN: 'Engaged recipient cooldown',
  FIRST_NONRESPONSE_COOLDOWN: 'Waiting after first unanswered message', SECOND_NONRESPONSE_PAUSE: 'Paused after second unanswered message', WAITING_FOR_REPLY: 'Waiting for a reply',
  PROVIDER_OPT_OUT: 'Provider opt-out', PROVIDER_RESTRICTED: 'Provider restricted', RECIPIENT_MUTED: 'Muted by you', OWNER_PAUSED: 'Planning paused',
  QUIET_HOURS: 'Quiet hours', OUTSIDE_SCHEDULE: 'Outside check-in days', RECIPIENT_WEEK_LIMIT: 'Weekly limit reached', REVIEW_ALREADY_PENDING: 'Review already pending',
  OPEN_SUPPORT_ISSUE: 'Open support issue', INBOUND_NEEDS_SUPPORT: 'Recipient needs support', INBOUND_ON_ANOTHER_LICENSE: 'Replied on another license',
  NO_MEANINGFUL_REASON: 'No useful reason to message', NO_FRESH_WELCOME_REASON: 'No new enrollment to welcome', EVIDENCE_STALE: 'Activity data out of date', HISTORY_INCOMPLETE: 'Conversation history incomplete',
  SIGN_IN_REQUIRED: 'Sign-in required', PROVIDER_SESSION_UNAVAILABLE: 'Provider session unavailable', SUPPORT_STATE_UNKNOWN: 'Support state unknown',
  SUPPRESSED: 'Suppressed', REJECTED: 'Rejected', APPROVED: 'Approved', VERIFIED: 'Delivered', UNCONFIRMED: 'Unconfirmed', DISPATCHING: 'Sending',
  WELCOME: 'Welcome', CHECK_IN: 'Check-in', USEFUL_FOLLOWUP: 'Useful follow-up',
};
const reason = (value: string) => {
  const key = value.trim().toUpperCase().replaceAll(/[\s-]+/g,'_');
  const label = REASON_LABELS[key];
  if (label) return label;
  const words = value.trim().toLowerCase().replaceAll(/[_\s-]+/g,' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Unknown reason';
};
// A typed value is only a draft until it is committed on blur or save, so
// intermediate input ("6" on the way to "60") is never rewritten.
const WHOLE_NUMBER = /^\s*\d+\s*$/;
function parseDraft(raw: string) { return WHOLE_NUMBER.test(raw) ? Number.parseInt(raw, 10) : null; }
function draftInRange(raw: string, min: number, max: number) { const parsed = parseDraft(raw); return parsed !== null && parsed >= min && parsed <= max; }
function clampDraft(raw: string, min: number, max: number, fallback: number) {
  const parsed = parseDraft(raw);
  return parsed === null ? fallback : Math.min(max, Math.max(min, parsed));
}
const NUMBER_FIELDS = [['cadenceDays','Check-in interval (days)',1,90,'timing'],['followupDays','Follow-up wait (days)',7,90,'timing'],['secondPauseDays','Second pause (days)',30,365,'timing'],['sharedCooldownHours','Shared cooldown (hours)',24,720,'limits'],['perRecipientWeek','Messages per ULO per week',1,3,'limits'],['dailyLimit','Daily review limit',1,25,'limits'],['cumulativeLimit','Total review limit',1,100,'limits']] as const;
type NumberKey = typeof NUMBER_FIELDS[number][0];
type CommunityView = 'reviews' | 'recipients' | 'broadcast' | 'settings' | 'activation';
const VIEWS = [['reviews','Review queue'],['recipients','Recipients'],['broadcast','Broadcast'],['settings','Settings'],['activation','Activation']] as const;
const panelId = (id: CommunityView) => id === 'activation' ? 'community-activation-panel' : `community-${id}`;

export function CommunityManagerWorkspace({ available, demo = false, onUnauthorized }: { available: boolean; demo?: boolean; onUnauthorized: () => void }) {
  if (demo) return <CommunityManager demo onUnauthorized={onUnauthorized} />;
  if (!available) return <section aria-label="Community Manager access" className="state-callout p-4 text-sm"><h2 className="font-semibold">Owner access required</h2><p className="mt-2">Community Manager controls and recipient reviews are available to the account owner when the feature is enabled for review.</p><a href="#/messages" className="mt-3 inline-block underline">Open Messages</a></section>;
  return <CommunityManager onUnauthorized={onUnauthorized} />;
}

function CommunityManager({ onUnauthorized, demo = false }: { onUnauthorized: () => void; demo?: boolean }) {
  const [view, setView] = useState<CommunityView>('reviews');
  const [data,setData] = useState<CommunityStatus | null>(demo ? DEMO_COMMUNITY_STATUS : null), [draft,setDraft] = useState<CommunityPolicy | null>(demo ? DEMO_COMMUNITY_STATUS.policy : null);
  const [numberDrafts,setNumberDrafts] = useState<Partial<Record<NumberKey,string>>>({});
  const [broadcastDraft,setBroadcastDraft] = useState<CommunityBroadcast | null>(null);
  const [audience,setAudience] = useState<CommunityAudience | null>(demo ? DEMO_COMMUNITY_AUDIENCE : null), [cursor,setCursor] = useState<string | null>(null), [pageNo,setPageNo] = useState(1);
  const [progress,setProgress] = useState<string | null>(null);
  const reviewHeading = useRef<HTMLHeadingElement>(null), restoreReviewFocus = useRef(false);
  const viewNavigation = useRef<HTMLDivElement>(null);
  const [tabCue,setTabCue] = useState({start:false,end:false});
  // The control that started an action: fieldsets are disabled while it runs, which drops focus to <body>.
  const returnFocus = useRef<HTMLElement | null>(null), noticeLine = useRef<HTMLParagraphElement>(null);
  const [busy,setBusy] = useState(false), [error,setError] = useState<string | null>(null), [notice,setNotice] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null), locked = useRef(false);
  useEffect(() => {
    if (demo) return; // Demo data is client-side only: no Community Manager request is made.
    const controller = new AbortController(); active.current = controller;
    void requestCommunity(undefined,controller.signal).then(value => { if (!controller.signal.aborted && 'policy' in value) { setData(value);setDraft(value.policy);setBroadcastDraft(value.policy.broadcast); } })
      .catch(cause => { if (!controller.signal.aborted) { setError(communityError(cause)); if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } });
    return () => { controller.abort();active.current?.abort(); };
  },[onUnauthorized,demo]);
  useEffect(() => {
    const list = viewNavigation.current; if (!list) return;
    const update = () => { const start = list.scrollLeft > 1, end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1; setTabCue(cue => cue.start === start && cue.end === end ? cue : {start,end}); };
    update(); list.addEventListener('scroll',update,{passive:true});
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update); observer?.observe(list);
    return () => { list.removeEventListener('scroll',update);observer?.disconnect(); };
  }, [data?.unreadReviews]);
  useEffect(() => {
    if (busy) return;
    const target = returnFocus.current; returnFocus.current = null;
    if (!target) return;
    const current = document.activeElement;
    if (current && current !== document.body) return; // focus already went somewhere deliberate
    if (target.isConnected && !(target as HTMLButtonElement).disabled) target.focus(); else noticeLine.current?.focus();
  }, [busy]);
  useEffect(() => {
    if (restoreReviewFocus.current) { reviewHeading.current?.focus();restoreReviewFocus.current = false; }
  }, [data]);
  const rememberFocus = () => { const el = document.activeElement; returnFocus.current = el instanceof HTMLElement && el !== document.body ? el : null; };
  async function perform(command?: CommunityCommand) {
    if (demo || locked.current) return;
    rememberFocus();
    locked.current = true;setBusy(true);setError(null);setNotice(null);setProgress(command?.action === 'broadcast' ? 'Recording reusable broadcast approval…' : command?.action === 'settings' ? 'Saving community controls…' : command?.action === 'generate' ? 'Preparing a tailored draft from conversation activity and published guidance…' : command?.action === 'review' ? 'Recording QA review…' : (command?.action === 'contact' || command?.action === 'mute') ? 'Saving recipient protections…' : command?.action === 'preview' ? 'Checking recipient eligibility…' : 'Refreshing community reviews…');
    active.current?.abort(); const controller = new AbortController();active.current = controller;
    try {
      const result = await requestCommunity(command,controller.signal);
      const value = 'policy' in result ? result : await requestCommunity(undefined,controller.signal);
      if (controller.signal.aborted || !('policy' in value)) return;
      restoreReviewFocus.current = command?.action === 'review';
      setData(value);if (!policyDirty || command?.action === 'settings' || command?.action === 'broadcast') setDraft(value.policy);
      if(!broadcastDirty || command?.action === 'broadcast')setBroadcastDraft(value.policy.broadcast);
      setNotice(command?.action === 'review' ? command.decision === 'approve' ? value.executorAvailable ? 'QA review recorded. Open Activation to approve a finite scope.' : 'QA review recorded. Delivery remains disabled.' : 'Preview rejected. Nothing was sent.'
        : command?.action === 'broadcast' ? command.broadcast ? 'Reusable broadcast approved. Check recipients to review the personalized messages.' : 'Standard wording restored. Prepare new previews for affected recipients.' : command?.action === 'generate' ? 'Tailored draft prepared for your review. Nothing was sent.' : (command?.action === 'contact' || command?.action === 'mute') ? 'Recipient protections saved immediately.' : command?.action === 'settings' ? 'Community controls saved for this account.'
          : command?.action === 'preview' ? 'Preview checked. Open Review queue to inspect the reason; nothing was sent.' : 'Community reviews refreshed.');
    } catch (cause) { if (!controller.signal.aborted) { setError(communityError(cause)); if (cause instanceof LicenseMessagingError && cause.status === 401) { setData(null);onUnauthorized(); } } }
    finally { locked.current = false;if (!controller.signal.aborted) { setBusy(false);setProgress(null); } }
  }
  async function loadAudience(next: string | null, page = 1) {
    if (demo || locked.current) return;
    rememberFocus();
    locked.current = true;setBusy(true);setError(null);setNotice(null);setProgress('Checking community audience…');
    active.current?.abort();const controller = new AbortController();active.current = controller;
    try { const value = await requestCommunityAudience(next,controller.signal);if (!controller.signal.aborted) { setAudience(value);setCursor(next);setPageNo(page); } }
    catch (cause) { if (!controller.signal.aborted) { setError(communityError(cause));if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } }
    finally { locked.current = false;if (!controller.signal.aborted) { setBusy(false);setProgress(null); } }
  }
  function changeView(next: CommunityView) { setView(next);setNotice(null);viewNavigation.current?.querySelector<HTMLButtonElement>(`[data-community-view="${next}"]`)?.focus(); }
  function tabKeys(event: ReactKeyboardEvent<HTMLElement>, ids: CommunityView[]) {
    const at = ids.indexOf(view); let to = -1;
    if (event.key === 'ArrowRight') to = (at + 1) % ids.length; else if (event.key === 'ArrowLeft') to = (at - 1 + ids.length) % ids.length; else if (event.key === 'Home') to = 0; else if (event.key === 'End') to = ids.length - 1;
    if (to < 0) return;
    event.preventDefault(); changeView(ids[to]);
  }
  function save(event: FormEvent) {
    event.preventDefault();
    if (demo || !data || !draft) return;
    // Commit every number still being typed, clamped to its range, so a saved value is always valid.
    const committed: Partial<CommunityPolicy> = {};
    for (const [key,,min,max] of NUMBER_FIELDS) { const raw = numberDrafts[key]; if (raw !== undefined) committed[key] = clampDraft(raw,min,max,draft[key]); }
    const policy = {...draft,...committed};
    if (!policy.timezone.trim() || !policy.quietStart || !policy.quietEnd) { setNotice(null);setError('Timezone and both quiet-hour times are required.');return; }
    setNumberDrafts({});setDraft(policy);
    void perform({action:'settings',revision:data.revision,policy});
  }
  const commitNumber = (key: NumberKey, min: number, max: number) => {
    const raw = numberDrafts[key];
    if (raw === undefined || !draft) return;
    setNumberDrafts(({[key]:_,...rest}) => rest);
    edit({[key]:clampDraft(raw,min,max,draft[key])});
  };
  const edit = (patch: Partial<CommunityPolicy>) => { setNotice(null);setDraft(value => value ? {...value,...patch} : value); };
  const policyDirty = Boolean(data && draft && JSON.stringify(data.policy) !== JSON.stringify(draft));
  const broadcastDirty = Boolean(data && JSON.stringify(data.policy.broadcast) !== JSON.stringify(broadcastDraft));
  const dirty = policyDirty || broadcastDirty;
  async function preparePage() {
    if (!audience || locked.current || dirty) return;
    rememberFocus();
    locked.current = true;setBusy(true);setError(null);setNotice(null);setProgress(`Checking 0 of ${audience.recipients.length} recipients…`);
    active.current?.abort();const controller = new AbortController();active.current = controller;
    let checked = 0;
    try {
      // One bounded server invocation per recipient, using Broadcasts' audience.
      for (const recipient of audience.recipients) { await requestCommunity({action:'preview',licenseId:recipient.licenseId},controller.signal);checked++;setProgress(`Checked ${checked} of ${audience.recipients.length} recipients…`); }
      const value = await requestCommunity(undefined,controller.signal);
      if (!controller.signal.aborted && 'policy' in value) { setData(value);setDraft(value.policy);setNotice(`Checked ${checked} community opportunities. Open Review queue to inspect queued and suppressed reasons; nothing was sent.`); }
    } catch (cause) { if (!controller.signal.aborted) { setError(`${communityError(cause)} ${checked} of ${audience.recipients.length} recipients checked. Refresh the review queue to inspect completed checks before trying again.`);if (cause instanceof LicenseMessagingError && cause.status === 401) onUnauthorized(); } }
    finally { locked.current = false;if (!controller.signal.aborted) { setBusy(false);setProgress(null); } }
  }
  const visibleViews = VIEWS.filter(([id]) => !demo || id !== 'activation');
  const viewIds = visibleViews.map(([id]) => id) as CommunityView[];
  function numberField(policy: CommunityPolicy, [key,label,min,max]: typeof NUMBER_FIELDS[number]) {
    const raw = numberDrafts[key], invalid = raw !== undefined && !draftInRange(raw,min,max), errorId = `community-${key}-range`;
    return <label key={key}>{label}<Input type="number" inputMode="numeric" value={raw ?? String(policy[key])} min={min} max={max} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}
      onChange={e => { const next = e.target.value; setNotice(null);setNumberDrafts(current => ({...current,[key]:next}));if (draftInRange(next,min,max)) edit({[key]:Number.parseInt(next,10)}); }} onBlur={() => commitNumber(key,min,max)} />
      {invalid && <span id={errorId} role="status" className="community-range-note">Enter a whole number from {min} to {max}. It is adjusted to the nearest allowed value when you leave the field.</span>}</label>;
  }
  return <section className="community-manager space-y-5" aria-label="Community Manager workspace" data-unsaved-changes={dirty || undefined}>
    <details><summary className="cursor-pointer text-sm font-medium">How Community Manager works</summary><div className="mt-3 max-w-3xl space-y-2 text-sm text-[var(--text-muted)]"><p>Community Manager welcomes enrolled ULOs, checks in after engagement and offers help through their existing conversations. Each opportunity is timed to the recipient’s activity and your settings. All your enrolled ULOs are included when planning is enabled. Provider messaging opt-outs remain binding; inclusion does not change permission to contact them. Check-ins respect quiet hours, shared operator and support cooldowns, unanswered messages and stop requests.</p><p>Approve reusable wording once in Broadcast, then review the exact personalized recipients and messages here. Approved previews require a separate finite activation before delivery. Beta delivery stays disabled.</p><p>Messages remains your inbox for individual conversations. Community Manager keeps its own cadence, recipient protections and review queue.</p></div></details>
    {demo && <div className="state-callout p-3 text-sm" role="note"><strong>Demo data.</strong> These reviews, recipients and settings are examples; nothing can be saved or sent. Community Manager needs a live Unetwork account.</div>}
    <div className="community-tabs" data-cue-start={tabCue.start || undefined} data-cue-end={tabCue.end || undefined}>
      <div ref={viewNavigation} role="tablist" aria-label="Community Manager sections" className="community-tablist">{visibleViews.map(([id,label]) => <button key={id} type="button" role="tab" id={`community-tab-${id}`} data-community-view={id} aria-selected={view === id} aria-controls={view === id && (data || id === 'activation') ? panelId(id) : undefined} tabIndex={view === id ? 0 : -1} onClick={() => changeView(id)} onKeyDown={event => tabKeys(event,viewIds)}>{label}{id === 'reviews' && data ? ` (${data.unreadReviews})` : ''}</button>)}</div>
    </div>
    <div className="community-note">{data && <Badge variant="muted">{data.policy.enabled ? data.policy.paused ? 'Planning paused' : 'All enrolled ULOs included' : 'Planning disabled'}</Badge>}<p>{data?.executorAvailable ? 'Delivery requires an active finite owner scope.' : 'Delivery is disabled in this beta.'} Every preview starts in owner review, and recipient activity, support issues and stop requests are checked again before approval.</p></div>
    {error && <div className="community-error"><p role="alert">{error}</p>{!data && <Button className="mt-3" size="sm" variant="outline" disabled={busy} onClick={() => void perform()}>Retry loading community controls</Button>}</div>}<p role="status" aria-atomic="true" className={progress ? 'panel-note' : 'sr-only'}>{progress}</p>{notice && <p ref={noticeLine} tabIndex={-1} role="status" className="panel-note community-notice">{notice}</p>}
    {!data && !error && !busy && <p role="status">Loading community controls…</p>}
    {data && draft && <fieldset disabled={demo} className="community-readonly contents" aria-busy={busy}>
      {data.killSwitch && <p role="status">Community planning is paused by the deployment kill switch.</p>}
      {policyDirty && <div className="community-draft-note community-note"><p role="status">Unsaved settings changes. Save community controls before preparing previews; your changes are kept when switching sections or refreshing reviews.</p><div className="community-actions">{view !== 'settings' && <Button size="sm" onClick={() => changeView('settings')}>Return to unsaved settings</Button>}<Button size="sm" variant="outline" disabled={busy} onClick={() => { setDraft(data.policy);setNumberDrafts({});setNotice('Unsaved changes discarded. Saved controls restored.');viewNavigation.current?.querySelector<HTMLButtonElement>(`[data-community-view="${view}"]`)?.focus(); }}>Discard unsaved changes</Button></div></div>}
      {broadcastDirty && view !== 'broadcast' && <div className="community-draft-note community-note"><p role="status">Approve or discard your broadcast changes before preparing recipients.</p><div className="community-actions"><Button size="sm" onClick={()=>changeView('broadcast')}>Return to unsaved broadcast</Button></div></div>}
      {view === 'broadcast' && <section id="community-broadcast" role="tabpanel" aria-labelledby="community-tab-broadcast" className="community-view space-y-4"><div><h3 className="text-base font-semibold">One message, reused with care</h3><p className="panel-note mt-1">Approve your wording once for a welcome, engaged check-in or useful follow-up. Eligible recipients get this copy with simple license-name personalization. Other opportunities use your selected tone.</p></div>
        <form className="space-y-4" onSubmit={event=>{event.preventDefault();if(data && broadcastDraft && !policyDirty)void perform({action:'broadcast',revision:data.revision,broadcast:broadcastDraft});}}><fieldset disabled={busy} className="space-y-4"><legend className="sr-only">Reusable broadcast wording</legend>
          <div className="community-fields"><label>Use this message for<select className="community-tone" value={broadcastDraft?.category ?? 'welcome'} onChange={event=>{setNotice(null);setBroadcastDraft({template:broadcastDraft?.template ?? '',category:event.target.value as CommunityBroadcast['category']});}}><option value="welcome">New enrollment welcome</option><option value="check_in">Engaged check-in</option><option value="useful_followup">One useful follow-up</option></select></label></div>
          <label className="community-broadcast-label" htmlFor="community-broadcast-copy">Reusable message</label><textarea id="community-broadcast-copy" className="community-tone community-broadcast-copy" rows={6} maxLength={1200} required value={broadcastDraft?.template ?? ''} onChange={event=>{setNotice(null);setBroadcastDraft({category:broadcastDraft?.category ?? 'welcome',template:event.target.value});}} aria-describedby="community-broadcast-help" />
          <p id="community-broadcast-help" className="panel-note">Use {'{{license_name}}'} to insert the license’s current name; missing or unsuitable names become “your node”. Only this placeholder is supported, up to four times. The exact result is shown in each recipient preview. No AI call is needed.</p>
          {broadcastDraft?.template && <div className="space-y-2"><h4 className="text-sm font-medium">Example preview</h4><blockquote className="community-broadcast-example text-sm">{broadcastDraft.template.replaceAll('{{license_name}}','Example node')}</blockquote></div>}
          <p className="panel-note">{data.policy.broadcast ? 'Approved reusable wording is saved for this account.' : 'Standard tone wording is currently in use.'} Replacing or removing the message invalidates previous recipient approvals. Cooldowns, open support issues, stop requests and the separate delivery activation still apply.</p>
          <div className="community-actions"><Button size="sm" type="submit" disabled={busy || policyDirty || !broadcastDirty || !broadcastDraft?.template.trim()}>Approve reusable broadcast</Button>{data.policy.broadcast && <Button size="sm" variant="outline" disabled={busy || policyDirty} onClick={()=>void perform({action:'broadcast',revision:data.revision,broadcast:null})}>Use standard wording</Button>}{broadcastDirty && <Button size="sm" variant="outline" disabled={busy} onClick={()=>setBroadcastDraft(data.policy.broadcast)}>Discard broadcast changes</Button>}</div>
        </fieldset></form>
      </section>}
      {view === 'activation' && <div id="community-activation-panel" role="tabpanel" aria-labelledby="community-tab-activation"><CommunityActivationControls jobs={data.jobs} disabled={busy || dirty} onUnauthorized={onUnauthorized} /></div>}
      {view === 'settings' && <section id="community-settings" role="tabpanel" aria-labelledby="community-tab-settings" className="community-view"><h3 className="text-base font-semibold">Cadence and protections</h3><p className="panel-note mt-1">Choose the tone, timing and limits for this account. All your enrolled ULOs are included in planning; provider opt-outs and recipient protections determine eligibility.</p>
        <form className="mt-4 space-y-6" noValidate onSubmit={save}><fieldset disabled={busy} className="space-y-6"><legend className="sr-only">Community controls</legend>
          <div className="community-toggles"><label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={e => edit({enabled:e.target.checked})} />Enable for all my enrolled ULOs</label><label className="flex items-center gap-2"><input type="checkbox" checked={draft.paused} onChange={e => edit({paused:e.target.checked})} />Pause community planning</label><label className="community-field community-toggles-tone">Message tone<select className="community-tone" value={draft.tone} onChange={e => edit({tone:e.target.value as CommunityPolicy['tone']})}><option value="neutral">Neutral and helpful</option><option value="warm">Warm and helpful</option><option value="concise">Concise and direct</option></select></label></div>
          <div className="community-group"><h4 className="community-group-title">Timing</h4>
            <div className="community-fields community-fields-3"><label>Timezone<Input value={draft.timezone} maxLength={80} required onChange={e => edit({timezone:e.target.value})} /></label><label>Quiet hours start<Input type="time" value={draft.quietStart} required onChange={e => edit({quietStart:e.target.value})} /></label><label>Quiet hours end<Input type="time" value={draft.quietEnd} required onChange={e => edit({quietEnd:e.target.value})} /></label></div>
            <fieldset><legend className="mb-2 text-sm">Days for community check-ins</legend><div className="flex flex-wrap gap-3 text-sm">{DAYS.map((day,i) => <label key={day} className="flex items-center gap-1"><input type="checkbox" checked={draft.weekdays.includes(i)} onChange={e => edit({weekdays:e.target.checked ? [...draft.weekdays,i].sort() : draft.weekdays.filter(v => v !== i)})} />{day}</label>)}</div></fieldset>
            <div className="community-fields community-fields-3">{NUMBER_FIELDS.filter(field => field[4] === 'timing').map(field => numberField(draft,field))}</div>
            <p className="panel-note">At least seven days are required before a follow-up and thirty days after a second nonresponse. The first unanswered message waits {draft.followupDays} days before one useful follow-up. After a second nonresponse, pause for {draft.secondPauseDays} days, then wait for a reply.</p>
          </div>
          <div className="community-group"><h4 className="community-group-title">Limits</h4>
            <div className="community-fields community-fields-4">{NUMBER_FIELDS.filter(field => field[4] === 'limits').map(field => numberField(draft,field))}</div>
            <p className="panel-note">Operator and support contact share the cooldown. Open issues suppress encouragement.</p>
          </div>
          <details><summary className="cursor-pointer text-sm">Preview wording</summary><div className="mt-2 space-y-2">{Object.entries(data.templates).map(([key,body]) => <p key={key} className="panel-note"><strong>{reason(key)}:</strong> {body}</p>)}</div></details>
          <p className="panel-note">Tone changes select reviewed wording; they do not generate a tailored AI draft. No paid model calls are made. These reviewed help templates contain no reward promises. Approval records QA review only; future automatic delivery requires a separate bounded activation.</p>
          <div className="community-actions"><Button size="sm" type="submit" disabled={busy || draft.weekdays.length === 0}>Save community controls</Button>{draft.weekdays.length === 0 && <p role="status" className="panel-note">Select at least one check-in day to save these controls.</p>}</div>
        </fieldset></form>
      </section>}
      {view === 'recipients' && <section id="community-recipients" role="tabpanel" aria-labelledby="community-tab-recipients" className="community-view space-y-3"><h3 className="text-base font-semibold">Recipient opportunities</h3><p className="panel-note">Check your enrolled ULOs in small pages. Complete history and current eligibility determine whether a useful message is prepared or suppressed.</p>
      <div className="community-actions"><Button size="sm" variant={audience ? 'outline' : 'default'} disabled={busy || dirty} onClick={() => void loadAudience(null)}>Check community audience</Button>
      {data.jobs.length > 0 && <Button size="sm" variant="outline" onClick={() => changeView('reviews')}>Review prepared messages</Button>}</div>
      {audience && <section className="space-y-3" aria-label="Community audience page"><p role="status" className="panel-note">Checked {audience.checked} licenses on this page of {audience.total} bound, leased licenses. {audience.unresolved} unresolved. Eligibility is checked again for each preview.</p>
        <Button size="sm" disabled={busy || dirty || !audience.recipients.length} onClick={() => void preparePage()}>Prepare this community page</Button>
        {audience.recipients.length === 0 && audience.excluded.length === 0 && <p className="panel-note">No recipients found on this page. Only bound, leased licenses can appear here.</p>}<ul className="community-review-list">{audience.recipients.map((r,index) => <li key={r.licenseId}><div><strong id={`community-recipient-${index}`}>{r.alias ?? 'Unnamed license'}</strong><p className="panel-note break-all">{r.licenseId}</p></div><Button size="sm" variant="outline" disabled={busy || dirty} aria-describedby={`community-recipient-${index}`} onClick={() => void perform({action:'preview',licenseId:r.licenseId})}>Check and preview</Button></li>)}{audience.excluded.map(r => <li key={r.licenseId}><span>{r.alias ?? 'Unnamed license'}</span><span className="panel-note">{reason(r.reason)}</span></li>)}</ul>
        <div className="community-actions">{(cursor || audience.nextCursor) && <p className="panel-note" aria-live="polite">Page {pageNo}</p>}{cursor && <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadAudience(null)}>First page</Button>}{audience.nextCursor && <Button size="sm" variant="outline" disabled={busy} onClick={() => void loadAudience(audience.nextCursor,pageNo + 1)}>Check next page</Button>}</div>
      </section>}
      </section>}
      {view === 'reviews' && <section id="community-reviews" role="tabpanel" aria-labelledby="community-tab-reviews" className="community-view space-y-3"><div className="flex flex-wrap items-center justify-between gap-3"><h3 ref={reviewHeading} tabIndex={-1} className="community-review-heading text-base font-semibold">Review queue and recent checks</h3><Button size="sm" variant="outline" disabled={busy} onClick={() => void perform()}>Refresh queue</Button></div><p className="panel-note">Shows up to 50 checks, with pending reviews first. Tailored drafts use current conversation activity and published guidance when generation is enabled. Device and reward activity are unavailable. Reviews expire after 24 hours.</p>{data.jobs.length === 0 ? <p className="panel-note">No previews yet. Check recipients to find useful opportunities.</p> : <ul className="community-review-list">{data.jobs.map((j,index) => { // A job carries no contact-level muted flag; only the RECIPIENT_MUTED reason identifies a muted ULO, so other rows keep both controls.
 const muted = j.reason === 'RECIPIENT_MUTED'; return <li key={j.jobId} className="community-review-item"><div className="space-y-2"><div className="flex flex-wrap items-center gap-2"><strong id={`community-review-${index}`}>{j.alias ?? j.licenseId ?? 'Retained review'}</strong><Badge variant={j.state === 'review' ? 'warning' : 'muted'}>{j.state === 'review' ? 'Awaiting review' : reason(j.state)}</Badge></div><p className="panel-note">{reason(j.reason)}{j.nextEligibleAt ? ` · Recheck after ${new Date(j.nextEligibleAt).toLocaleString()}` : ''}</p>{j.reusableBroadcast && <p className="panel-note">Approved reusable broadcast · license-name personalization only</p>}{j.body && <blockquote className="text-sm">{j.body}</blockquote>}<p className="panel-note">{j.observedAt ? `Checked ${new Date(j.observedAt).toLocaleString()}` : 'Message payload removed after retention'}</p></div>
        <div className="community-actions">{j.state === 'review' && <><Button size="sm" disabled={busy || dirty} aria-describedby={`community-review-${index}`} onClick={() => void perform({action:'review',jobId:j.jobId,revision:j.revision,decision:'approve'})}>Approve for QA</Button><Button size="sm" variant="outline" disabled={busy || dirty || !data.generationAvailable || j.reusableBroadcast} aria-describedby={`community-review-${index}`} onClick={() => void perform({action:'generate',jobId:j.jobId,revision:j.revision,idempotencyKey:crypto.randomUUID()})}>Prepare tailored draft</Button><Button size="sm" variant="outline" disabled={busy || dirty} aria-describedby={`community-review-${index}`} onClick={() => void perform({action:'review',jobId:j.jobId,revision:j.revision,decision:'reject'})}>Reject preview</Button></>}{!muted && <Button size="sm" variant="outline" disabled={busy} aria-describedby={`community-review-${index}`} onClick={() => void perform({action:'mute',contactId:j.contactId,muted:true})}>Mute ULO</Button>}<Button size="sm" variant="outline" disabled={busy} aria-describedby={`community-review-${index}`} onClick={() => void perform({action:'mute',contactId:j.contactId,muted:false})}>Resume planning</Button></div>
      </li>; })}</ul>}
      {data.jobs.some(j=>j.provenance?.tenantRevisionId) && <details><summary className="cursor-pointer text-sm">Approved guidance checked for these previews</summary><ul className="panel-note mt-2 space-y-2">{data.jobs.filter(j=>j.provenance?.tenantRevisionId).map(j=><li key={j.jobId}>{j.alias??j.licenseId}: {j.provenance!.tenantRevisionId} · {j.provenance!.policyIds.join(', ')||'No private source selected'}. Wording is bound to the reviewed preview and current published guidance.</li>)}</ul></details>}
      </section>}
    </fieldset>}
  </section>;
}
