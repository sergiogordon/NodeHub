import { sessionReadFetch } from "./session-read-cache.ts";
import { LicenseMessagingError } from './bff-client.ts';

export type CommunityBroadcast = { category:'welcome'|'check_in'|'useful_followup'; template:string };
export type CommunityPolicy = { broadcast: CommunityBroadcast | null; tone: 'neutral' | 'warm' | 'concise'; enabled: boolean; paused: boolean; timezone: string; weekdays: number[]; quietStart: string; quietEnd: string; cadenceDays: number; followupDays: number; secondPauseDays: number; sharedCooldownHours: number; perRecipientWeek: number; dailyLimit: number; cumulativeLimit: number; inferenceDailyMicroUsd: number; inferenceCumulativeMicroUsd: number; knowledgeVersion: string };
export type CommunityJob = { reusableBroadcast?: boolean; jobId: string; revision: string; state: string; reason: string; licenseId: string | null; alias: string | null; contactId: string; category: string | null; body: string | null; nextEligibleAt: string | null; createdAt: string; observedAt: string | null; knowledgeVersion: string | null; provenance?: {snapshotId:string;sharedRevisionId:string;tenantRevisionId:string|null;policyIds:string[]}|null; liveDispatchEnabled?: boolean };
export type CommunityStatus = { executorAvailable?:boolean; generationAvailable?: boolean; revision: string | null; policy: CommunityPolicy; jobs: CommunityJob[]; metrics: Record<string, number>; unreadReviews: number; liveDispatchEnabled: boolean; mode: string; killSwitch: boolean; templates: Record<string, string> };
export type CommunityAudience = { recipients: { licenseId: string; alias: string | null }[]; excluded: { licenseId: string; alias: string | null; reason: string }[]; unresolved: number; nextCursor: string | null; checked: number; total: number };
export type CommunityCommand = { action: 'settings'; revision: string | null; policy: CommunityPolicy }
  | { action: 'broadcast'; revision: string | null; broadcast: CommunityBroadcast | null }
  | { action: 'preview'; licenseId: string } | { action: 'review'; jobId: string; revision: string; decision: 'approve' | 'reject' }
  | { action: 'generate'; jobId: string; revision: string; idempotencyKey: string }
  | { action: 'mute'; contactId: string; muted: boolean }
  | { action: 'contact'; contactId: string; muted: boolean; supportHold: boolean };

export type CommunityDraftKind = 'welcome' | 'check_in' | 'useful_followup' | 'inbound_reply' | 'broadcast_item' | 'followup';
export type CommunityDraftState = 'pending' | 'approved' | 'edited' | 'rejected' | 'superseded' | 'sent' | 'failed';
export type CommunityDraft = {
  draftId: string;
  tenantId: string;
  workflowRunId: string | null;
  hookToken: string | null;
  kind: CommunityDraftKind;
  licenseId: string | null;
  licenseAlias: string | null;
  contactId: string | null;
  conversationId: string | null;
  inboundMessageId: string | null;
  inboundPreview: string | null;
  body: string;
  autoBody: string | null;
  state: CommunityDraftState;
  flags: string[];
  context: Record<string, unknown>;
  modelId: string | null;
  generationId: string | null;
  decisionSource: string | null;
  decidedAt: number | null;
  sentMessageId: string | null;
  createdAt: number;
  updatedAt: number;
};

export type CommunityCampaignSegmentType =
  | 'all_eligible'
  | 'license_group'
  | 'low_uptime_offline'
  | 'new_onboarding'
  | 'expiring_leases';
export type CommunityCampaignCopyMode = 'reusable' | 'ai_adapted';
export type CommunityCampaignState = 'draft' | 'running' | 'paused_reconnect' | 'paused' | 'completed' | 'failed';
export type CommunityCampaign = {
  campaignId: string;
  tenantId: string;
  workflowRunId: string | null;
  title: string;
  segment: { type: CommunityCampaignSegmentType; groupName?: string; [key: string]: unknown };
  copyMode: CommunityCampaignCopyMode;
  templateBody: string;
  state: CommunityCampaignState;
  totalCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  createdAt: number;
  updatedAt: number;
};

