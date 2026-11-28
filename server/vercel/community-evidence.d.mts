export interface DispatchEvidence { v: 1; d: string; t: number; e?: number; s: string; b: string[] }
export const DISPATCHING_MARKER: string;
export const UNCONFIRMED_MARKER: string;
export function buildDispatchEvidence(p: { dispatchId: string; startedAt: number; subjectId: string; conversation: any }): DispatchEvidence;
export function encodeEvidence(marker: string, evidence: DispatchEvidence): string;
export function decodeEvidence(errorText: unknown): DispatchEvidence | null;
export function isUnresolvedAttempt(errorText: unknown): boolean;
export function verifyDispatchEvidence(p: {
  conversation: any; body: string; evidence: DispatchEvidence | null; subjectId: string; nowMs: number;
  responseMessageId?: string | null; excludeMessageIds?: Iterable<string>; overlapping?: boolean;
}): { state: "confirmed"; messageId: string; sentAt: string } | { state: "unconfirmed"; reason: string };
