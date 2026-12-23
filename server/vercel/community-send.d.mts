export interface CommunityMetrics {
  licenseId: string;
  readAt: string;
  performanceFound: boolean;
  uptime7d: number | null;
  ups24hMicros: number | null;
  ups7dMicros: number | null;
}

export interface CommunityMessageItem {
  id: string;
  senderUserId: string;
  direction: "inbound" | "outbound";
  body: string;
  sentAt: string | null;
  readAt: string | null;
}

export interface CommunityThreadContext {
  tenantId: string;
  subjectId: string;
  licenseId: string;
  licenseAlias: string | null;
  leaseId: string;
  conversationId: string | null;
  uloUserId: string | null;
  eligible: boolean;
  eligibilityReason: string | null;
  metrics: CommunityMetrics | null;
  messages: CommunityMessageItem[];
  latestMessageId: string | null;
  latestMessageAt: string | null;
}

export interface DueCheckinUlo {
  licenseId: string;
  licenseAlias: string | null;
  conversationId: string | null;
  lastContactAt: number | null;
  metrics: CommunityMetrics | null;
}

export interface SendOneToOneResult {
  ok: boolean;
  state: "sent" | "unconfirmed" | "thread_head_changed" | "already_claimed_or_closed" | "kill_switch";
  licenseId?: string;
  leaseId?: string;
  conversationId?: string | null;
  messageId?: string;
  sentAt?: string;
  latestMessageId?: string | null;
  status?: number | null;
  code?: string | null;
  retryAfterMs?: number | null;
  evidence?: import("./community-evidence.mjs").DispatchEvidence;
}

export interface SendBroadcastChunkResult {
  ok: boolean;
  rateLimited?: boolean;
  killSwitch?: boolean;
  retryAfterMs?: number;
  code?: string;
  sentCount?: number;
  confirmed?: { leaseId: string; messageId: string; sentAt: string }[];
  /** Pre-POST dispatch evidence per lease (persist it; reconcile uses it). */
  evidence?: Record<string, import("./community-evidence.mjs").DispatchEvidence>;
  /** Leases not posted because their conversation could not be baselined. */
  unverifiableLeaseIds?: string[];
  gated?: boolean;
  state?: string;
  optInRefused?: boolean;
  /** Leases whose delivery is CONFIRMED by readback (or already delivered). */
  deliveredLeaseIds?: string[];
  /** Posted but not verified: never mark sent, never blindly re-POST. */
  unconfirmedLeaseIds?: string[];
  /** Requested leases that do not belong to the tenant / are not messageable. */
  ineligibleLeaseIds?: string[];
}

export interface ResolvedRecipient {
  leaseId: string;
  licenseId: string;
  conversationId: string | null;
  alias: string | null;
}
export function communityDispatchGate(env?: NodeJS.ProcessEnv, options?: { tenantId?: string | null }): { ok: true } | { ok: false; state: string; code: string };
export function resolveTenantRecipients(options: {
  tenantId: string;
  leaseIds?: string[];
  env?: NodeJS.ProcessEnv;
  runtime?: unknown;
}): Promise<{ allowed: ResolvedRecipient[]; rejected: string[] }>;

export function openCommunityDb(env?: NodeJS.ProcessEnv): Promise<any>;
export function openCommunityRuntime(options?: Record<string, unknown>): Promise<any>;
export function loadCommunityThreadContext(options: {
  tenantId: string;
  licenseId: string;
  conversationId?: string | null;
  env?: NodeJS.ProcessEnv;
  runtime?: unknown;
}): Promise<CommunityThreadContext>;
export function loadDueCheckinUlos(options: {
  tenantId: string;
  slotKey?: string;
  cooldownMs?: number;
  limit?: number;
  env?: NodeJS.ProcessEnv;
  runtime?: unknown;
  now?: number;
}): Promise<DueCheckinUlo[]>;
export function sendCommunityOneToOne(options: {
  tenantId: string;
  licenseId: string;
  conversationId?: string | null;
  body: string;
  expectedHeadMessageId?: string | null;
  draftId?: string | null;
  recordAttempt?: ((a: { evidence: import("./community-evidence.mjs").DispatchEvidence }) => Promise<void>) | null;
  excludeMessageIds?: Iterable<string>;
  overlapping?: boolean;
  env?: NodeJS.ProcessEnv;
  runtime?: unknown;
  now?: () => number;
}): Promise<SendOneToOneResult>;
export function sendBroadcastChunk(options: {
  tenantId: string;
  leaseIds: string[];
  body: string;
  recordAttempt?: ((a: { dispatchId: string; startedAt: number; evidence: Record<string, import("./community-evidence.mjs").DispatchEvidence> }) => Promise<void>) | null;
  excludeMessageIds?: Iterable<string>;
  overlappingLeaseIds?: string[];
  env?: NodeJS.ProcessEnv;
  runtime?: unknown;
  now?: () => number;
}): Promise<SendBroadcastChunkResult>;
export function confirmBroadcastDelivery(options: {
  tenantId: string;
  items?: { leaseId: string; body: string; evidence: import("./community-evidence.mjs").DispatchEvidence | null }[];
  excludeMessageIds?: Iterable<string>;
  overlappingLeaseIds?: string[];
  env?: NodeJS.ProcessEnv;
  runtime?: unknown;
  now?: () => number;
}): Promise<{
  deliveredLeaseIds: string[];
  confirmed: { leaseId: string; messageId: string; sentAt: string }[];
  unconfirmed: { leaseId: string; reason: string }[];
}>;