export type CommunityTicket = {
  ticketId: string;
  tenantId: string;
  workflowRunId: string | null;
  hookToken: string | null;
  licenseId: string | null;
  contactId: string | null;
  conversationId: string | null;
  triggerCode: string;
  summary: string;
  evidence: Record<string, unknown>;
  state: 'open' | 'resolved' | 'handed_back';
  createdAt: number;
  updatedAt: number;
};

export type CommunityBrief = {
  id: string;
  tenantId: string;
  source: string;
  title: string;
  body: string;
  publishedAt: number;
  syncedAt: number;
  revision: number;
  createdAt: number;
};

export type CommunityBriefStatus = {
  latestBrief: CommunityBrief | null;
  isStale: boolean;
};

export type CommunityWebhookConfig = {
  tenantId: string;
  webhookUrl: string;
  enabled: boolean;
  events: string[];
  updatedAt: number;
};

export type CommunityAutonomyTier = 'review' | 'guardrailed' | 'autopilot';
export type CommunityBroadcastAutonomyMode = 'review' | 'confirm';

export type CommunityAutonomySettings = {
  tenantId?: string;
  welcomesMode: CommunityAutonomyTier;
  checkinsMode: CommunityAutonomyTier;
  repliesMode: CommunityAutonomyTier;
  broadcastsMode: CommunityBroadcastAutonomyMode;
  dailyAutoCap: number;
  updatedAt?: number;
};

export type CommunityAutonomyPatch = Partial<
  Pick<
    CommunityAutonomySettings,
    'welcomesMode' | 'checkinsMode' | 'repliesMode' | 'broadcastsMode' | 'dailyAutoCap'
  >
>;

export type CommunityUloDirectoryEntry = {
  contactId: string;
  licenseIds: string[];
  aliases: string[];
  draftCount: number;
  sentCount: number;
  openTicketCount: number;
  totalTicketCount: number;
  muted: boolean;
  optedOut: boolean;
  supportHold: boolean;
  cooldownUntil: number | string | null;
  lastContactedAt: number | string | null;
  note: string;
  tags: string[];
  updatedAt: number | null;
};

export type CommunityAnalyticsModelUsage = {
  modelId: string;
  count: number;
};

export type CommunityAnalytics = {
  days: number;
  totalDrafts: number;
  sentDrafts: number;
  editedDrafts: number;
  rejectedDrafts: number;
  pendingDrafts: number;
  autoSentDrafts: number;
  editRate: number;
  rejectRate: number;
  replyRate: number;
  openTickets: number;
  resolvedTickets: number;
  campaignTotal: number;
  campaignSent: number;
  campaignSkipped: number;
  campaignFailed: number;
  modelUsage: CommunityAnalyticsModelUsage[];
};

export type CommunityWorkflowStatus = {
  enabled: boolean;
  generationAvailable: boolean;
  drafts: CommunityDraft[];
  campaigns: CommunityCampaign[];
  tickets: CommunityTicket[];
  latestBrief: (CommunityBrief & { isStale?: boolean }) | null;
  briefIsStale?: boolean;
  webhookConfig: CommunityWebhookConfig | null;
  autonomy?: CommunityAutonomySettings | null;
  analytics?: CommunityAnalytics | null;
};

export type CommunityDraftLint = {
  ok: boolean;
  flags: string[];
  sentenceCount: number;
  urls: string[];
  repeatedUrls: string[];
  sergsCall: boolean;
};

export type CreateCommunityCampaignInput = {
  title: string;
  segment: { type: CommunityCampaignSegmentType; groupName?: string };
  copyMode: CommunityCampaignCopyMode;
  templateBody: string;
};

const PATH = '/api/licenses/messaging/broadcast/community';
const WORKFLOW_BASE = '/api/community';
const invalid = () => new LicenseMessagingError('COMMUNITY_RESULT_INVALID', 502);
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const revision = (v: unknown) => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v);
const code = (v: unknown) => typeof v === 'string' && /^[A-Z_]{1,80}$/.test(v);
const count = (v: unknown) => Number.isSafeInteger(v) && Number(v) >= 0;
const time = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
const id = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(v);
const text = (v: unknown, limit: number) => typeof v === 'string' && v.length <= limit;

