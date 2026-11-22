import { createDeterministicDraftProvider } from "./support-brain.mjs";
import { createOpenAIResponsesProvider } from "./support-providers/openai-responses.mjs";
import { uloReplyMetricsOperatorGuidance } from "./ulo-reply-license-metrics.mjs";
import { supportReplyPolicyPack } from "./support-reply-policy.mjs";
import {
  isFirstUloOperatorReply,
  isLightweightInboundIssue,
  latestInboundMessageBody,
  lintSupportReplyDraft,
  operatorQuotedPercentsInThread,
  polishSupportReplyDraft,
  polishSupportReplyTypographyOnly,
  SUPPORT_REPLY_TONE_REVIEW_EXTRA,
  supportReplyThreadStructureGuidance,
} from "./support-reply-style.mjs";

function applyLicenseMetricsToEvidence(evidence, metrics, licenseId) {
  const out = { ...(evidence ?? {}) };
  if (!metrics || metrics.licenseId !== licenseId) return out;
  if (typeof metrics.uptime7d === "number" && Number.isFinite(metrics.uptime7d)) {
    out.uptime = metrics.uptime7d;
    out.uptimeWindow = "7d";
  }
  const readAt = metrics.readAt ?? null;
  if (readAt) {
    out.readAt = readAt;
    out.observedAt = readAt;
    out.sourceObservedAt = readAt;
  }
  const rewardWindows = { ...(out.rewardWindows ?? {}) };
  if (Number.isSafeInteger(metrics.ups24hMicros)) rewardWindows.todayMicros = String(metrics.ups24hMicros);
  if (Number.isSafeInteger(metrics.ups7dMicros)) rewardWindows.last7DaysMicros = String(metrics.ups7dMicros);
  if (Object.keys(rewardWindows).length) out.rewardWindows = rewardWindows;
  return out;
}

export function resolveSupportReplyStyleContext(messages, operatorSubjectId) {
  return {
    isFirstReply: isFirstUloOperatorReply(messages, operatorSubjectId),
    inboundIssueLightweight: isLightweightInboundIssue(latestInboundMessageBody(messages, operatorSubjectId)),
    operatorQuotedPercents: operatorQuotedPercentsInThread(messages, operatorSubjectId),
  };
}

export async function enrichSupportReplyBrainInput({
  session,
  target = null,
  baseInput,
  loadLicenseMetrics = null,
}) {
  const messages = Array.isArray(baseInput?.messages) ? baseInput.messages : [];
  const operatorSubjectId = session?.subjectId;
  const styleContext = resolveSupportReplyStyleContext(messages, operatorSubjectId);
  let metrics = null;
  const licenseId = target?.licenseId ?? baseInput?.licenseId;
  if (typeof loadLicenseMetrics === "function" && licenseId) {
    try {
      metrics = await loadLicenseMetrics(session, { licenseId });
    } catch {
      metrics = null;
    }
  }
  const evidence = applyLicenseMetricsToEvidence(baseInput.evidence, metrics, licenseId);
  const metricsGuidance = uloReplyMetricsOperatorGuidance(metrics);
  const structureGuidance = supportReplyThreadStructureGuidance({
    isFirstReply: styleContext.isFirstReply,
    operatorQuotedPercents: styleContext.operatorQuotedPercents,
  });
  const guidance = [baseInput.guidance, metricsGuidance, structureGuidance].filter(Boolean).join(" ").slice(0, 2000) || null;
  return {
    styleContext,
    input: { ...baseInput, evidence, guidance },
  };
}

export function applySupportReplyStyleToResult(result, styleContext) {
  if (!result || typeof result.draft !== "string" || !result.draft.trim()) {
    return {
      ...result,
      supportReplyStyleLint: null,
      uloReplyStyleLint: null,
      supportReplyThreadPosition: styleContext.isFirstReply ? "first" : "follow_up",
      uloReplyThreadPosition: styleContext.isFirstReply ? "first" : "follow_up",
    };
  }
  const draft = polishSupportReplyDraft(result.draft);
  const lint = lintSupportReplyDraft(draft, {
    isFirstReply: styleContext.isFirstReply,
    inboundIssueLightweight: styleContext.inboundIssueLightweight,
    operatorQuotedPercents: styleContext.operatorQuotedPercents,
  });
  const threadPosition = styleContext.isFirstReply ? "first" : "follow_up";
  return {
    ...result,
    draft,
    supportReplyStyleLint: lint,
    uloReplyStyleLint: lint,
    supportReplyThreadPosition: threadPosition,
    uloReplyThreadPosition: threadPosition,
  };
}

export function polishSupportReplyDraftText(text, { trimSentences = true } = {}) {
  if (typeof text !== "string" || !text.trim()) return text;
  return trimSentences ? polishSupportReplyDraft(text) : polishSupportReplyTypographyOnly(text);
}

export function createSupportReplyOpenAIProvider({ apiKey, gateway = null, fetchImpl = globalThis.fetch }) {
  return createOpenAIResponsesProvider({
    apiKey,
    gateway,
    fetchImpl,
    toneReviewExtraInstructions: SUPPORT_REPLY_TONE_REVIEW_EXTRA,
  });
}

export function supportReplyPolicyPackWithExtra(extraPolicies = []) {
  return supportReplyPolicyPack(extraPolicies);
}

export function createSupportReplyDeterministicDraftProvider() {
  return createDeterministicDraftProvider();
}

export function wrapBrainWithSupportReplyStyle(brain, { loadLicenseMetrics = null } = {}) {
  if (!brain || typeof brain.prepare !== "function") throw new Error("SUPPORT_REPLY_BRAIN_INVALID");
  return {
    async prepare(input, { session, ...rest } = {}) {
      const { input: enrichedInput, styleContext } = await enrichSupportReplyBrainInput({
        session,
        target: { licenseId: input.licenseId, conversationId: input.conversationId },
        baseInput: input,
        loadLicenseMetrics,
      });
      const result = await brain.prepare(enrichedInput, { session, ...rest });
      return applySupportReplyStyleToResult(result, styleContext);
    },
  };
}
