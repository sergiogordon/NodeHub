import { connection } from "next/server";
import { start } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../server/vercel/community-api-auth.mjs";
import { communityKillSwitchActive } from "../../../../server/vercel/community-guards.mjs";
import { checkinSweepWorkflow } from "../../../../workflows/community/checkin-sweep";

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await requireCommunityOperator(request);
    if (auth.response) return auth.response;
    const { tenantId } = auth;
    if (communityKillSwitchActive()) {
      return communityJson({ error: { code: "COMMUNITY_KILL_SWITCH" } }, 503);
    }

    let body: { slotKey?: string } = {};
    try {
      const text = await request.text();
      if (text) body = JSON.parse(text);
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const slotKey =
      typeof body.slotKey === "string" && body.slotKey.trim()
        ? body.slotKey.trim()
        : `manual:${Date.now()}`;

    const run = await start(checkinSweepWorkflow, [tenantId!, slotKey]);
    return communityJson({ runId: run.runId, slotKey });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
