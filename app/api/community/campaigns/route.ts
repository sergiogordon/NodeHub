import { connection } from "next/server";
import { start } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import {
  createCampaign,
  getCampaign,
  listCampaignRecipients,
  listCampaigns,
  updateCampaignState,
  upsertCampaignRecipients,
} from "../../../../server/vercel/community-store.mjs";
import { broadcastCampaignWorkflow } from "../../../../workflows/community/broadcast-campaign";

export async function GET(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;

    const url = new URL(request.url);
    const campaignId = url.searchParams.get("campaignId")?.trim();
    if (campaignId) {
      const campaign = await getCampaign(db, tenantId!, campaignId);
      if (!campaign) {
        return communityJson({ error: { code: "CAMPAIGN_NOT_FOUND" } }, 404);
      }
      const recipients = await listCampaignRecipients(db, campaignId);
      return communityJson({ campaign, recipients });
    }

    const campaigns = await listCampaigns(db, tenantId!, { limit: 50 });
    return communityJson({ campaigns });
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

    let payload: {
      title?: string;
      segment?: Record<string, unknown>;
      copyMode?: string;
      templateBody?: string;
      recipients?: Array<{
        leaseId: string;
        contactId?: string | null;
        licenseAlias?: string | null;
        body?: string | null;
      }>;
    };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const title = typeof payload?.title === "string" ? payload.title.trim() : "";
    const templateBody = typeof payload?.templateBody === "string" ? payload.templateBody.trim() : "";
    const copyMode = payload?.copyMode === "ai_adapted" ? "ai_adapted" : "reusable";
    if (!title || !templateBody) {
      return communityJson({ error: { code: "CAMPAIGN_FIELDS_REQUIRED" } }, 400);
    }

    const recipients = Array.isArray(payload?.recipients)
      ? payload.recipients.filter((r) => r && typeof r.leaseId === "string" && r.leaseId.trim())
      : [];

    const created = await createCampaign(db, {
      tenantId: tenantId!,
      title,
      segment: payload?.segment && typeof payload.segment === "object" ? payload.segment : {},
      copyMode,
      templateBody,
      state: "draft",
      totalCount: recipients.length,
    });

    if (recipients.length > 0) {
      await upsertCampaignRecipients(db, created.campaignId, tenantId!, recipients);
    }

    const run = await start(broadcastCampaignWorkflow, [tenantId!, created.campaignId]);
    const campaign = await updateCampaignState(db, tenantId!, created.campaignId, {
      workflowRunId: run.runId,
      state: "running",
    });

    return communityJson({ campaign, runId: run.runId }, 201);
  } catch (error) {
    return communityErrorResponse(error);
  }
}
