import { createSupportBrain } from "./support-brain.mjs";
import { createSupportDecisionLayer } from "./typesafe-jev.mjs";
import {
  applySupportReplyStyleToResult,
  createSupportReplyDeterministicDraftProvider,
  createSupportReplyOpenAIProvider,
  enrichSupportReplyBrainInput,
  supportReplyPolicyPackWithExtra,
} from "./support-reply-draft.mjs";
import { retrieveKnowledge } from "./luna-knowledge.mjs";
import { annotateOperatorMessages } from "./ulo-reply-thread.mjs";

function draftBodyFromPrepare(result) {
  if (!result?.draft) return null;
  if (typeof result.draft === "string") return result.draft;
  if (typeof result.draft?.body === "string") return result.draft.body;
  return null;
}

export function extractUloReplyDraftBody(prepared) {
  const body = draftBodyFromPrepare(prepared);
  return typeof body === "string" && body.trim() ? body.trim() : null;
}

export function createUloReplyDraftPreparer({
  store,
  supportBrainThreadInput,
  lunaSettings = null,
  lunaKnowledge = null,
  retrieveKnowledge: retrieveKnowledgeFn = retrieveKnowledge,
  upstreamFetch = globalThis.fetch,
  selfServiceLuna = false,
  supportConsent = false,
  supportBudgetApproved = false,
  openAiApiKey = null,
  decisionLayer = null,
  draftProviderOverride = null,
  loadLicenseMetrics = null,
  now = Date.now,
} = {}) {
  if (!store || typeof supportBrainThreadInput !== "function") throw new Error("ULO_REPLY_BRAIN_INVALID");

  const jev = decisionLayer ?? createSupportDecisionLayer();

  async function resolveDraftProvider(session, messages) {
    if (draftProviderOverride) {
      return { draftProvider: draftProviderOverride, policyPack: supportReplyPolicyPackWithExtra() };
    }
    let extra = [];
    if (selfServiceLuna && lunaSettings && lunaKnowledge && typeof retrieveKnowledgeFn === "function") {
      try {
        const settings = await lunaSettings.runtime(session);
        const snapshot = await lunaKnowledge.snapshot(session);
        extra = retrieveKnowledgeFn(snapshot, messages ?? []);
        if (settings?.apiKey) {
          return {
            draftProvider: createSupportReplyOpenAIProvider({ apiKey: settings.apiKey, fetchImpl: upstreamFetch }),
            policyPack: supportReplyPolicyPackWithExtra(extra),
          };
        }
      } catch {
        /* fall through to deployment credentials or deterministic */
      }
    }
    if (supportConsent && supportBudgetApproved && typeof openAiApiKey === "string" && openAiApiKey.length > 0) {
      return {
        draftProvider: createSupportReplyOpenAIProvider({ apiKey: openAiApiKey, fetchImpl: upstreamFetch }),
        policyPack: supportReplyPolicyPackWithExtra(extra),
      };
    }
    return {
      draftProvider: createSupportReplyDeterministicDraftProvider(),
      policyPack: supportReplyPolicyPackWithExtra(extra),
    };
  }

  return async function prepareUloReplyDraft({ session, target, conversation, threadId, unansweredMessageIds = null }) {
    const operatorSubjectId = session?.subjectId;
    const baseInput = supportBrainThreadInput(session, target, conversation, { threadId });
    const messages = annotateOperatorMessages(baseInput.messages ?? [], operatorSubjectId);
    const { input, styleContext } = await enrichSupportReplyBrainInput({
      session,
      target,
      baseInput,
      loadLicenseMetrics,
    });
    const { draftProvider, policyPack } = await resolveDraftProvider(session, input.messages);
    const brain = createSupportBrain({
      store,
      decisionLayer: jev,
      draftProvider,
      policyPack,
      exampleRetrievalEnabled: false,
      groundedModelContext: draftProvider.provider === "openai-responses",
      now,
    });
    const result = await brain.prepare({
      ...input,
      messages: annotateOperatorMessages(input.messages ?? baseInput.messages ?? [], operatorSubjectId),
      unansweredMessageIds: Array.isArray(unansweredMessageIds) ? unansweredMessageIds : [],
    });
    // Preserve the legacy style fallback for outputs that passed the support
    // brain's post-generation safety gate. Rejected output is stored with a
    // null originalDraft, so it cannot be restored as a queueable reply.
    if (!result.draft && result.provenance?.draftId) {
      const saved = await store.getDraft(input.tenantId, result.provenance.draftId);
      if (typeof saved?.originalDraft === "string" && saved.originalDraft.trim()) {
        return applySupportReplyStyleToResult({ ...result, draft: saved.originalDraft }, styleContext);
      }
    }
    return applySupportReplyStyleToResult(result, styleContext);
  };
}
