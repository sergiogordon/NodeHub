import { sessionReadFetch } from "./session-read-cache.ts";
import { LicenseMessagingError } from './bff-client.ts';

export type CommunityBroadcast = { category:'welcome'|'check_in'|'useful_followup'; template:string };
export type CommunityPolicy = { broadcast: CommunityBroadcast | null; tone: 'neutral' | 'warm' | 'concise'; enabled: boolean; paused: boolean; timezone: string; weekdays: number[]; quietStart: string; quietEnd: string; cadenceDays: number; followupDays: number; secondPauseDays: number; sharedCooldownHours: number; perRecipientWeek: number; dailyLimit: number; cumulativeLimit: number; inferenceDailyMicroUsd: number; inferenceCumulativeMicroUsd: number; knowledgeVersion: string };
export type CommunityJob = { reusableBroadcast?: boolean; jobId: string; revision: string; state: string; reason: string; licenseId: string | null; alias: string | null; contactId: string; category: string | null; body: string | null; nextEligibleAt: string | null; createdAt: string; observedAt: string | null; knowledgeVersion: string | null; provenance?: {snapshotId:string;sharedRevisionId:string;tenantRevisionId:string|null;policyIds:string[]}|null; liveDispatchEnabled: false };
export type CommunityStatus = { executorAvailable?:boolean; generationAvailable?: boolean; revision: string | null; policy: CommunityPolicy; jobs: CommunityJob[]; metrics: Record<string, number>; unreadReviews: number; liveDispatchEnabled: false; mode: 'human_review'; killSwitch: boolean; templates: Record<string, string> };
export type CommunityAudience = { recipients: { licenseId: string; alias: string | null }[]; excluded: { licenseId: string; alias: string | null; reason: string }[]; unresolved: number; nextCursor: string | null; checked: number; total: number };
export type CommunityCommand = { action: 'settings'; revision: string | null; policy: CommunityPolicy }
  | { action: 'broadcast'; revision: string | null; broadcast: CommunityBroadcast | null }
  | { action: 'preview'; licenseId: string } | { action: 'review'; jobId: string; revision: string; decision: 'approve' | 'reject' }
  | { action: 'generate'; jobId: string; revision: string; idempotencyKey: string }
  | { action: 'mute'; contactId: string; muted: boolean }
  | { action: 'contact'; contactId: string; muted: boolean; supportHold: boolean };
