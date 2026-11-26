import { connection } from "next/server";
import { resumeHook } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../../../server/vercel/community-api-auth.mjs";
import { getTicket, updateTicketState } from "../../../../../../server/vercel/community-store.mjs";

const ACTION_TO_STATE: Record<string, string> = {
  resolve: "resolved",
  hand_back: "handed_back",
};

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

    let payload: { action?: string; note?: string };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const action = typeof payload?.action === "string" ? payload.action.trim() : "";
    if (!ACTION_TO_STATE[action]) {
      return communityJson({ error: { code: "INVALID_TICKET_ACTION" } }, 400);
    }

    const existing = await getTicket(db, tenantId!, id);
    if (!existing) {
      return communityJson({ error: { code: "TICKET_NOT_FOUND" } }, 404);
    }

    const note = typeof payload?.note === "string" && payload.note.trim() ? payload.note.trim() : null;
    const decidedAt = Date.now();
    const ticket = await updateTicketState(db, tenantId!, id, {
      state: ACTION_TO_STATE[action],
      evidence: note
        ? { ...(existing.evidence || {}), operatorNote: note, decidedAt }
        : null,
    });

    let hookResumed = false;
    try {
      await resumeHook(`cm-ticket:${id}`, {
        action,
        note,
        decidedAt,
      });
      hookResumed = true;
    } catch {
      hookResumed = false;
    }

    return communityJson({ ticket, hookResumed });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
