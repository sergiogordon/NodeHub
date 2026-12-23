import { connection } from "next/server";
import { resumeHook, start } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../../../server/vercel/community-api-auth.mjs";
import { handleCampaignControl } from "../../../../../../server/vercel/community-handlers.mjs";
import { broadcastCampaignWorkflow } from "../../../../../../workflows/community/broadcast-campaign";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { id } = await context.params;

    let payload;
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    return await handleCampaignControl({
      tenantId: auth.tenantId,
      db: auth.db,
      campaignId: id,
      payload,
      resumeHook,
      startCampaign: async (tenantId: string, campaignId: string) =>
        (await start(broadcastCampaignWorkflow, [tenantId, campaignId])).runId,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
