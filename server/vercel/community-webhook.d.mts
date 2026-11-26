export const COMMUNITY_WEBHOOK_USER_AGENT: string;

export function dispatchCommunityWebhook(input: {
  db: any;
  tenantId: string;
  event: string;
  payload: unknown;
  secret?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<
  | { dispatched: false; reason: string }
  | { dispatched: true; ok: boolean; status: number }
>;