export function maskLicenseId(licenseId: string | null | undefined): string {
  const raw = String(licenseId ?? '').trim();
  if (!raw) return '—';
  if (raw.length <= 10) return raw;
  return `${raw.slice(0, 6)}…${raw.slice(-4)}`;
}

const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;
const SERGS_CALL_RE = /\b(refund|back ?pay|compensat(?:e|ion)|missed[- ]week|make-?up|gift|payout address|paypal address|usdc address|approve (?:my|the) claim|pay (?:my|the) claim|reject (?:my|the) claim)\b/i;
const ROBOTIC_PHRASES_RE = /\b(kindly|please be advised|per our|i understand your concern|thank you for your inquiry|cannot promise|your uptime was)\b/i;
const KEEP_NODES_RUNNING_RE = /\bkeep your nodes running\b/i;
const PASS_IT_ALONG_RE = /\b(pass it along|pass this along|pass that along|forward (?:this|it) to unetwork)\b/i;
const TELEGRAM_OR_MOD_RE = /\b(telegram|tg group|tg chat|mod said|moderator|insider uno)\b/i;

function normalizeUrl(raw: string) {
  return raw.replace(/[.,!?;:]+$/, '').toLowerCase();
}

export function lintCommunityDraftClient(
  body: string,
  context: {
    inboundText?: string;
    recentBodies?: string[];
    isWithdrawal?: boolean;
    briefIsStale?: boolean;
  } = {},
): CommunityDraftLint {
  const trimmed = body.trim();
  const flags: string[] = [];
  const rawUrls = trimmed.match(URL_REGEX) ?? [];
  const urls = rawUrls.map((raw) => ({ raw, normalized: normalizeUrl(raw) }));
  const withoutUrls = trimmed.replace(URL_REGEX, 'URL').trim();
  const sentenceCount = withoutUrls
    ? withoutUrls.split(/[.!?]+(?:\s+|$)/).map((s) => s.trim()).filter(Boolean).length
    : 0;
  const maxSentences = context.isWithdrawal || urls.length > 0 ? 5 : 4;

  if (!trimmed) {
    flags.push('empty_body');
  } else {
    if (sentenceCount < 2) flags.push('sentence_count_low');
    if (sentenceCount > maxSentences) flags.push('sentence_count_high');
  }
  if (/[—–]/.test(trimmed) || /\s-\s/.test(trimmed)) flags.push('forbidden_dash');
  if (trimmed.includes(';')) flags.push('forbidden_semicolon');
  if (/[\u2018\u2019\u201C\u201D]/.test(trimmed)) flags.push('curly_quotes');
  if (ROBOTIC_PHRASES_RE.test(trimmed)) flags.push('robotic_phrase');
  if (KEEP_NODES_RUNNING_RE.test(trimmed)) flags.push('forbidden_keep_nodes_running');
  if (PASS_IT_ALONG_RE.test(trimmed)) flags.push('forbidden_pass_it_along');
  if (TELEGRAM_OR_MOD_RE.test(trimmed)) flags.push('telegram_or_mod_reference');
  if (urls.some((u) => u.raw.endsWith('.'))) flags.push('period_after_url');

  const recentUrls = new Set<string>();
  for (const prev of context.recentBodies ?? []) {
    for (const match of prev.match(URL_REGEX) ?? []) {
      recentUrls.add(normalizeUrl(match));
    }
  }
  const repeatedUrls = urls.filter((u) => recentUrls.has(u.normalized)).map((u) => u.normalized);
  if (repeatedUrls.length > 0) flags.push('repeated_link');

  const sergsCall = SERGS_CALL_RE.test(context.inboundText ?? '') || SERGS_CALL_RE.test(trimmed);
  if (sergsCall) flags.push('sergs_call');
  if (context.briefIsStale) flags.push('brief_stale');

  return {
    ok: flags.length === 0,
    flags: [...new Set(flags)],
    sentenceCount,
    urls: urls.map((u) => u.normalized),
    repeatedUrls,
    sergsCall,
  };
}

