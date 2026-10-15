import { createSupportBrain } from "./support-brain.mjs";
import { createOpenAIResponsesProvider } from "./support-providers/openai-responses.mjs";
import { createDeterministicDraftProvider } from "./support-brain.mjs";
import { createSupportDecisionLayer } from "./typesafe-jev.mjs";
import {
  isFirstUloOperatorReply,
  isLightweightInboundIssue,
  latestInboundMessageBody,
  lintUloReplyDraft,
  operatorQuotedPercentsInThread,
  polishUloReplyDraft,
  uloReplyThreadStructureGuidance,
  ULO_REPLY_TONE_REVIEW_EXTRA,
} from "./ulo-reply-style.mjs";
import { uloReplySupportPolicyPack } from "./ulo-reply-policy.mjs";
import { buildUloReplyEvidenceFromTarget, uloReplyMetricsOperatorGuidance } from "./ulo-reply-license-metrics.mjs";

function draftBodyFromPrepare(result) {
  if (!result?.draft) return null;
  if (typeof result.draft === "string") return result.draft;
  if (typeof result.draft?.body === "string") return result.draft.body;
  return null;
}

function withPolishedDraft(result, { isFirstReply = true, inboundIssueLightweight = false, operatorQuotedPercents = [] } = {}) {
  const body = draftBodyFromPrepare(result);
  if (!body) return result;
  const draft = polishUloReplyDraft(body);
  const lint = lintUloReplyDraft(draft, {
    isFirstReply,
    inboundIssueLightweight,
    operatorQuotedPercents,
  });
  return { ...result, draft, uloReplyStyleLint: lint, uloReplyThreadPosition: isFirstReply ? "first" : "follow_up" };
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
  loadLicenseMetrics = null,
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
            draftProvider: createOpenAIResponsesProvider({
              apiKey: settings.apiKey,
              fetchImpl: upstreamFetch,
              toneReviewExtraInstructions: ULO_REPLY_TONE_REVIEW_EXTRA,
            }),
            policyPack: uloReplySupportPolicyPack(extra),
          };
        }
      } catch {
        /* fall through to deployment credentials or deterministic */
      }
    }
    if (supportConsent && supportBudgetApproved && typeof openAiApiKey === "string" && openAiApiKey.length > 0) {
      return {
        draftProvider: createOpenAIResponsesProvider({
          apiKey: openAiApiKey,
          fetchImpl: upstreamFetch,
          toneReviewExtraInstructions: ULO_REPLY_TONE_REVIEW_EXTRA,
        }),
        policyPack: uloReplySupportPolicyPack(extra),
      };
    }
    return {
      draftProvider: createDeterministicDraftProvider(),
      policyPack: uloReplySupportPolicyPack(extra),
    };
  }

  return async function prepareUloReplyDraft({ session, target, conversation, threadId }) {
    let metrics = null;
    if (typeof loadLicenseMetrics === "function" && target?.licenseId) {
      try {
        metrics = await loadLicenseMetrics(session, { licenseId: target.licenseId });
      } catch {
        metrics = null;
      }
    }
    const threadMessages = Array.isArray(conversation?.messages) ? conversation.messages : [];
    const operatorSubjectId = session?.subjectId;
    const isFirstReply = isFirstUloOperatorReply(threadMessages, operatorSubjectId);
    const inboundBody = latestInboundMessageBody(threadMessages, operatorSubjectId);
    const inboundIssueLightweight = isLightweightInboundIssue(inboundBody);
    const operatorQuotedPercents = operatorQuotedPercentsInThread(threadMessages, operatorSubjectId);
    const evidence = buildUloReplyEvidenceFromTarget(target, metrics);
    const metricsGuidance = uloReplyMetricsOperatorGuidance(metrics);
    const structureGuidance = uloReplyThreadStructureGuidance({ isFirstReply, operatorQuotedPercents });
    const input = supportBrainThreadInput(session, target, conversation, { threadId, evidence });
    input.guidance = [metricsGuidance, structureGuidance].filter(Boolean).join(" ").slice(0, 2000) || null;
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
        return withPolishedDraft(
          { ...result, draft: saved.originalDraft },
          { isFirstReply, inboundIssueLightweight, operatorQuotedPercents },
        );
      }
    }
    return withPolishedDraft(result, { isFirstReply, inboundIssueLightweight, operatorQuotedPercents });
  };
}
