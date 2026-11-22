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
import { GATEWAY_ORIGIN } from "./support-gateway.mjs";
import { lunaRatesCurrent, platformSupportFundingAvailable } from "./support-ai-settings.mjs";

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
  platformTenantId = null,
  openAiApiKey = null,
  decisionLayer = null,
  draftProviderOverride = null,
  createAiMeter = null,
  loadLicenseMetrics = null,
  now = Date.now,
} = {}) {
  if (!store || typeof supportBrainThreadInput !== "function") throw new Error("ULO_REPLY_BRAIN_INVALID");

  const jev = decisionLayer ?? createSupportDecisionLayer();

  async function resolveDraftProvider(session, messages) {
    // Per account: whether drafting follows the account's own saved settings.
    const settingsBacked = typeof selfServiceLuna === "function" ? selfServiceLuna(session) : selfServiceLuna;
    if (draftProviderOverride) {
      return { draftProvider: draftProviderOverride, policyPack: supportReplyPolicyPackWithExtra(), meter: null };
    }
    let extra = [];
    let apiKey = null;
    let gateway = null;
    let fundingMode = null;
    let settingsRevision = null;
    let knowledgeSnapshot = null;
    if (settingsBacked && lunaSettings && lunaKnowledge && typeof retrieveKnowledgeFn === "function") {
      try {
        const settings = await lunaSettings.runtime(session);
        const snapshot = await lunaKnowledge.snapshot(session);
        settingsRevision = settings?.revision ?? null;
        knowledgeSnapshot = snapshot;
        extra = retrieveKnowledgeFn(snapshot, messages ?? []);
        if (settings?.gateway) {
          gateway = settings.gateway;
          fundingMode = "platform";
        } else if (settings?.apiKey) {
          apiKey = settings.apiKey;
          fundingMode = "byok";
        }
        } catch {
        // A self-service BYOK failure is not authorization to send the same
        // conversation through the deployment key. Fall through only to the
        // deterministic provider below.
      }
    }
    if (!apiKey && !settingsBacked && platformSupportFundingAvailable({ consent: supportConsent, budgetApproved: supportBudgetApproved, apiKey: openAiApiKey, now })
      && typeof platformTenantId === "string" && platformTenantId.length > 0
      && (session?.tenantId ?? session?.subjectId) === platformTenantId
    ) {
      apiKey = openAiApiKey;
      fundingMode = "platform";
    }
    if (apiKey || gateway) return { apiKey, gateway, fundingMode, settingsRevision, knowledgeSnapshot, policyPack: supportReplyPolicyPackWithExtra(extra), meter: null };
    return {
      draftProvider: createSupportReplyDeterministicDraftProvider(),
      policyPack: supportReplyPolicyPackWithExtra(extra),
      meter: null,
    };
  }

  return async function prepareUloReplyDraft({ session, target, conversation, threadId, unansweredMessageIds = null, aiRunIdempotencyKey = null }) {
    const operatorSubjectId = session?.subjectId;
    const baseInput = supportBrainThreadInput(session, target, conversation, { threadId });
    const messages = annotateOperatorMessages(baseInput.messages ?? [], operatorSubjectId);
    const { input, styleContext } = await enrichSupportReplyBrainInput({
      session,
      target,
      baseInput,
      loadLicenseMetrics,
    });
    const resolved = await resolveDraftProvider(session, input.messages);
    let { draftProvider, policyPack, meter } = resolved;
    if (resolved.apiKey || resolved.gateway) {
      const assertProviderAuthorization = async () => {
        if (resolved.fundingMode === "platform" && !resolved.gateway && !lunaRatesCurrent(now)) throw Object.assign(new Error("MODEL_PRICING_REVIEW_REQUIRED"), { code: "MODEL_PRICING_REVIEW_REQUIRED" });
        if (resolved.fundingMode === "byok" || resolved.gateway) {
          try {
            if (typeof resolved.settingsRevision !== "string" || !resolved.settingsRevision) throw new Error("SETTINGS_REVISION_UNAVAILABLE");
            await lunaSettings.runtime(session, resolved.settingsRevision);
          } catch {
            throw Object.assign(new Error("MODEL_SETTINGS_CHANGED"), { code: "MODEL_SETTINGS_CHANGED" });
          }
          try {
            if (!resolved.knowledgeSnapshot || typeof lunaKnowledge?.assertSnapshot !== "function") throw new Error("KNOWLEDGE_SNAPSHOT_UNAVAILABLE");
            await lunaKnowledge.assertSnapshot(session, resolved.knowledgeSnapshot);
          } catch {
            throw Object.assign(new Error("MODEL_KNOWLEDGE_CHANGED"), { code: "MODEL_KNOWLEDGE_CHANGED" });
          }
        }
      };
      meter = typeof createAiMeter === "function" ? await createAiMeter({
        session,
        purpose: "ulo_scheduled_draft",
        idempotencyKey: aiRunIdempotencyKey ?? `${session.tenantId}:${threadId}:${input.messages.at(-1)?.id ?? "latest"}`,
        fundingMode: resolved.fundingMode,
        ...(resolved.gateway ? { providerOrigin: GATEWAY_ORIGIN } : {}),
        beforeFetch: assertProviderAuthorization,
      }) : null;
      draftProvider = createSupportReplyOpenAIProvider({ apiKey: resolved.apiKey, gateway: resolved.gateway, fetchImpl: async (...args) => {
        await assertProviderAuthorization();
        return meter?.fetchImpl ? meter.fetchImpl(...args) : upstreamFetch(...args);
      } });
    }
    const brain = createSupportBrain({
      store,
      decisionLayer: jev,
      draftProvider,
      policyPack,
      exampleRetrievalEnabled: false,
      groundedModelContext: ["openai-responses", "ai-gateway"].includes(draftProvider.provider),
      now,
    });
    let result;
    try {
      result = await brain.prepare({
        ...input,
        messages: annotateOperatorMessages(input.messages ?? baseInput.messages ?? [], operatorSubjectId),
        unansweredMessageIds: Array.isArray(unansweredMessageIds) ? unansweredMessageIds : [],
      });
      if (meter) {
        if (meter.phase === "uncertain") await meter.fail();
        else await meter.settle(result?.errorCode ? "failed" : "succeeded");
      }
    } catch (error) {
      if (meter) await meter.fail();
      throw error;
    }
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
