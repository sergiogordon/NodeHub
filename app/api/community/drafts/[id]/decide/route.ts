import { connection } from "next/server";
import { resumeHook } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../../../server/vercel/community-api-auth.mjs";
import { handleDraftDecision } from "../../../../../../server/vercel/community-handlers.mjs";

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

    return await handleDraftDecision({
      tenantId: auth.tenantId,
      db: auth.db,
      draftId: id,
      payload,
      source: "operator_ui",
      allowLintOverride: true,
      resumeHook,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
