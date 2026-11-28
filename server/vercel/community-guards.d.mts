interface DraftDecisionBase {
  body?: string;
  decisionSource?: string;
}
export type NormalizedDraftDecision =
  | (DraftDecisionBase & { action: "approve" | "edit" | "reject" })
  | (DraftDecisionBase & { action: "superseded"; newPayload?: any });
export function normalizeDraftDecision(raw: unknown): NormalizedDraftDecision | null;
export function communityKillSwitchActive(env?: Record<string, string | undefined>): boolean;
export function isBlockedIp(ip: string): boolean;
export function validateWebhookUrl(raw: unknown): { ok: boolean; url?: URL; reason?: string };
export function assertSafeWebhookTarget(
  raw: unknown,
  options?: { lookupImpl?: (host: string, opts: object) => Promise<Array<{ address: string }>> },
): Promise<{ ok: boolean; url?: URL; reason?: string }>;

export function __setCommunityDeliveryAcceptedForTests(value: boolean | null): void;
export function communityDeliveryAuthorization(env?: NodeJS.ProcessEnv, tenantId?: string | null): { ok: true } | { ok: false; state: string; code: string };
export function communityDispatchGate(env?: NodeJS.ProcessEnv, options?: { tenantId?: string | null }): { ok: true } | { ok: false; state: string; code: string };
export const ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED: boolean;
export const ADAPTED_APPROVAL_REQUIRED_CODE: string;
