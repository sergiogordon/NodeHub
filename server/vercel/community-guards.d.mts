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

export function communityDispatchGate(env?: NodeJS.ProcessEnv): { ok: true } | { ok: false; state: string; code: string };