const PATH = '/api/licenses/messaging/broadcast/community';
const invalid = () => new LicenseMessagingError('COMMUNITY_RESULT_INVALID', 502);
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const revision = (v: unknown) => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v);
const code = (v: unknown) => typeof v === 'string' && /^[A-Z_]{1,80}$/.test(v);
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
const time = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(v);
const text = (v: unknown, limit: number) => typeof v === 'string' && v.length <= limit;
function broadcast(value: CommunityBroadcast | null | undefined): CommunityBroadcast | null {
  if (value == null) return null;
  if (!['welcome','check_in','useful_followup'].includes(value.category) || !text(value.template,1200) || !value.template.trim()
    || /[{}]/.test(value.template.replaceAll('{{license_name}}','')) || value.template.split('{{license_name}}').length>5) throw invalid();
  return {category:value.category,template:value.template};
}
function job(value: CommunityJob): CommunityJob {
  const p=value?.provenance;
  if (!value || (value.reusableBroadcast !== undefined && typeof value.reusableBroadcast !== 'boolean') || !hash(value.jobId) || !revision(value.revision) || !hash(value.contactId) || !code(value.reason)
    || !['review','approved','rejected','suppressed','dispatching','unconfirmed','verified'].includes(value.state) || value.liveDispatchEnabled !== false
    || !(value.licenseId === null || id(value.licenseId)) || !(value.alias === null || text(value.alias,120))
    || !(value.body === null || text(value.body,5000)) || !(value.category === null || ['welcome','check_in','useful_followup'].includes(value.category))
    || !time(value.createdAt) || !(value.nextEligibleAt === null || time(value.nextEligibleAt)) || !(value.observedAt === null || time(value.observedAt))
    || !(value.knowledgeVersion === null || value.knowledgeVersion === 'community-help-v1')
    || (p!=null && (!text(p.snapshotId,160) || !text(p.sharedRevisionId,160) || !(p.tenantRevisionId===null || text(p.tenantRevisionId,160)) || !Array.isArray(p.policyIds) || p.policyIds.length>32 || !p.policyIds.every(id)))) throw invalid();
  return { reusableBroadcast:value.reusableBroadcast===true, jobId: value.jobId, revision: value.revision, contactId: value.contactId, state: value.state, reason: value.reason, licenseId: value.licenseId, alias: value.alias,
    body: value.body, category: value.category, createdAt: value.createdAt, nextEligibleAt: value.nextEligibleAt, observedAt: value.observedAt, knowledgeVersion: value.knowledgeVersion,
    provenance:p?{snapshotId:p.snapshotId,sharedRevisionId:p.sharedRevisionId,tenantRevisionId:p.tenantRevisionId,policyIds:[...p.policyIds]}:null,liveDispatchEnabled: false };
}
function status(value: CommunityStatus): CommunityStatus {
  const p = value?.policy;
  if (!value || (value.executorAvailable !== undefined && typeof value.executorAvailable !== 'boolean') || (value.generationAvailable !== undefined && typeof value.generationAvailable !== 'boolean') || value.liveDispatchEnabled !== false || value.mode !== 'human_review' || typeof value.killSwitch !== 'boolean'
    || !(value.revision === null || revision(value.revision)) || !Array.isArray(value.jobs) || value.jobs.length > 50 || !count(value.unreadReviews)
    || !value.metrics || Object.values(value.metrics).some(v => !count(v)) || !p || typeof p.enabled !== 'boolean' || typeof p.paused !== 'boolean'
    || !['neutral','warm','concise'].includes(p.tone ?? 'neutral') || !text(p.timezone,80) || !Array.isArray(p.weekdays) || p.weekdays.length < 1 || p.weekdays.length > 7 || p.weekdays.some(v => !count(v) || v > 6)
    || [p.cadenceDays,p.followupDays,p.secondPauseDays,p.sharedCooldownHours,p.perRecipientWeek,p.dailyLimit,p.cumulativeLimit,p.inferenceDailyMicroUsd,p.inferenceCumulativeMicroUsd].some(v => !count(v))
    || p.followupDays < 7 || p.followupDays > 90 || p.secondPauseDays < 30 || p.secondPauseDays > 365
    || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.quietStart) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.quietEnd) || p.knowledgeVersion !== 'community-help-v1'
    || !value.templates || Object.keys(value.templates).sort().join(',') !== 'check_in,useful_followup,welcome' || Object.values(value.templates).some(v => !text(v,5000))) throw invalid();
  return { executorAvailable:value.executorAvailable===true,generationAvailable:value.generationAvailable===true, revision: value.revision, policy: { broadcast:broadcast(p.broadcast),tone:p.tone ?? 'neutral',enabled:p.enabled,paused:p.paused,timezone:p.timezone,weekdays:[...p.weekdays],quietStart:p.quietStart,quietEnd:p.quietEnd,
    cadenceDays:p.cadenceDays,followupDays:p.followupDays,secondPauseDays:p.secondPauseDays,sharedCooldownHours:p.sharedCooldownHours,perRecipientWeek:p.perRecipientWeek,
    dailyLimit:p.dailyLimit,cumulativeLimit:p.cumulativeLimit,inferenceDailyMicroUsd:p.inferenceDailyMicroUsd,inferenceCumulativeMicroUsd:p.inferenceCumulativeMicroUsd,knowledgeVersion:p.knowledgeVersion },
    jobs: value.jobs.map(job), unreadReviews: value.unreadReviews, metrics: { ...value.metrics }, mode: 'human_review', killSwitch: value.killSwitch,
    liveDispatchEnabled: false, templates: { welcome:value.templates.welcome,check_in:value.templates.check_in,useful_followup:value.templates.useful_followup } };
}
async function request(path: string, command?: CommunityCommand | CommunityActivationCommand, signal?: AbortSignal, fetcher: typeof fetch = fetch) {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])]); requestSignal.throwIfAborted();
  const response = await sessionReadFetch(path, { method: command ? 'POST' : 'GET', credentials:'same-origin', cache:'no-store', signal:requestSignal,
    headers: { accept:'application/json', ...(command ? { 'content-type':'application/json' } : {}) }, ...(command ? { body:JSON.stringify(command) } : {}) }, fetcher);
  const result = await response.json();
  if (!response.ok) throw new LicenseMessagingError(result?.error?.code ?? 'COMMUNITY_STORAGE_UNAVAILABLE', response.status);
  if (result?.version !== 1 || result.ok !== true) throw invalid();
  return result.data;
}
export async function requestCommunity(command?: CommunityCommand, signal?: AbortSignal, fetcher?: typeof fetch): Promise<CommunityStatus | CommunityJob> {
  const value = await request(PATH,command,signal,fetcher);
  return command?.action === 'review' || command?.action === 'preview' || command?.action === 'generate' ? job(value) : status(value);
}
export async function requestCommunityAudience(cursor: string | null, signal?: AbortSignal, fetcher?: typeof fetch): Promise<CommunityAudience> {
  const value: CommunityAudience = await request(PATH + '/audience' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),undefined,signal,fetcher);
  if (!value || !Array.isArray(value.recipients) || value.recipients.length > 4 || value.recipients.some(r => !id(r.licenseId) || !(r.alias === null || text(r.alias,120)))
    || !Array.isArray(value.excluded) || value.excluded.length > 4 || value.excluded.some(r => !id(r.licenseId) || !code(r.reason) || !(r.alias === null || text(r.alias,120)))
    || !(value.nextCursor === null || id(value.nextCursor)) || !count(value.checked) || value.checked > 4 || !count(value.total) || !count(value.unresolved)
    || value.recipients.length + value.excluded.length + value.unresolved !== value.checked) throw invalid();
  return { recipients:value.recipients.map(r => ({licenseId:r.licenseId,alias:r.alias})),excluded:value.excluded.map(r => ({licenseId:r.licenseId,alias:r.alias,reason:r.reason})),
    nextCursor:value.nextCursor,checked:value.checked,total:value.total,unresolved:value.unresolved };
}
export async function requestCommunitySummary(signal?: AbortSignal) {
  const value = await request(PATH + '/summary',undefined,signal);
  if (!value || !count(value.unreadReviews) || value.liveDispatchEnabled !== false) throw invalid();
  return { unreadReviews: value.unreadReviews as number };
}
export function communityError(error: unknown) {
  const key = error instanceof LicenseMessagingError ? error.code : '';
  return ({ COMMUNITY_EXECUTOR_REQUIRED:'The scoped production executor is not enabled. Preparation cannot start delivery.', COMMUNITY_ACTIVATION_ACK_REQUIRED:'Review the exact scope and acknowledge its messages before activation.', COMMUNITY_ACTIVATION_INVALID:'Choose approved recipients, caps from 1 to 25, and a window within the next 24 hours.', COMMUNITY_ACTIVATION_REQUIRED:'Prepare an approved recipient scope first.', COMMUNITY_OWNER_REQUIRED:'Only the account owner can manage Community Manager.', COMMUNITY_RECHECK_REQUIRED:'The conversation or controls changed. Refresh and prepare a new preview.',
    COMMUNITY_BROADCAST_INVALID:'Use up to 1,200 characters and only {{license_name}} for personalization (up to four times).',
    COMMUNITY_BROADCAST_APPROVAL_REQUIRED:'Approve reusable wording separately before preparing recipients.',
    COMMUNITY_BROADCAST_REUSE_ONLY:'This preview uses your approved reusable wording. Edit the broadcast to change it.',
    COMMUNITY_UNSUBSCRIBE_ACTIVE:'This ULO asked to stop messages. Community planning remains muted.',
    COMMUNITY_STATE_CHANGED:'Another request changed this review. Refresh before continuing.', COMMUNITY_REVIEW_EXPIRED:'This review expired. Refresh and prepare a new preview.',
    COMMUNITY_LIMIT_OR_STATE_CHANGED:'A review limit or recipient protection blocked this preview. Refresh to inspect the current state.',
    COMMUNITY_BINDING_UNAVAILABLE:'This license has no verified current ULO conversation. No preview was prepared.', SIGN_IN_REQUIRED:'Your session expired. Reconnect to continue.',
    COMMUNITY_POLICY_INVALID:'Choose a supported tone and keep unanswered-message timing at seven days or more and the second pause at thirty days or more.',
    COMMUNITY_RESULT_INVALID:'The response could not be verified. Refresh to inspect the current state.' } as Record<string,string>)[key] ?? 'Community review is unavailable. Refresh to inspect the current state.';
}

