import { connection } from "next/server";
import { start } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import { handleCampaignCreate } from "../../../../server/vercel/community-handlers.mjs";
import {
  getCampaign,
  listCampaignRecipients,
  listCampaigns,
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
      const recipients = await listCampaignRecipients(db, tenantId!, campaignId);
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

    let payload;
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    return await handleCampaignCreate({
      tenantId: auth.tenantId,
      db: auth.db,
      payload,
      startCampaign: async (tenantId: string, campaignId: string) =>
        (await start(broadcastCampaignWorkflow, [tenantId, campaignId])).runId,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
