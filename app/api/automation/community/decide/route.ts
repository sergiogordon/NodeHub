import { connection } from "next/server";
import { resumeHook } from "workflow/api";
import {
  communityErrorResponse,
  communityJson,
  requireGrokBotAutomation,
} from "../../../../../server/vercel/community-api-auth.mjs";
import { lintCommunityDraft } from "../../../../../server/vercel/community-ai.mjs";
import { getDraft, updateDraftDecision } from "../../../../../server/vercel/community-store.mjs";

const DECISION_TO_STATE: Record<string, string> = {
  approve: "approved",
  edit: "edited",
  reject: "rejected",
};

export async function POST(request: Request) {
  await connection();
  try {
    const auth = await requireGrokBotAutomation(request);
    if (auth.response) return auth.response;
    const { tenantId, db, body } = auth;

    const draftId = typeof body?.draftId === "string" ? body.draftId.trim() : "";
    const decision = typeof body?.decision === "string" ? body.decision.trim() : "";
    if (!draftId || !DECISION_TO_STATE[decision]) {
      return communityJson({ error: { code: "INVALID_DECISION_PAYLOAD" } }, 400);
    }

    const draft = await getDraft(db, tenantId!, draftId);
    if (!draft) {
      return communityJson({ error: { code: "DRAFT_NOT_FOUND" } }, 404);
    }

    let editedBody: string | null = null;
    if (decision === "edit") {
      editedBody = typeof body?.body === "string" ? body.body.trim() : "";
      if (!editedBody) {
        return communityJson({ error: { code: "DRAFT_BODY_REQUIRED" } }, 400);
      }
      const lint = lintCommunityDraft(editedBody, {
        kind: draft.kind,
        inboundText: draft.inboundPreview || "",
        ...(draft.context || {}),
      });
      if (!lint.ok && !body?.allowFlags) {
        return communityJson(
          { error: { code: "DRAFT_LINT_FAILED", flags: lint.flags }, lint },
          422,
        );
      }
    }

    const decidedAt = Date.now();
    let hookResumed = false;
    try {
      await resumeHook(`cm-draft:${draftId}`, {
        decision,
        ...(editedBody !== null ? { body: editedBody } : {}),
        decisionSource: "grokbot",
        decidedAt,
      });
      hookResumed = true;
    } catch {
      hookResumed = false;
    }

    const updatedDraft = await updateDraftDecision(db, tenantId!, draftId, {
      state: DECISION_TO_STATE[decision],
      body: editedBody,
      decisionSource: "grokbot",
      decidedAt,
    });

    return communityJson({ ok: true, draft: updatedDraft, hookResumed });
  } catch (error) {
    return communityErrorResponse(error);
  }
}
