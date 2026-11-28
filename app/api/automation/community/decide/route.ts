import { connection } from "next/server";
import { resumeHook } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireGrokBotAutomation,
} from "../../../../../server/vercel/community-api-auth.mjs";
import { handleDraftDecision } from "../../../../../server/vercel/community-handlers.mjs";

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await requireGrokBotAutomation(request);
    if (auth.response) return auth.response;
    const { body } = auth;

    const draftId = typeof body?.draftId === "string" ? body.draftId.trim() : "";
    if (!draftId) {
      return communityJson({ error: { code: "INVALID_DECISION_PAYLOAD" } }, 400);
    }

    // GrokBot goes through the same pending-state, kill-switch and voice/lint
    // checks as the operator UI, and can never override lint flags.
    return await handleDraftDecision({
      tenantId: auth.tenantId,
      db: auth.db,
      draftId,
      payload: body,
      source: "grokbot",
      allowLintOverride: false,
      resumeHook,
    });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
