export const BRIEF_STALE_MS: number;
export const DEFAULT_COMMUNITY_MODELS: Readonly<{
  draft: string;
  vision: string;
  triage: string;
}>;
export const OFFICIAL_COMMUNITY_URLS: Readonly<{
  withdrawalGuide: string;
  manage: string;
  claim: string;
  androidReleases: string;
  growthHub: string;
}>;

export function resolveCommunityModel(tier: "draft" | "vision" | "triage", env?: NodeJS.ProcessEnv): string;

export interface TriageResult {
  intent: string;
  priority: "low" | "normal" | "high" | "urgent";
  sergsCall: boolean;
  isUptimeQuestion: boolean;
  isWithdrawal: boolean;
  recommendedAction: "draft_reply" | "recommend_reject" | "hold_for_serg" | "extend_lease_and_draft";
  summary: string;
  modelId: string;
  generationId: string | null;
}

export interface BriefInput {
  id?: string;
  tenantId?: string;
  source?: string;
  title?: string;
  body?: string;
  publishedAt?: number;
  syncedAt?: number;
  revision?: number;
  createdAt?: number;
}

export function triageInboundMessage(input: {
  tenantId: string;
  inboundText: string;
  recentMessages?: Array<{ direction?: string; body?: string }>;
  licenseContext?: Record<string, unknown>;
  brief?: BriefInput | null;
  env?: NodeJS.ProcessEnv;
  generateTextImpl?: unknown;
}): Promise<TriageResult>;

export function draftCommunityMessage(input: {
  tenantId: string;
  kind?: string;
  inboundText?: string;
  recentMessages?: Array<{ direction?: string; body?: string }>;
  licenseContext?: Record<string, unknown>;
  brief?: BriefInput | null;
  guidance?: string;
  isFirstReply?: boolean;
  isUptimeQuestion?: boolean;
  isWithdrawal?: boolean;
  env?: NodeJS.ProcessEnv;
  generateTextImpl?: unknown;
}): Promise<{
  body: string;
  lint: ReturnType<typeof lintCommunityDraft>;
  flags: readonly string[];
  modelId: string;
  generationId: string | null;
}>;

export function extractScreenshotText(input: {
  tenantId: string;
  imageUrl?: string | null;
  imageBase64?: string | null;
  mimeType?: string;
  prompt?: string;
  env?: NodeJS.ProcessEnv;
  generateTextImpl?: unknown;
}): Promise<{
  extractedText: string;
  summary: string;
  modelId: string;
  generationId: string | null;
}>;

export function lintCommunityDraft(
  body: string,
  context?: Record<string, unknown>,
): Readonly<{
  ok: boolean;
  flags: readonly string[];
  sentenceCount: number;
  urls: readonly string[];
  repeatedUrls: readonly string[];
  sergsCall: boolean;
}>;

export function adaptedCopyFlags(body: string): string[];
