import { GROK_SIGNATURE_HEADER, GROK_TIMESTAMP_HEADER, parseGrokBotSecret, signGrokBotRequest } from "../ulo-reply-hmac.mjs";
import { assertSafeWebhookTarget } from "./community-guards.mjs";
import { getWebhookConfig } from "./community-store.mjs";

const WEBHOOK_TIMEOUT_MS = 10_000;

export const COMMUNITY_WEBHOOK_USER_AGENT = "NodeHub-CommunityManager/1.0";

/**
 * Dispatch a signed HMAC-SHA256 approval card webhook to the tenant's
 * configured GrokBot webhook URL.
 */
export async function dispatchCommunityWebhook({
  db,
  tenantId,
  event,
  payload,
  secret = process.env.NODEHUB_GROK_BOT_HMAC_SECRET,
  fetchImpl = fetch,
  now = Date.now,
  lookupImpl,
}) {
  const config = await getWebhookConfig(db, tenantId);
  if (!config || !config.enabled || !config.webhookUrl) {
    return { dispatched: false, reason: "webhook_not_configured" };
  }
  if (Array.isArray(config.events) && config.events.length > 0 && !config.events.includes(event)) {
    return { dispatched: false, reason: "event_not_subscribed" };
  }

  const parsedSecret = parseGrokBotSecret(secret);
  if (!parsedSecret) {
    return { dispatched: false, reason: "hmac_secret_missing" };
  }

  // SSRF guard: https only, public addresses only, re-checked on every dispatch.
  const target = await assertSafeWebhookTarget(config.webhookUrl, lookupImpl ? { lookupImpl } : undefined);
  if (!target.ok) {
    return { dispatched: false, reason: target.reason };
  }
  const targetUrl = target.url;

  const timestamp = String(now());
  const rawBody = JSON.stringify(payload ?? {});
  const path = `${targetUrl.pathname}${targetUrl.search}`;
  const signature = signGrokBotRequest({
    secret: parsedSecret,
    timestamp,
    method: "POST",
    path,
    rawBody,
  });

  const response = await fetchImpl(targetUrl.toString(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": COMMUNITY_WEBHOOK_USER_AGENT,
      [GROK_TIMESTAMP_HEADER]: timestamp,
      [GROK_SIGNATURE_HEADER]: signature,
    },
    body: rawBody,
    redirect: "manual",
    signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
  });

  return {
    dispatched: true,
    ok: response.ok,
    status: response.status,
  };
}