function broadcast(value: CommunityBroadcast | null | undefined): CommunityBroadcast | null {
  if (value == null) return null;
  if (!['welcome','check_in','useful_followup'].includes(value.category) || !text(value.template,1200) || !value.template.trim()
    || /[{}]/.test(value.template.replaceAll('{{license_name}}','')) || value.template.split('{{license_name}}').length>5) throw invalid();
  return {category:value.category,template:value.template};
}
function job(value: CommunityJob): CommunityJob {
  const p=value?.provenance;
  if (!value || (value.reusableBroadcast !== undefined && typeof value.reusableBroadcast !== 'boolean') || !hash(value.jobId) || !revision(value.revision) || !hash(value.contactId) || !code(value.reason)
    || !['review','approved','rejected','suppressed','dispatching','unconfirmed','verified','pending','edited','sent','failed','superseded'].includes(value.state)
    || (value.liveDispatchEnabled !== undefined && typeof value.liveDispatchEnabled !== 'boolean')
    || !(value.licenseId === null || id(value.licenseId)) || !(value.alias === null || text(value.alias,120))
    || !(value.body === null || text(value.body,5000)) || !(value.category === null || ['welcome','check_in','useful_followup','inbound_reply','broadcast_item','followup'].includes(value.category))
    || !time(value.createdAt) || !(value.nextEligibleAt === null || time(value.nextEligibleAt)) || !(value.observedAt === null || time(value.observedAt))
    || !(value.knowledgeVersion === null || text(value.knowledgeVersion, 80))
    || (p!=null && (!text(p.snapshotId,160) || !text(p.sharedRevisionId,160) || !(p.tenantRevisionId===null || text(p.tenantRevisionId,160)) || !Array.isArray(p.policyIds) || p.policyIds.length>32 || !p.policyIds.every(id)))) throw invalid();
  return { reusableBroadcast:value.reusableBroadcast===true, jobId: value.jobId, revision: value.revision, contactId: value.contactId, state: value.state, reason: value.reason, licenseId: value.licenseId, alias: value.alias,
    body: value.body, category: value.category, createdAt: value.createdAt, nextEligibleAt: value.nextEligibleAt, observedAt: value.observedAt, knowledgeVersion: value.knowledgeVersion,
    provenance:p?{snapshotId:p.snapshotId,sharedRevisionId:p.sharedRevisionId,tenantRevisionId:p.tenantRevisionId,policyIds:[...p.policyIds]}:null,liveDispatchEnabled: Boolean(value.liveDispatchEnabled) };
}
function status(value: CommunityStatus): CommunityStatus {
  const p = value?.policy;
  if (!value || (value.executorAvailable !== undefined && typeof value.executorAvailable !== 'boolean') || (value.generationAvailable !== undefined && typeof value.generationAvailable !== 'boolean') || value.liveDispatchEnabled !== false || value.mode !== 'human_review' || typeof value.killSwitch !== 'boolean'
    || !(value.revision === null || revision(value.revision)) || !Array.isArray(value.jobs) || value.jobs.length > 200 || !count(value.unreadReviews)
    || !value.metrics || Object.values(value.metrics).some(v => !count(v)) || !p || typeof p.enabled !== 'boolean' || typeof p.paused !== 'boolean'
    || !['neutral','warm','concise'].includes(p.tone ?? 'neutral') || !text(p.timezone,80) || !Array.isArray(p.weekdays) || p.weekdays.length < 1 || p.weekdays.length > 7 || p.weekdays.some(v => !count(v) || v > 6)
    || [p.cadenceDays,p.followupDays,p.secondPauseDays,p.sharedCooldownHours,p.perRecipientWeek,p.dailyLimit,p.cumulativeLimit,p.inferenceDailyMicroUsd,p.inferenceCumulativeMicroUsd].some(v => !count(v))
    || p.followupDays < 7 || p.followupDays > 90 || p.secondPauseDays < 30 || p.secondPauseDays > 365
    || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.quietStart) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(p.quietEnd) || !text(p.knowledgeVersion, 80)
    || !value.templates || Object.keys(value.templates).sort().join(',') !== 'check_in,useful_followup,welcome' || Object.values(value.templates).some(v => !text(v,5000))) throw invalid();
  return { executorAvailable:value.executorAvailable===true,generationAvailable:value.generationAvailable===true, revision: value.revision, policy: { broadcast:broadcast(p.broadcast),tone:p.tone ?? 'neutral',enabled:p.enabled,paused:p.paused,timezone:p.timezone,weekdays:[...p.weekdays],quietStart:p.quietStart,quietEnd:p.quietEnd,
    cadenceDays:p.cadenceDays,followupDays:p.followupDays,secondPauseDays:p.secondPauseDays,sharedCooldownHours:p.sharedCooldownHours,perRecipientWeek:p.perRecipientWeek,
    dailyLimit:p.dailyLimit,cumulativeLimit:p.cumulativeLimit,inferenceDailyMicroUsd:p.inferenceDailyMicroUsd,inferenceCumulativeMicroUsd:p.inferenceCumulativeMicroUsd,knowledgeVersion:p.knowledgeVersion },
    jobs: value.jobs.map(job), unreadReviews: value.unreadReviews, metrics: { ...value.metrics }, mode: value.mode, killSwitch: value.killSwitch,
    liveDispatchEnabled: value.liveDispatchEnabled, templates: { welcome:value.templates.welcome,check_in:value.templates.check_in,useful_followup:value.templates.useful_followup } };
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

