import { applySupportReplyStyleToResult, enrichSupportReplyBrainInput, polishSupportReplyDraftText } from "./support-reply-draft.mjs";

export function supportBrainEvidenceForTarget(target) {
  const status = target?.status ?? {};
  const eligibility = target?.eligibility ?? {};
  return {
    leaseState: status.isLeased === true ? "leased" : status.isLeased === false ? "not_leased" : undefined,
    boundState: status.isBound === true ? "bound" : status.isBound === false ? "unbound" : undefined,
    attestationState: status.attested === true ? "attested" : status.attested === false ? "not_attested" : undefined,
    deviceState: status.deviceName ?? undefined,
      // The current inventory projection supplies no uptime period. Do not
      // turn that unwindowed value into a customer-facing measurement.
      uptime: typeof status.uptime === "number" && target?.uptimeWindow ? status.uptime : undefined,
      uptimeWindow: target?.uptimeWindow ?? undefined,
      observedAt: target?.sourceObservedAt ?? null,
      readAt: target?.readObservedAt ?? null,
    lastCheckIn: status.lastCheckIn ?? undefined,
    rewardWindows: target?.rewardWindows ?? undefined,
    pendingRewards: target?.pendingRewards ?? undefined,
    taskState: target?.taskState ?? undefined,
    withdrawalStatus: target?.withdrawalStatus ?? undefined,
    withdrawalReference: target?.withdrawalReference ?? undefined,
    offerEligibility: target?.offerEligibility ?? undefined,
      accountState: eligibility.isEligible === true ? "messaging_eligible" : eligibility.reason ?? "unknown",
      onlineState: typeof status.isOnline === "boolean" ? status.isOnline : undefined,
      providerFlag: typeof status.flagged === "boolean" ? status.flagged : undefined,
      leaseWindow: target?.leaseStartAt && target?.leaseEndAt ? { startAt: target.leaseStartAt, endAt: target.leaseEndAt } : undefined,
    leaseEndAt: target?.leaseEndAt ?? undefined,
  };
}

export function supportBrainThreadInput(session, target, conversation, { threadId = null, evidence = null } = {}) {
  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  return {
    tenantId: session?.tenantId ?? session?.subjectId,
    threadId: threadId ?? target?.conversationId ?? target?.licenseId,
    conversationId: target?.conversationId ?? null,
    licenseId: target?.licenseId ?? null,
    participantIdentity: conversation?.conversation?.uloUserId ?? null,
    messages,
    evidence: evidence ?? supportBrainEvidenceForTarget(target),
  };
}

function polishMessageAssistData(data) {
  if (!data || typeof data.draft !== "string" || !data.draft.trim()) return data;
  const draft = polishSupportReplyDraftText(data.draft, { trimSentences: false });
  return draft === data.draft ? data : { ...data, draft };
}

export function polishMessageAssistEnvelope(envelope) {
  if (!envelope?.data) return envelope;
  if (Array.isArray(envelope.data.items)) {
    const items = envelope.data.items.map(item => polishMessageAssistData(item));
    const changed = items.some((item, index) => item !== envelope.data.items[index]);
    if (!changed) return envelope;
    return { ...envelope, data: { ...envelope.data, items } };
  }
  const data = polishMessageAssistData(envelope.data);
  if (data === envelope.data) return envelope;
  return { ...envelope, data };
}

export async function prepareInAppSupportReplyDraft(brain, session, target, conversation, { threadId, loadLicenseMetrics }) {
  const baseInput = supportBrainThreadInput(session, target, conversation, { threadId });
  const { input, styleContext } = await enrichSupportReplyBrainInput({
    session,
    target,
    baseInput,
    loadLicenseMetrics,
  });
  const result = await brain.prepare(input);
  return applySupportReplyStyleToResult(result, styleContext);
}
