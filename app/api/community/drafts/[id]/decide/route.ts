import { connection } from "next/server";
import { resumeHook } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireCommunityOperator,
} from "../../../../../../server/vercel/community-api-auth.mjs";
import { lintCommunityDraft } from "../../../../../../server/vercel/community-ai.mjs";
import { getDraft, updateDraftDecision } from "../../../../../../server/vercel/community-store.mjs";

const DECISION_TO_STATE: Record<string, string> = {
  approve: "approved",
  edit: "edited",
  reject: "rejected",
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

    let payload: { decision?: string; body?: string; allowFlags?: boolean };
    try {
      payload = await request.json();
    } catch {
      return communityJson({ error: { code: "INVALID_JSON_BODY" } }, 400);
    }

    const decision = typeof payload?.decision === "string" ? payload.decision.trim() : "";
    if (!DECISION_TO_STATE[decision]) {
      return communityJson({ error: { code: "INVALID_DECISION" } }, 400);
    }

    const draft = await getDraft(db, tenantId!, id);
    if (!draft) {
      return communityJson({ error: { code: "DRAFT_NOT_FOUND" } }, 404);
    }

    let editedBody: string | null = null;
    if (decision === "edit") {
      editedBody = typeof payload.body === "string" ? payload.body.trim() : "";
      if (!editedBody) {
        return communityJson({ error: { code: "DRAFT_BODY_REQUIRED" } }, 400);
      }
      const lint = lintCommunityDraft(editedBody, {
        kind: draft.kind,
        inboundText: draft.inboundPreview || "",
        ...(draft.context || {}),
      });
      if (!lint.ok && !payload.allowFlags) {
        return communityJson(
          { error: { code: "DRAFT_LINT_FAILED", flags: lint.flags }, lint },
          422,
        );
      }
    }

    const decidedAt = Date.now();
    let hookResumed = false;
    try {
      await resumeHook(`cm-draft:${id}`, {
        decision,
        ...(editedBody !== null ? { body: editedBody } : {}),
        decisionSource: "operator_ui",
        decidedAt,
      });
      hookResumed = true;
    } catch {
      hookResumed = false;
    }

    const updatedDraft = await updateDraftDecision(db, tenantId!, id, {
      state: DECISION_TO_STATE[decision],
      body: editedBody,
      decisionSource: "operator_ui",
      decidedAt,
    });

    return communityJson({ draft: updatedDraft, hookResumed });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
