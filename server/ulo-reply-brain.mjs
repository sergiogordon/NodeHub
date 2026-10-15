import { createSupportBrain } from "./support-brain.mjs";
import { createOpenAIResponsesProvider } from "./support-providers/openai-responses.mjs";
import { createDeterministicDraftProvider } from "./support-brain.mjs";
import { createSupportDecisionLayer } from "./typesafe-jev.mjs";
import { polishUloReplyDraft, ULO_REPLY_STYLE_GUIDE } from "./ulo-reply-style.mjs";
import { uloReplySupportPolicyPack } from "./ulo-reply-policy.mjs";

function draftBodyFromPrepare(result) {
  if (!result?.draft) return null;
  if (typeof result.draft === "string") return result.draft;
  if (typeof result.draft?.body === "string") return result.draft.body;
  return null;
}

function withPolishedDraft(result) {
  const body = draftBodyFromPrepare(result);
  if (!body) return result;
  return { ...result, draft: polishUloReplyDraft(body) };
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
  retrieveKnowledge = null,
  upstreamFetch = globalThis.fetch,
  selfServiceLuna = false,
  supportConsent = false,
  supportBudgetApproved = false,
  openAiApiKey = null,
  decisionLayer = null,
  draftProviderOverride = null,
  now = Date.now,
} = {}) {
  if (!store || typeof supportBrainThreadInput !== "function") throw new Error("ULO_REPLY_BRAIN_INVALID");

  const jev = decisionLayer ?? createSupportDecisionLayer();

  async function resolveDraftProvider(session, messages) {
    if (draftProviderOverride) {
      return { draftProvider: draftProviderOverride, policyPack: uloReplySupportPolicyPack() };
    }
    let extra = [];
    if (selfServiceLuna && lunaSettings && lunaKnowledge && typeof retrieveKnowledge === "function") {
      try {
        const settings = await lunaSettings.runtime(session);
        const snapshot = await lunaKnowledge.snapshot(session);
        extra = retrieveKnowledge(snapshot, messages ?? []);
        if (settings?.apiKey) {
          return {
            draftProvider: createOpenAIResponsesProvider({ apiKey: settings.apiKey, fetchImpl: upstreamFetch }),
            policyPack: uloReplySupportPolicyPack(extra),
          };
        }
      } catch {
        /* fall through to deployment credentials or deterministic */
      }
    }
    if (supportConsent && supportBudgetApproved && typeof openAiApiKey === "string" && openAiApiKey.length > 0) {
      return {
        draftProvider: createOpenAIResponsesProvider({ apiKey: openAiApiKey, fetchImpl: upstreamFetch }),
        policyPack: uloReplySupportPolicyPack(extra),
      };
    }
    return {
      draftProvider: createDeterministicDraftProvider(),
      policyPack: uloReplySupportPolicyPack(extra),
    };
  }

  return async function prepareUloReplyDraft({ session, target, conversation, threadId }) {
    const input = supportBrainThreadInput(session, target, conversation, { threadId });
    input.guidance = ULO_REPLY_STYLE_GUIDE.slice(0, 500);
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
    const result = await brain.prepare(input);
    if (!result.draft && result.provenance?.draftId) {
      const saved = await store.getDraft(input.tenantId, result.provenance.draftId);
      if (typeof saved?.originalDraft === "string" && saved.originalDraft.trim()) {
        return withPolishedDraft({ ...result, draft: saved.originalDraft });
      }
    }
    return withPolishedDraft(result);
  };
}