export type CommunityActivation = {revision:string|null;state:'empty'|'prepared'|'paused'|'expired'|'executor_authority_unverified'|'scheduled'|'active'|'blocked';executorConnected:boolean;liveDispatchEnabled:boolean;reason:'COMMUNITY_EXECUTOR_NOT_CONNECTED'|'COMMUNITY_FINITE_OWNER_AUTHORITY_REQUIRED';scope:null|{jobIds:string[];startsAt:number;expiresAt:number;dailyLimit:number;cumulativeLimit:number}};
export type CommunityActivationCommand = {action:'activate';revision:string|null;acknowledgement:'exact-reviewed-scope-v1'}|{action:'pause';revision:string|null}|{action:'prepare';revision:string|null;jobIds:string[];startsAt:number;expiresAt:number;dailyLimit:number;cumulativeLimit:number};
export async function requestCommunityActivation(command?:CommunityActivationCommand, signal?:AbortSignal, fetcher?:typeof fetch):Promise<CommunityActivation> {
  const v:CommunityActivation=await request(PATH+'/activation',command,signal,fetcher),s=v?.scope;
  if(!v || !(v.revision===null || revision(v.revision)) || !['empty','prepared','paused','expired','executor_authority_unverified','scheduled','active','blocked'].includes(v.state)
    || typeof v.executorConnected!=='boolean' || v.liveDispatchEnabled!==(v.state==='active')
    || (['active','scheduled','blocked'].includes(v.state) && !v.executorConnected)
    || v.reason!==(v.executorConnected?'COMMUNITY_FINITE_OWNER_AUTHORITY_REQUIRED':'COMMUNITY_EXECUTOR_NOT_CONNECTED')
    || (v.state==='empty' ? v.revision!==null || s!==null : v.revision===null || s===null)
    || !(s===null || Array.isArray(s.jobIds) && s.jobIds.length>0 && s.jobIds.length<=25 && s.jobIds.every(hash) && new Set(s.jobIds).size===s.jobIds.length
      && count(s.startsAt) && count(s.expiresAt) && s.expiresAt>s.startsAt && [s.dailyLimit,s.cumulativeLimit].every(n=>count(n) && n>=1 && n<=25)))throw invalid();
  return {revision:v.revision,state:v.state,executorConnected:v.executorConnected,liveDispatchEnabled:v.liveDispatchEnabled,reason:v.reason,scope:s?{jobIds:[...s.jobIds],startsAt:s.startsAt,expiresAt:s.expiresAt,dailyLimit:s.dailyLimit,cumulativeLimit:s.cumulativeLimit}:null};
}
