export type BriefRecord = CmBrief;
export type DraftRecord = CmDraft;
export type CampaignRecord = CmCampaign;
export type CampaignRecipientRecord = CmCampaignRecipient;
export type TicketRecord = CmTicket;
export type WebhookConfigRecord = CmWebhookConfig;

export interface CmBrief {
  id: string;
  tenantId: string;
  source: string;
  title: string;
  body: string;
  publishedAt: number;
  syncedAt: number;
  revision: number;
  createdAt: number;
}

export interface CmDraft {
  draftId: string;
  tenantId: string;
  workflowRunId: string | null;
  hookToken: string | null;
  kind: string;
  licenseId: string | null;
  licenseAlias: string | null;
  contactId: string | null;
  conversationId: string | null;
  inboundMessageId: string | null;
  inboundPreview: string | null;
  body: string;
  autoBody: string | null;
  state: string;
  flags: string[];
  context: Record<string, unknown>;
  modelId: string | null;
  generationId: string | null;
  decisionSource: string | null;
  decidedAt: number | null;
  sentMessageId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CmCampaign {
  campaignId: string;
  tenantId: string;
  workflowRunId: string | null;
  title: string;
  segment: Record<string, unknown>;
  copyMode: string;
  templateBody: string;
  state: string;
  totalCount: number;
  sentCount: number;
  skippedCount: number;
  failedCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CmCampaignRecipient {
  campaignId: string;
  tenantId: string;
  leaseId: string;
  contactId: string | null;
  licenseAlias: string | null;
  body: string | null;
  state: string;
  messageId: string | null;
  error: string | null;
  updatedAt: number;
}

export interface CmTicket {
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
  state: string;
  createdAt: number;
  updatedAt: number;
}

export interface CmWebhookConfig {
  tenantId: string;
  webhookUrl: string;
  enabled: boolean;
  events: string[];
  updatedAt: number;
}

export type AutonomyMode = "review" | "guardrailed" | "autopilot";
export type BroadcastAutonomyMode = "review" | "confirm";

export interface CmAutonomySettings {
  tenantId: string;
  welcomesMode: AutonomyMode;
  checkinsMode: AutonomyMode;
  repliesMode: AutonomyMode;
  broadcastsMode: BroadcastAutonomyMode;
  dailyAutoCap: number;
  updatedAt: number | null;
}

export interface CmUloDirectoryEntry {
  contactId: string;
  licenseId: string | null;
  licenseAlias: string | null;
  conversationId: string | null;
  note: string;
  tags: string[];
  draftCount: number;
  sentCount: number;
  pendingDraftCount: number;
  openTicketCount: number;
  resolvedTicketCount: number;
  lastDraftAt: number | null;
  lastSentAt: number | null;
  lastActivityAt: number | null;
  hasContactRecord: boolean;
}

export interface CmUloNote {
  tenantId: string;
  contactId: string;
  note: string;
  tags: string[];
  updatedAt: number;
}

export interface CmAnalytics {
  days: number;
  drafts: {
    total: number;
    pending: number;
    sent: number;
    rejected: number;
    edited: number;
    guardrailedAutoSent: number;
    editRate: number;
    replyRate: number;
    byKind: Record<string, number>;
    byDecisionSource: Record<string, number>;
  };
  tickets: {
    total: number;
    open: number;
    resolved: number;
  };
  campaigns: {
    total: number;
    completed: number;
    delivery: {
      totalCount: number;
      sentCount: number;
      skippedCount: number;
      failedCount: number;
    };
  };
  aiUsage: {
    totalGenerations: number;
    byModel: Array<{ modelId: string; count: number; sentCount: number }>;
  };
}

export function maskLicenseId(licenseId: string): string;
export function buildApprovalCardPayload(input: {
  event: string;
  tenantId: string;
  draft?: Partial<CmDraft> | null;
  ticket?: Partial<CmTicket> | null;
}): Record<string, unknown>;

export function upsertBrief(
  db: any,
  brief: Partial<CmBrief> & { tenantId: string },
): Promise<CmBrief>;
export function getLatestBrief(db: any, tenantId: string): Promise<CmBrief | null>;
export function listBriefs(db: any, tenantId: string, options?: { limit?: number }): Promise<CmBrief[]>;

export function createDraft(db: any, draft: Partial<CmDraft> & { tenantId: string; kind: string; body: string }): Promise<CmDraft>;
export function getDraft(db: any, tenantId: string, draftId: string): Promise<CmDraft | null>;
export function getDraftByHookToken(db: any, tenantId: string, hookToken: string): Promise<CmDraft | null>;
export function listDrafts(db: any, tenantId: string, options?: { state?: string | null; kind?: string | null; limit?: number }): Promise<CmDraft[]>;
export function updateDraftDecision(
  db: any,
  tenantId: string,
  draftId: string,
  patch: { state: string; body?: string | null; decisionSource?: string | null; sentMessageId?: string | null; decidedAt?: number },
): Promise<CmDraft | null>;

export function transitionDraft(
  db: any,
  tenantId: string,
  draftId: string,
  fromStates: string | string[],
  patch: { state: string; body?: string | null; decisionSource?: string | null; sentMessageId?: string | null; decidedAt?: number },
): Promise<boolean>;

export function createCampaign(
  db: any,
  campaign: Partial<CmCampaign> & { tenantId: string; title: string },
): Promise<CmCampaign>;
export function getCampaign(db: any, tenantId: string, campaignId: string): Promise<CmCampaign | null>;
export function listCampaigns(db: any, tenantId: string, options?: { state?: string | null; limit?: number }): Promise<CmCampaign[]>;
export function updateCampaignState(
  db: any,
  tenantId: string,
  campaignId: string,
  patch?: Partial<Pick<CmCampaign, "workflowRunId" | "state" | "totalCount" | "sentCount" | "skippedCount" | "failedCount">>,
): Promise<CmCampaign | null>;
export function upsertCampaignRecipients(
  db: any,
  campaignId: string,
  tenantId: string,
  recipients?: Array<Partial<CmCampaignRecipient> & { leaseId: string }>,
): Promise<void>;
export function listCampaignRecipients(
  db: any,
  tenantId: string,
  campaignId: string,
  options?: { state?: string | null; limit?: number },
): Promise<CmCampaignRecipient[]>;
export function claimCampaignRecipients(db: any, tenantId: string, campaignId: string, leaseIds: string[]): Promise<string[]>;
export function listOtherAttempts(db: any, tenantId: string, campaignId: string, leaseIds: string[]): Promise<{ overlappingLeaseIds: string[]; creditedMessageIds: string[] }>;
export function releaseCampaignRecipients(db: any, tenantId: string, campaignId: string, leaseIds: string[]): Promise<void>;
export function updateCampaignRecipient(
  db: any,
  tenantId: string,
  campaignId: string,
  leaseId: string,
  patch?: Partial<Pick<CmCampaignRecipient, "state" | "body" | "messageId" | "error">>,
): Promise<void>;

export function createTicket(
  db: any,
  ticket: Partial<CmTicket> & { tenantId: string; triggerCode: string; summary: string },
): Promise<CmTicket>;
export function getTicket(db: any, tenantId: string, ticketId: string): Promise<CmTicket | null>;
export function listTickets(db: any, tenantId: string, options?: { state?: string | null; limit?: number }): Promise<CmTicket[]>;
export function updateTicketState(
  db: any,
  tenantId: string,
  ticketId: string,
  patch: { state: string; summary?: string | null; evidence?: Record<string, unknown> | null },
): Promise<CmTicket | null>;

export function getWebhookConfig(db: any, tenantId: string): Promise<CmWebhookConfig | null>;
export function upsertWebhookConfig(
  db: any,
  tenantId: string,
  config: { webhookUrl: string; enabled?: boolean; events?: string[] },
): Promise<CmWebhookConfig | null>;

export function getAutonomySettings(db: any, tenantId: string): Promise<CmAutonomySettings>;
export function upsertAutonomySettings(
  db: any,
  tenantId: string,
  patch: Partial<Pick<CmAutonomySettings, "welcomesMode" | "checkinsMode" | "repliesMode" | "broadcastsMode" | "dailyAutoCap">>,
): Promise<CmAutonomySettings>;
export function countTodayAutoSentDrafts(db: any, tenantId: string, now?: number): Promise<number>;

export function upsertUloNote(
  db: any,
  tenantId: string,
  contactId: string,
  patch: { note?: string; tags?: string[] },
): Promise<CmUloNote>;
export function listUloDirectory(
  db: any,
  tenantId: string,
  options?: { search?: string; limit?: number },
): Promise<CmUloDirectoryEntry[]>;

export function getCommunityAnalytics(
  db: any,
  tenantId: string,
  options?: { days?: number },
): Promise<CmAnalytics>;
