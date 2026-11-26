import { connection } from "next/server";
import { resumeHook } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../../../server/vercel/community-api-auth.mjs";
import { getCampaign, updateCampaignState } from "../../../../../../server/vercel/community-store.mjs";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId, db } = auth;
    const { id } = await context.params;

    let payload: { action?: string };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const action = typeof payload?.action === "string" ? payload.action.trim() : "";
    if (action !== "pause" && action !== "resume") {
      return communityJson({ error: { code: "INVALID_CAMPAIGN_ACTION" } }, 400);
    }

    const existing = await getCampaign(db, tenantId!, id);
    if (!existing) {
      return communityJson({ error: { code: "CAMPAIGN_NOT_FOUND" } }, 404);
    }

    const nextState = action === "pause" ? "paused" : "running";
    const campaign = await updateCampaignState(db, tenantId!, id, { state: nextState });

    let hookResumed = false;
    if (action === "resume") {
      try {
        await resumeHook(`cm-campaign-resume:${id}`, {
          action: "resume",
          resumedAt: Date.now(),
        });
        hookResumed = true;
      } catch {
        hookResumed = false;
      }
    }

    return communityJson({ campaign, hookResumed });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