async function workflowRequest<T>(
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; signal?: AbortSignal; fetcher?: typeof fetch } = {},
): Promise<T> {
  const { method = 'GET', body, signal, fetcher = fetch } = options;
  const requestSignal = AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])]);
  requestSignal.throwIfAborted();
  const response = await fetcher(path, {
    method,
    credentials: 'same-origin',
    cache: 'no-store',
    signal: requestSignal,
    headers: {
      accept: 'application/json',
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const errorCode = payload?.error?.code ?? payload?.error ?? 'COMMUNITY_STORAGE_UNAVAILABLE';
    throw new LicenseMessagingError(typeof errorCode === 'string' ? errorCode : 'COMMUNITY_STORAGE_UNAVAILABLE', response.status);
  }
  if (payload && typeof payload === 'object' && 'ok' in payload) {
    if (payload.ok !== true) throw invalid();
    return ('data' in payload ? payload.data : payload) as T;
  }
  return payload as T;
}

export async function requestCommunity(command?: CommunityCommand, signal?: AbortSignal, fetcher?: typeof fetch): Promise<CommunityStatus | CommunityJob> {
  const value = await request(PATH,command,signal,fetcher);
  return command?.action === 'review' || command?.action === 'preview' || command?.action === 'generate' ? job(value) : status(value);
}
export async function requestCommunityAudience(cursor: string | null, signal?: AbortSignal, fetcher?: typeof fetch): Promise<CommunityAudience> {
  const value: CommunityAudience = await request(PATH + '/audience' + (cursor ? '?cursor=' + encodeURIComponent(cursor) : ''),undefined,signal,fetcher);
  if (!value || !Array.isArray(value.recipients) || value.recipients.length > 200 || value.recipients.some(r => !id(r.licenseId) || !(r.alias === null || text(r.alias,120)))
    || !Array.isArray(value.excluded) || value.excluded.length > 200 || value.excluded.some(r => !id(r.licenseId) || !code(r.reason) || !(r.alias === null || text(r.alias,120)))
    || !(value.nextCursor === null || id(value.nextCursor)) || !count(value.checked) || value.checked > 400 || !count(value.total) || !count(value.unresolved)
    || value.recipients.length + value.excluded.length + value.unresolved !== value.checked) throw invalid();
  return { recipients:value.recipients.map(r => ({licenseId:r.licenseId,alias:r.alias})),excluded:value.excluded.map(r => ({licenseId:r.licenseId,alias:r.alias,reason:r.reason})),
    nextCursor:value.nextCursor,checked:value.checked,total:value.total,unresolved:value.unresolved };
}
export async function requestCommunitySummary(signal?: AbortSignal) {
  const value = await request(PATH + '/summary',undefined,signal);
  if (!value || !count(value.unreadReviews) || typeof value.liveDispatchEnabled !== 'boolean') throw invalid();
  return { unreadReviews: value.unreadReviews as number };
}

export async function fetchCommunityWorkflowStatus(signal?: AbortSignal, fetcher?: typeof fetch): Promise<CommunityWorkflowStatus> {
  return workflowRequest<CommunityWorkflowStatus>(`${WORKFLOW_BASE}/status`, { method: 'GET', signal, fetcher });
}

export async function triggerCommunitySweep(signal?: AbortSignal, fetcher?: typeof fetch): Promise<{ runId: string }> {
  return workflowRequest<{ runId: string }>(`${WORKFLOW_BASE}/sweep`, { method: 'POST', body: {}, signal, fetcher });
}

export async function decideCommunityDraft(
  draftId: string,
  payload: { decision: 'approve' | 'edit' | 'reject'; body?: string },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ draft: CommunityDraft; lint?: CommunityDraftLint }> {
  return workflowRequest<{ draft: CommunityDraft; lint?: CommunityDraftLint }>(
    `${WORKFLOW_BASE}/drafts/${encodeURIComponent(draftId)}/decide`,
    { method: 'POST', body: payload, signal, fetcher },
  );
}

export async function createCommunityCampaign(
  payload: CreateCommunityCampaignInput,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ campaign: CommunityCampaign; started?: boolean; requiresConfirmation?: boolean }> {
  return workflowRequest<{ campaign: CommunityCampaign; started?: boolean; requiresConfirmation?: boolean }>(`${WORKFLOW_BASE}/campaigns`, {
    method: 'POST',
    body: payload,
    signal,
    fetcher,
  });
}

export async function controlCommunityCampaign(
  campaignId: string,
  action: 'start' | 'pause' | 'resume',
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ campaign: CommunityCampaign }> {
  return workflowRequest<{ campaign: CommunityCampaign }>(
    `${WORKFLOW_BASE}/campaigns/${encodeURIComponent(campaignId)}/control`,
    { method: 'POST', body: action === 'start' ? { action, confirm: true } : { action }, signal, fetcher },
  );
}

export async function resolveCommunityTicket(
  ticketId: string,
  payload: { action: 'resolve' | 'hand_back'; note?: string },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ ticket: CommunityTicket }> {
  return workflowRequest<{ ticket: CommunityTicket }>(
    `${WORKFLOW_BASE}/tickets/${encodeURIComponent(ticketId)}/resolve`,
    { method: 'POST', body: payload, signal, fetcher },
  );
}

export async function fetchCommunityBrief(signal?: AbortSignal, fetcher?: typeof fetch): Promise<CommunityBriefStatus> {
  return workflowRequest<CommunityBriefStatus>(`${WORKFLOW_BASE}/brief`, { method: 'GET', signal, fetcher });
}

export async function saveCommunityBrief(
  payload: { title: string; body: string; publishedAt?: number; source?: string },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<CommunityBriefStatus> {
  return workflowRequest<CommunityBriefStatus>(`${WORKFLOW_BASE}/brief`, {
    method: 'POST',
    body: payload,
    signal,
    fetcher,
  });
}

export async function fetchCommunityWebhook(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ webhook: CommunityWebhookConfig | null }> {
  return workflowRequest<{ webhook: CommunityWebhookConfig | null }>(`${WORKFLOW_BASE}/webhook`, {
    method: 'GET',
    signal,
    fetcher,
  });
}

export async function saveCommunityWebhook(
  payload: { webhookUrl: string; enabled: boolean; events?: string[] },
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ webhook: CommunityWebhookConfig }> {
  return workflowRequest<{ webhook: CommunityWebhookConfig }>(`${WORKFLOW_BASE}/webhook`, {
    method: 'PUT',
    body: payload,
    signal,
    fetcher,
  });
}

export async function testCommunityWebhook(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ dispatched: boolean; ok?: boolean; status?: number; reason?: string }> {
  return workflowRequest<{ dispatched: boolean; ok?: boolean; status?: number; reason?: string }>(
    `${WORKFLOW_BASE}/webhook`,
    { method: 'POST', body: {}, signal, fetcher },
  );
}

function normalizeAutonomyTier(value: unknown): CommunityAutonomyTier {
  return value === 'guardrailed' || value === 'autopilot' ? value : 'review';
}

function normalizeAutonomy(raw: unknown): CommunityAutonomySettings {
  const src = (raw && typeof raw === 'object' && 'autonomy' in raw ? (raw as Record<string, unknown>).autonomy : raw) as Record<string, unknown> | null | undefined;
  const broadcastsRaw = src?.broadcastsMode ?? src?.broadcasts_mode;
  const capRaw = Number(src?.dailyAutoCap ?? src?.daily_auto_cap ?? 10);
  return {
    tenantId: typeof src?.tenantId === 'string' ? src.tenantId : typeof src?.tenant_id === 'string' ? src.tenant_id : undefined,
    welcomesMode: normalizeAutonomyTier(src?.welcomesMode ?? src?.welcomes_mode),
    checkinsMode: normalizeAutonomyTier(src?.checkinsMode ?? src?.checkins_mode),
    repliesMode: normalizeAutonomyTier(src?.repliesMode ?? src?.replies_mode),
    broadcastsMode: broadcastsRaw === 'confirm' ? 'confirm' : 'review',
    dailyAutoCap: Number.isFinite(capRaw) ? Math.max(0, Math.min(100, Math.trunc(capRaw))) : 10,
    updatedAt: typeof src?.updatedAt === 'number' ? src.updatedAt : typeof src?.updated_at === 'number' ? src.updated_at : undefined,
  };
}

export async function fetchCommunityAutonomy(
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<CommunityAutonomySettings> {
  const res = await workflowRequest<unknown>(`${WORKFLOW_BASE}/autonomy`, { method: 'GET', signal, fetcher });
  return normalizeAutonomy(res);
}

export async function saveCommunityAutonomy(
  patch: CommunityAutonomyPatch,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<CommunityAutonomySettings> {
  const res = await workflowRequest<unknown>(`${WORKFLOW_BASE}/autonomy`, {
    method: 'PUT',
    body: patch,
    signal,
    fetcher,
  });
  return normalizeAutonomy(res);
}

function normalizeDirectoryEntry(raw: Record<string, unknown>): CommunityUloDirectoryEntry {
  const licenseIds = Array.isArray(raw.licenseIds)
    ? raw.licenseIds.filter((v): v is string => typeof v === 'string')
    : Array.isArray(raw.licenses)
      ? raw.licenses.filter((v): v is string => typeof v === 'string')
      : [];
  const aliases = Array.isArray(raw.aliases) ? raw.aliases.filter((v): v is string => typeof v === 'string') : [];
  const tags = Array.isArray(raw.tags) ? raw.tags.filter((v): v is string => typeof v === 'string') : [];
  return {
    contactId: String(raw.contactId ?? raw.contact_id ?? ''),
    licenseIds,
    aliases,
    draftCount: Number(raw.draftCount ?? raw.draft_count ?? 0) || 0,
    sentCount: Number(raw.sentCount ?? raw.sent_count ?? 0) || 0,
    openTicketCount: Number(raw.openTicketCount ?? raw.open_ticket_count ?? 0) || 0,
    totalTicketCount: Number(raw.totalTicketCount ?? raw.total_ticket_count ?? 0) || 0,
    muted: Boolean(raw.muted),
    optedOut: Boolean(raw.optedOut ?? raw.opted_out ?? raw.stopActive),
    supportHold: Boolean(raw.supportHold ?? raw.support_hold),
    cooldownUntil: (raw.cooldownUntil ?? raw.cooldown_until ?? null) as number | string | null,
    lastContactedAt: (raw.lastContactedAt ?? raw.last_contacted_at ?? null) as number | string | null,
    note: typeof raw.note === 'string' ? raw.note : '',
    tags,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : typeof raw.updated_at === 'number' ? raw.updated_at : null,
  };
}

export async function fetchUloDirectory(
  search?: string,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<CommunityUloDirectoryEntry[]> {
  const query = search?.trim() ? `?search=${encodeURIComponent(search.trim())}` : '';
  const res = await workflowRequest<unknown>(`${WORKFLOW_BASE}/directory${query}`, { method: 'GET', signal, fetcher });
  const list = Array.isArray(res)
    ? res
    : res && typeof res === 'object' && Array.isArray((res as Record<string, unknown>).directory)
      ? ((res as Record<string, unknown>).directory as unknown[])
      : res && typeof res === 'object' && Array.isArray((res as Record<string, unknown>).items)
        ? ((res as Record<string, unknown>).items as unknown[])
        : [];
  return list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map(normalizeDirectoryEntry);
}

export async function saveUloNote(
  contactId: string,
  note: string,
  tags: string[] = [],
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<{ contactId: string; note: string; tags: string[]; updatedAt: number | null }> {
  const res = await workflowRequest<Record<string, unknown>>(`${WORKFLOW_BASE}/directory`, {
    method: 'PUT',
    body: { contactId, note, tags },
    signal,
    fetcher,
  });
  const src = (res?.entry && typeof res.entry === 'object' ? res.entry : res) as Record<string, unknown>;
  return {
    contactId: String(src?.contactId ?? src?.contact_id ?? contactId),
    note: typeof src?.note === 'string' ? src.note : note,
    tags: Array.isArray(src?.tags) ? src.tags.filter((v): v is string => typeof v === 'string') : tags,
    updatedAt: typeof src?.updatedAt === 'number' ? src.updatedAt : Date.now(),
  };
}

function normalizeAnalytics(raw: unknown, fallbackDays: number): CommunityAnalytics {
  const src = (raw && typeof raw === 'object' && 'analytics' in raw ? (raw as Record<string, unknown>).analytics : raw) as Record<string, unknown> | null | undefined;
  const rawModels = Array.isArray(src?.modelUsage)
    ? src.modelUsage
    : Array.isArray(src?.models)
      ? src.models
      : [];
  const modelUsage: CommunityAnalyticsModelUsage[] = rawModels
    .filter((m): m is Record<string, unknown> => Boolean(m && typeof m === 'object'))
    .map((m) => ({
      modelId: String(m.modelId ?? m.model_id ?? 'unknown'),
      count: Number(m.count ?? 0) || 0,
    }));

  return {
    days: Number(src?.days ?? fallbackDays) || fallbackDays,
    totalDrafts: Number(src?.totalDrafts ?? src?.total_drafts ?? 0) || 0,
    sentDrafts: Number(src?.sentDrafts ?? src?.sent_drafts ?? 0) || 0,
    editedDrafts: Number(src?.editedDrafts ?? src?.edited_drafts ?? 0) || 0,
    rejectedDrafts: Number(src?.rejectedDrafts ?? src?.rejected_drafts ?? 0) || 0,
    pendingDrafts: Number(src?.pendingDrafts ?? src?.pending_drafts ?? 0) || 0,
    autoSentDrafts: Number(src?.autoSentDrafts ?? src?.auto_sent_drafts ?? 0) || 0,
    editRate: Number(src?.editRate ?? src?.edit_rate ?? 0) || 0,
    rejectRate: Number(src?.rejectRate ?? src?.reject_rate ?? 0) || 0,
    replyRate: Number(src?.replyRate ?? src?.reply_rate ?? 0) || 0,
    openTickets: Number(src?.openTickets ?? src?.open_tickets ?? 0) || 0,
    resolvedTickets: Number(src?.resolvedTickets ?? src?.resolved_tickets ?? 0) || 0,
    campaignTotal: Number(src?.campaignTotal ?? src?.campaign_total ?? 0) || 0,
    campaignSent: Number(src?.campaignSent ?? src?.campaign_sent ?? 0) || 0,
    campaignSkipped: Number(src?.campaignSkipped ?? src?.campaign_skipped ?? 0) || 0,
    campaignFailed: Number(src?.campaignFailed ?? src?.campaign_failed ?? 0) || 0,
    modelUsage,
  };
}

export async function fetchCommunityAnalytics(
  days = 30,
  signal?: AbortSignal,
  fetcher?: typeof fetch,
): Promise<CommunityAnalytics> {
  const res = await workflowRequest<unknown>(`${WORKFLOW_BASE}/analytics?days=${encodeURIComponent(String(days))}`, {
    method: 'GET',
    signal,
    fetcher,
  });
  return normalizeAnalytics(res, days);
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
