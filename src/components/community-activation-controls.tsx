import { useEffect, useState } from 'react';
import { LicenseMessagingError } from '../lib/bff-client';
import { requestCommunityActivation, communityError, type CommunityActivation, type CommunityActivationCommand, type CommunityJob } from '../lib/broadcast-community';
import { Button } from './ui/button';
import { Input } from './ui/input';

export function CommunityActivationControls({jobs,disabled,onUnauthorized}:{jobs:CommunityJob[];disabled:boolean;onUnauthorized:()=>void}) {
  const [status,setStatus]=useState<CommunityActivation|null>(null),[selected,setSelected]=useState<string[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState<string|null>(null);
  const [acknowledged,setAcknowledged]=useState(false);
  const [hours,setHours]=useState(1),[limit,setLimit]=useState(1);
  useEffect(()=>{const controller=new AbortController();void requestCommunityActivation(undefined,controller.signal).then(setStatus).catch(e=>{if(!controller.signal.aborted){setError(communityError(e));if(e instanceof LicenseMessagingError && e.status===401)onUnauthorized();}});return()=>controller.abort();},[onUnauthorized]);
  async function execute(command?:CommunityActivationCommand){if(busy)return;setBusy(true);setError(null);try{setStatus(await requestCommunityActivation(command));setAcknowledged(false);}catch(e){setError(communityError(e));if(e instanceof LicenseMessagingError && e.status===401)onUnauthorized();}finally{setBusy(false);}}
  const awaitingApproval=Boolean(status?.executorConnected && status.scope && status.state==='prepared');
  const approved=jobs.filter(j=>j.state==='approved'),ids=selected.filter(id=>approved.some(j=>j.jobId===id));
  return <section id="community-activation" className="community-view space-y-5" aria-label="Community activation preparation">
    <h3 className="text-base font-semibold">Prepare a finite activation</h3>
    <p className="panel-note">Choose reviewed messages and a bounded time window for the release owner. Saving preparation cannot start delivery. A connected production executor also requires your separate approval of the exact saved scope.</p>
    {error && <div className="community-error"><p role="alert">{error}</p></div>}
    {status && <p role="status" className="panel-note">Preparation: {status.state.replaceAll('_',' ')}. {status.liveDispatchEnabled?'Finite delivery authority active; recipients are checked again before sending.':status.state==='scheduled'?'Finite authority scheduled; no sends before its start.':'Delivery disabled.'} {!status.executorConnected && 'Executor not connected.'}{status.scope && <> Starts {new Date(status.scope.startsAt).toLocaleString()}; expires {new Date(status.scope.expiresAt).toLocaleString()}; daily cap {status.scope.dailyLimit}, total cap {status.scope.cumulativeLimit}.</>}</p>}
    <fieldset disabled={disabled || busy} className="community-group"><legend className="community-group-title w-full">Approved recipients (maximum 25)</legend>
      {approved.length===0 && <p className="panel-note">Review and approve recipient messages first.</p>}
      {approved.map(job=><label key={job.jobId} className="flex items-start gap-3 text-sm [&_input]:mt-1"><input type="checkbox" checked={ids.includes(job.jobId)} disabled={!ids.includes(job.jobId) && ids.length>=25} onChange={e=>setSelected(v=>e.target.checked?[...v,job.jobId]:v.filter(id=>id!==job.jobId))}/><span>{job.alias ?? job.licenseId}<span className="block panel-note">{job.body}</span></span></label>)}
      <div className="community-fields">
        <label>Window in hours (1–24)<Input type="number" min={1} max={24} value={hours} onChange={e=>setHours(Number(e.target.value))}/></label>
        <label>Daily and total cap (1–25)<Input type="number" min={1} max={25} value={limit} onChange={e=>setLimit(Number(e.target.value))}/></label>
      </div>
      <div className="community-actions"><Button variant={awaitingApproval?'outline':'default'} disabled={!status || !ids.length || !Number.isInteger(hours) || hours<1 || hours>24 || !Number.isInteger(limit) || limit<1 || limit>25} onClick={()=>{const startsAt=Date.now()+60000;void execute({action:'prepare',revision:status!.revision,jobIds:ids,startsAt,expiresAt:startsAt+hours*3600000-60000,dailyLimit:limit,cumulativeLimit:limit});}}>Save disabled preparation</Button></div>
    </fieldset>
    {status?.executorConnected && status.scope && status.state==='prepared' && <fieldset disabled={busy || disabled} className="community-group"><legend className="community-group-title w-full">Approve the saved finite scope</legend>
      {status.scope.jobIds.map(id=>{const job=jobs.find(j=>j.jobId===id);return <p key={id} className="text-sm">{job?.alias ?? job?.licenseId ?? 'Recipient no longer available'}<span className="block panel-note">{job?.body ?? 'Refresh and prepare a new scope.'}</span></p>;})}
      <label className="flex items-start gap-3 text-sm [&_input]:mt-1"><input type="checkbox" checked={acknowledged} onChange={e=>setAcknowledged(e.target.checked)}/>I approve these exact recipients and messages for the saved time window and caps.</label>
      <div className="community-actions"><Button disabled={!acknowledged || status.scope.jobIds.some(id=>!jobs.some(j=>j.jobId===id && j.state==='approved'))} onClick={()=>void execute({action:'activate',revision:status.revision,acknowledgement:'exact-reviewed-scope-v1'})}>Activate exact scope</Button></div>
    </fieldset>}
    <div className="community-actions"><Button variant="outline" disabled={busy || !status?.scope} onClick={()=>void execute({action:'pause',revision:status!.revision})}>Pause preparation</Button><Button variant="outline" disabled={busy} onClick={()=>void execute()}>Refresh activation status</Button></div>
    <p className="panel-note">Only a scoped production executor can activate reviewed messages. Quiet hours, cooldowns, stop requests and support holds still apply. Preparation alone cannot start delivery; beta delivery remains disabled.</p>
  </section>;
}
