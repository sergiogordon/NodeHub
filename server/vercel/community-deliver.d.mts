export interface DeliverySendResult {
  ok: boolean;
  state?: string;
  messageId?: string | null;
}

export function deliverApprovedDraft(options: {
  db: any;
  tenantId: string;
  draftId: string;
  finalBody: string;
  targetState: "approved" | "edited";
  decisionSource: string;
  send: () => Promise<DeliverySendResult>;
  env?: Record<string, string | undefined>;
}): Promise<{ status: string; sent?: DeliverySendResult }>;
