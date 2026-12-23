type Db = any;
type ResumeHook = (token: string, payload: unknown) => Promise<unknown>;
type StartCampaign = (tenantId: string, campaignId: string) => Promise<string>;

export function handleDraftDecision(options: {
  tenantId: string | null | undefined;
  db: Db;
  draftId: string;
  payload: { decision?: unknown; body?: unknown; allowFlags?: unknown } | null | undefined;
  source: string;
  allowLintOverride?: boolean;
  resumeHook: ResumeHook;
  env?: Record<string, string | undefined>;
  now?: () => number;
}): Promise<Response>;

export function handleCampaignCreate(options: {
  tenantId: string | null | undefined;
  db: Db;
  payload: Record<string, any> | null | undefined;
  startCampaign: StartCampaign;
  env?: Record<string, string | undefined>;
  resolveRecipients?: (options: {
    tenantId: string;
    leaseIds: string[];
    env?: Record<string, string | undefined>;
  }) => Promise<{ allowed: { leaseId: string; alias?: string | null }[]; rejected: string[] }>;
}): Promise<Response>;

export function handleCampaignControl(options: {
  tenantId: string | null | undefined;
  db: Db;
  campaignId: string;
  payload: { action?: unknown; confirm?: unknown } | null | undefined;
  resumeHook: ResumeHook;
  startCampaign: StartCampaign;
  env?: Record<string, string | undefined>;
}): Promise<Response>;
