import { connection } from "next/server";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import {
  buildApprovalCardPayload,
  getWebhookConfig,
  upsertWebhookConfig,
} from "../../../../server/vercel/community-store.mjs";
import { dispatchCommunityWebhook } from "../../../../server/vercel/community-webhook.mjs";

const ALLOWED_EVENTS = new Set(["draft.pending", "ticket.open"]);

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const webhookConfig = await getWebhookConfig(db, tenantId!);
    return communityJson({ webhookConfig });
  } catch (error) {
    return communityErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    let payload: { webhookUrl?: string; enabled?: boolean; events?: string[] };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const webhookUrl = typeof payload?.webhookUrl === "string" ? payload.webhookUrl.trim() : "";
    const enabled = Boolean(payload?.enabled);
    if (enabled && !webhookUrl) {
      return communityJson({ error: { code: "WEBHOOK_URL_REQUIRED" } }, 400);
    }
    if (webhookUrl) {
      let parsed: URL;
      try {
        parsed = new URL(webhookUrl);
      } catch {
        return communityJson({ error: { code: "WEBHOOK_URL_INVALID" } }, 400);
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return communityJson({ error: { code: "WEBHOOK_URL_INVALID" } }, 400);
      }
    }

    const events = Array.isArray(payload?.events)
      ? payload.events.filter((e) => typeof e === "string" && ALLOWED_EVENTS.has(e))
      : ["draft.pending", "ticket.open"];

    const webhookConfig = await upsertWebhookConfig(db, tenantId!, {
      webhookUrl,
      enabled,
      events: events.length > 0 ? events : ["draft.pending", "ticket.open"],
    });

    return communityJson({ webhookConfig });
  } catch (error) {
    return communityErrorResponse(error);
  }
}

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const payload = buildApprovalCardPayload({
      event: "draft.pending",
      tenantId: tenantId!,
      draft: {
        draftId: `draft_test_${Date.now()}`,
        kind: "check_in",
        licenseId: "0x7fdd00000000000000000000000000000000ccf1",
        licenseAlias: "Test ULO Node",
        inboundPreview: "Test approval card from NodeHub Community Manager",
        body: "Hey! Just checking in on your node. Let us know if you need anything. You've got this!",
        flags: [],
        modelId: "test-preview",
        state: "pending",
      },
    });

    const result = await dispatchCommunityWebhook({
      db,
      tenantId: tenantId!,
      event: "draft.pending",
      payload,
    });

    return communityJson({ result });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
