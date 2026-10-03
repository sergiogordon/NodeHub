import { randomUUID } from "node:crypto";
import { classifyUloMessage } from "./message-assist.mjs";
import { orderMessages } from "./message-context.mjs";
import { SUPPORT_PILOT } from "./support-pilot-budget.mjs";
import { selectSupportWindow, supportContextWindow, SUPPORT_CONTEXT_MAX_MESSAGES } from "./support-context-window.mjs";
import { supportDataPacket } from "./support-data.mjs";

/**
 * Server-side context and drafting boundary for Unetwork support.
 *
 * The module deliberately has no model SDK dependency.  A provider receives a
 * bounded, redacted prompt object and returns a structured result; the
 * deterministic provider below is the safe default.  NodeHub owns the policy,
 * account evidence, retrieval scope, provenance, and approval state.
 */
export const SUPPORT_BRAIN_VERSION = "support-brain-v1";
export const SUPPORT_BRAIN_POLICY_VERSION = "ccv-unetwork-policy-v1";
export const SUPPORT_BRAIN_DRAFT_ROUTE = "/api/licenses/messaging/support-brain/draft";
export const SUPPORT_BRAIN_CONTEXT_ROUTE = "/api/licenses/messaging/support-brain/context";
export const SUPPORT_BRAIN_FEEDBACK_ROUTE = "/api/licenses/messaging/support-brain/feedback";
export const SUPPORT_BRAIN_ROUTES = new Set([
  SUPPORT_BRAIN_DRAFT_ROUTE,
  SUPPORT_BRAIN_CONTEXT_ROUTE,
  SUPPORT_BRAIN_FEEDBACK_ROUTE,
]);
export const SUPPORT_BRAIN_ROUTE_INVENTORY = Object.freeze({
  [SUPPORT_BRAIN_DRAFT_ROUTE]: Object.freeze({ method: "GET", readOnly: true, scope: "tenant" }),
  [SUPPORT_BRAIN_CONTEXT_ROUTE]: Object.freeze({ method: "GET", readOnly: true, scope: "tenant" }),
  [SUPPORT_BRAIN_FEEDBACK_ROUTE]: Object.freeze({ method: "POST", readOnly: false, scope: "tenant", humanApprovalRequired: true }),
});

export function parseSupportBrainDraftQuery(params = new URLSearchParams()) {
  if (!(params instanceof URLSearchParams)) throw new Error("SUPPORT_BRAIN_QUERY_INVALID");
  for (const key of params.keys()) {
    if (!["licenseId", "page", "threadId"].includes(key) || params.getAll(key).length !== 1) throw new Error("SUPPORT_BRAIN_QUERY_INVALID");
  }
  const licenseId = params.get("licenseId");
  const page = Number(params.get("page"));
  if (typeof licenseId !== "string" || !SAFE_ID.test(licenseId) || !Number.isInteger(page) || page < 1 || page > 5001) throw new Error("SUPPORT_BRAIN_QUERY_INVALID");
  const threadId = params.get("threadId");
  if (threadId !== null && !SAFE_ID.test(threadId)) throw new Error("SUPPORT_BRAIN_QUERY_INVALID");
  return Object.freeze({ licenseId, page, threadId: threadId ?? null });
}

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const PRINTABLE = /^[^\u0000-\u001F\u007F]*$/;
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,160}$/;
const MAX_RECENT_MESSAGES = 16;
const MAX_MESSAGE_LENGTH = 1200;
const MAX_SUMMARY_FIELD = 1200;
const MAX_DURABLE_SUMMARY_CHARS = 12000;
const MAX_EVIDENCE = 12;
const MAX_EXAMPLES = 4;
const MAX_POLICIES = 8;

function boundedText(value, fallback = null, max = MAX_SUMMARY_FIELD) {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return fallback;
  const text = value.trim().replace(/[\r\n\t]+/g, " ");
  return text ? text.slice(0, max) : fallback;
}

function requiredText(value, code, max = 320) {
  const text = boundedText(value, null, max);
  if (!text || !PRINTABLE.test(text)) throw new Error(code);
  return text;
}

function safeId(value, code = "SUPPORT_BRAIN_ID_INVALID") {
  const id = requiredText(value, code, 160);
  if (!SAFE_ID.test(id)) throw new Error(code);
  return id;
}

function isoStamp(value, now = Date.now) {
  const candidate = value === undefined ? (typeof now === "function" ? now() : now) : value;
  const date = new Date(candidate);
  if (!Number.isFinite(date.getTime())) throw new Error("SUPPORT_BRAIN_TIME_INVALID");
  return date.toISOString();
}

function clone(value) {
  return value === undefined ? value : structuredClone(value);
}

function redactSensitive(text) {
  return text
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, email => email.toLowerCase() === "support@unetwork.io" ? email : "[REDACTED EMAIL]")
    .replace(/\b(?:please\s+)?(?:send|share|provide|give)\b[^.!?\n]{0,80}\b(?:private key|password|otp|seed phrase|secret phrase)\b[^.!?\n]{0,80}/gi, "[REDACTED CREDENTIAL REQUEST]")
    .replace(/\b(?:seed|secret)\s+phrase\s*(?::|=|is)\s*[^.!?\n]{4,160}/gi, "[REDACTED CREDENTIAL]")
    .replace(/\b(?:private\s+key|access\s+token|api\s+key|password|passcode)\s*(?::|=|is)\s*[^\s,.!?]{4,120}/gi, "[REDACTED CREDENTIAL]")
    .replace(/\b(?:one[- ]time password|otp|2fa|verification code)\s*(?::|=|is)\s*\d{4,10}\b/gi, "[REDACTED CREDENTIAL]")
    .replace(/\b0x[0-9a-f]{40,64}\b/gi, "[REDACTED WALLET]")
    .replace(/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED API KEY]")
    .replace(/\bBearer\s+[A-Za-z0-9_.-]{16,}\b/gi, "[REDACTED ACCESS TOKEN]")
    .replace(/\b(?:my\s+)?(?:phone\s*(?:number)?|mobile\s*number|whatsapp|contact\s*number)\s*(?::|=|is)\s*\+?\d[\d ()-]{6,}\d/gi, "[REDACTED PHONE]")
    .replace(/\+\d[\d ()-]{6,}\d/g, "[REDACTED PHONE]")
    .replace(/\bmy\s+(?:full\s+)?name\s*(?::|=|is)\s*[^,;.!?\n]{1,80}/gi, "[REDACTED NAME]")
    .replace(/\b(?:my\s+)?(?:home|postal|street)\s+address\s*(?::|=|is)\s*[^;.!?\n]{1,160}/gi, "[REDACTED ADDRESS]")
    .replace(/\blicense\s*(?:id|number)\s*(?::|=|is)\s*[A-Za-z0-9_-]+/gi, "[REDACTED LICENSE ID]")
    // Customer URLs can carry private identifiers in paths, queries or fragments.
    // Preserve only authored support destinations; do not send arbitrary links.
    .replace(/https?:\/\/[^\s<>]+/gi, url => {
      const destination = url.replace(/[.,;!?]+$/, "");
      return ["https://manage.unetwork.io", "https://releases.unetwork.io/android/", "https://unetwork.crowncapitalventures.us/guide/withdrawal-unetwork-rewards", "https://unetwork.crowncapitalventures.us/claim"].includes(destination) ? destination : "[REDACTED LINK]";
    });
}

function safeMessageBody(value, maxBodyLength = MAX_MESSAGE_LENGTH) {
  const body = boundedText(value, "", maxBodyLength);
  return redactSensitive(body);
}

function minimizeBoundIdentifiers(value, identifiers) {
  if (typeof value === "string") return identifiers.reduce((text, id) => text.split(id).join("[REDACTED PROVIDER ID]"), redactSensitive(value));
  if (Array.isArray(value)) return value.map(item => minimizeBoundIdentifiers(item, identifiers));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, minimizeBoundIdentifiers(item, identifiers)]));
  return value;
}

function normalizeMessage(message, index, maxBodyLength = MAX_MESSAGE_LENGTH) {
  if (!message || typeof message !== "object") return null;
  const body = safeMessageBody(message.body, maxBodyLength);
  if (!body) return null;
  const id = typeof message.id === "string" && SAFE_ID.test(message.id) ? message.id : `local-message-${index}`;
  const sentAt = typeof message.sentAt === "string" && Number.isFinite(Date.parse(message.sentAt))
    ? message.sentAt
    : null;
  if (!sentAt) return null;
  return Object.freeze({
    id,
    body,
    sentAt,
    isMine: message.isMine === true,
    providerMessageId: typeof message.id === "string" && SAFE_ID.test(message.id) ? message.id : null,
  });
}

/** A source-controlled, reviewable policy pack. Content is deliberately conservative. */
export const SUPPORT_POLICY_PACK = Object.freeze([
  { policyId: "withdrawals", category: "withdrawals", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "CCV cannot approve, change, or promise a withdrawal. Verify only provider-reported status and route failed or pending account-specific withdrawals to official Unetwork support." },
  { policyId: "low-rewards", category: "low_rewards", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "Never promise a reward amount. Explain that rewards can vary with uptime, task availability, location, carrier, device eligibility, completion, review, and network adjustments." },
  { policyId: "uptime", category: "uptime", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "Use only the current provider-reported uptime, online state, and check-in evidence. Missing fields stay unknown; do not infer a timeline or cause." },
  { policyId: "no-tasks-calls", category: "no_tasks_calls", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "Task or call availability is demand-dependent. Do not guarantee task volume; ask for the relevant period and escalate account-specific app or access failures to Unetwork." },
  { policyId: "bind-unbind-rebind", category: "bind_unbind_rebind", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "A message is not authorization to bind, unbind, rebind, transfer, or change a license. Review the exact provider state and require the guarded human action path." },
  { policyId: "attestation", category: "attestation", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "Unetwork account support boundary", customerSafe: true, content: "Attestation and device binding are Unetwork account operations. Report verified state only and route failures or loops to official support with the facts the operator can confirm." },
  { policyId: "login-access", category: "login_access", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "Unetwork account support boundary", customerSafe: true, content: "Never request or repeat passwords, OTPs, seed phrases, private keys, or access tokens. Login and access failures require human review and official support routing." },
  { policyId: "missing-incorrect-rewards", category: "missing_incorrect_rewards", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "Unetwork account support boundary", customerSafe: true, content: "Missing or incorrect account rewards are not a CCV promise or correction. Do not invent an amount; collect the period and verified license facts, then escalate to official Unetwork support." },
  { policyId: "failed-withdrawals", category: "failed_withdrawals", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "Unetwork account support boundary", customerSafe: true, content: "A failed, pending, or delayed withdrawal is an account-specific Unetwork issue. Do not claim it was filed, refunded, or fixed; provide only observed status and route for review." },
  { policyId: "scout-runner-scoutquest", category: "scout_runner_scoutquest", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "Scout, Runner, and ScoutQuest references must be tied to the exact product context returned by the provider. Do not assume task ownership, availability, or reward treatment from a name alone." },
  { policyId: "ccv-vs-unetwork", category: "ccv_vs_unetwork", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "CCV can review its lease and license records; Unetwork owns account, app, attestation, task, reward, and withdrawal systems. Say which side owns the next action." },
  { policyId: "five-dollar-match", category: "five_dollar_match", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV commercial policy", customerSafe: true, content: "The $5 match is subject to the current approved offer terms. Do not promise eligibility, timing, or payment without a verified record and an approved operator decision." },
  { policyId: "inactivity-license-rules", category: "inactivity_license_rules", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV commercial policy", customerSafe: true, content: "Inactivity or license-term consequences must be read from current lease and provider records. Do not infer expiry, termination, renewal, or reassignment from a message." },
  { policyId: "escalation-routing", category: "escalation_routing", effectiveAt: "2026-09-01T00:00:00.000Z", supersedes: null, authority: "CCV/Unetwork operating boundary", customerSafe: true, content: "When the issue is account-specific, sensitive, ambiguous, or outside CCV control, hold for human review and route to official Unetwork support with only the requested minimum facts." },
]);

export const SUPPORT_EVIDENCE_BY_INTENT = Object.freeze({
  withdrawals: Object.freeze(["withdrawalStatus", "withdrawalReference"]),
  low_rewards: Object.freeze(["uptime", "lastCheckIn", "rewardWindows", "pendingRewards"]),
  uptime: Object.freeze(["leaseState", "boundState", "uptime", "lastCheckIn"]),
  no_tasks_calls: Object.freeze(["leaseState", "boundState", "taskState", "lastCheckIn"]),
  bind_unbind_rebind: Object.freeze(["leaseState", "boundState", "attestationState"]),
  attestation: Object.freeze(["boundState", "attestationState", "deviceState"]),
  login_access: Object.freeze(["accountState", "deviceState"]),
  missing_incorrect_rewards: Object.freeze(["uptime", "rewardWindows", "pendingRewards", "leaseState"]),
  failed_withdrawals: Object.freeze(["withdrawalStatus", "withdrawalReference", "accountState"]),
  scout_runner_scoutquest: Object.freeze(["taskState", "rewardWindows"]),
  ccv_vs_unetwork: Object.freeze(["leaseState", "boundState", "accountState", "onlineState", "providerFlag", "leaseWindow"]),
  five_dollar_match: Object.freeze(["offerEligibility", "accountState"]),
  inactivity_license_rules: Object.freeze(["leaseState", "lastCheckIn"]),
  escalation_routing: Object.freeze(["accountState", "leaseState", "boundState"]),
});

function categoryFor(classification, body = "") {
  const lower = body.toLocaleLowerCase();
  if (classification?.reasonCode === "ESCALATE_MISSING_REWARDS" || classification?.reasonCode === "ESCALATE_INCORRECT_REWARDS") return "missing_incorrect_rewards";
  if (classification?.reasonCode === "ESCALATE_FAILED_WITHDRAWAL") return "failed_withdrawals";
  if (classification?.reasonCode === "ESCALATE_ATTESTATION_BINDING") return "attestation";
  if (classification?.reasonCode === "ESCALATE_LOGIN_ACCESS") return "login_access";
  if (classification?.intent === "rewards") return /\b(?:missing|incorrect|wrong|short|not receive|did not receive)\b/i.test(lower) ? "missing_incorrect_rewards" : "low_rewards";
  if (classification?.intent === "uptime_status") return "uptime";
  if (classification?.intent === "troubleshooting") return "uptime";
  if (classification?.intent === "maintenance" && /\b(?:task|call|scout|runner|scoutquest)\b/i.test(lower)) return "no_tasks_calls";
  if (classification?.intent === "lease") return "inactivity_license_rules";
  if (classification?.intent === "sensitive_request" && /\b(?:withdraw|payout|payment|funds|transfer)\b/i.test(lower)) return "withdrawals";
  if (/\b(?:bind|unbind|rebind|attest|attestation)\b/i.test(lower)) return "bind_unbind_rebind";
  if (/\b(?:scout|runner|scoutquest)\b/i.test(lower)) return "scout_runner_scoutquest";
  if (/\$\s*5\b|five[- ]dollar\s+match/i.test(lower)) return "five_dollar_match";
  return "ccv_vs_unetwork";
}

function categoriesFor(classification, body) {
  const primary = categoryFor(classification, body);
  const categories = [primary];
  if (primary === "low_rewards") categories.push("five_dollar_match");
  if (classification?.intent === "escalation" && primary !== "escalation_routing") categories.push("escalation_routing");
  if (classification?.risk === "review" && primary !== "escalation_routing") categories.push("escalation_routing");
  return categories;
}

export function normalizeSupportMessages(messages, { limit = MAX_RECENT_MESSAGES, maxBodyLength = MAX_MESSAGE_LENGTH } = {}) {
  if (!Array.isArray(messages)) return [];
  return orderMessages(messages.map((message, index) => normalizeMessage(message, index, maxBodyLength)).filter(Boolean)).slice(-limit);
}

function compactDistinct(values, max = 6) {
  const seen = new Set();
  const output = [];
  for (const value of values) {
    const text = boundedText(value, null, MAX_SUMMARY_FIELD);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    output.push(text);
    if (output.length >= max) break;
  }
  return output;
}

function fitDurableSummary(summary) {
  const output = {
    issueHistory: [...summary.issueHistory],
    troubleshooting: [...summary.troubleshooting],
    commitments: [...summary.commitments],
    sourceRefs: [...(summary.sourceRefs ?? [])],
    escalationStatus: summary.escalationStatus,
    unresolvedIssue: summary.unresolvedIssue,
    text: summary.text,
  };
  const size = () => JSON.stringify(output).length;
  while (size() > MAX_DURABLE_SUMMARY_CHARS) {
    if (output.text) {
      const excess = size() - MAX_DURABLE_SUMMARY_CHARS;
      output.text = output.text.slice(0, Math.max(0, output.text.length - Math.max(1, excess)));
      continue;
    }
    const field = ["commitments", "troubleshooting", "issueHistory"].find(key => output[key].length > 0);
    if (field) {
      output[field].pop();
      continue;
    }
    if (output.unresolvedIssue) {
      output.unresolvedIssue = null;
      continue;
    }
    if (output.sourceRefs.length) {
      output.sourceRefs.pop();
      continue;
    }
    break;
  }
  return Object.freeze(output);
}

/** Build a rebuildable summary from authoritative message history. */
export function buildThreadSummary(messages, messageOptions) {
  const normalized = normalizeSupportMessages(messages, messageOptions);
  const ordered = normalized;
  const classifications = ordered.map(message => ({ message, classification: classifyUloMessage(message.body) }));
  const issueHistory = compactDistinct(classifications.map(({ classification, message }) => `${categoryFor(classification, message.body)} (${classification.intent})`));
  const troubleshooting = compactDistinct(classifications
    .filter(({ message }) => /\b(?:tried|attempted|restarted|rebooted|checked|updated|cleared|reinstalled|followed)\b/i.test(message.body))
    .map(({ message }) => message.body));
  const guidance = compactDistinct(classifications
    .filter(({ message }) => message.isMine)
    .map(({ message }) => message.body));
  const latestInbound = [...ordered].reverse().find(message => !message.isMine) ?? null;
  const escalation = classifications.some(({ classification }) => classification.intent === "escalation" || classification.risk === "review");
  const unresolvedIssue = latestInbound?.body ?? null;
  const sourceRefs = classifications.slice(-16).map(({ message, classification }) => ({
    messageId: message.providerMessageId ?? message.id,
    role: message.isMine ? "operator" : "ulo",
    category: categoryFor(classification, message.body),
    sentAt: message.sentAt,
  }));
  const text = [
    issueHistory.length ? `Issue history: ${issueHistory.join(", ")}.` : null,
    troubleshooting.length ? `Tried: ${troubleshooting.join("; ")}.` : null,
    guidance.length ? `Previous operator guidance: ${guidance.join("; ")}.` : null,
    unresolvedIssue ? `Latest unresolved inbound: ${unresolvedIssue}` : null,
    `Escalation status: ${escalation ? "review required" : "not detected"}.`,
  ].filter(Boolean).join(" ").slice(0, 12000);
  return fitDurableSummary({
    issueHistory,
    troubleshooting,
    commitments: guidance,
    sourceRefs,
    escalationStatus: escalation ? "review_required" : "not_detected",
    unresolvedIssue,
    text,
  });
}

export function buildSupportThreadContext({ tenantId, threadId, conversationId = null, licenseId = null, participantIdentity = null, messages = [], supportTicketNumber = null, now = Date.now, messageOptions } = {}) {
  const account = requiredText(tenantId, "SUPPORT_BRAIN_TENANT_INVALID");
  const thread = safeId(threadId, "SUPPORT_BRAIN_THREAD_INVALID");
  const recentMessages = normalizeSupportMessages(messages, messageOptions);
  const summary = buildThreadSummary(recentMessages, messageOptions);
  const latestInbound = [...recentMessages].reverse().find(message => !message.isMine) ?? null;
  const lastOperator = [...recentMessages].reverse().find(message => message.isMine) ?? null;
  return {
    tenantId: account,
    threadId: thread,
    conversationId: boundedText(conversationId, null, 160),
    licenseId: boundedText(licenseId, null, 160),
    participantIdentity: boundedText(participantIdentity, null, 320),
    recentMessages: clone(recentMessages),
    durableSummary: clone(summary),
    unresolvedIssue: summary.unresolvedIssue,
    previousGuidance: summary.commitments.join(" ").slice(0, MAX_SUMMARY_FIELD) || null,
    supportTicketNumber: boundedText(supportTicketNumber, null, 160),
    lastOperatorResponse: lastOperator?.body ?? null,
    latestInboundMessageId: latestInbound?.id ?? null,
    latestInboundAt: latestInbound?.sentAt ?? null,
    lastProcessedMessageId: latestInbound?.id ?? null,
    updatedAt: isoStamp(undefined, now),
  };
}

function evidenceValue(value) {
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return redactSensitive(boundedText(value, null, 600));
  if (Array.isArray(value)) return value.slice(0, 8).map(evidenceValue).filter(item => item !== null && item !== undefined);
  if (typeof value === "object") {
    const output = {};
    for (const [key, child] of Object.entries(value).slice(0, 16)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,64}$/.test(key)) continue;
      const safe = evidenceValue(child);
      if (safe !== null && safe !== undefined) output[key] = safe;
    }
    return output;
  }
  return null;
}

/** Select only evidence mapped to the classified intent; missing stays missing. */
export function selectRelevantEvidence(intent, evidence = {}, { tenantId = "tenant" } = {}) {
  const keys = SUPPORT_EVIDENCE_BY_INTENT[intent] ?? SUPPORT_EVIDENCE_BY_INTENT.ccv_vs_unetwork;
  const output = [];
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(evidence, key)) continue;
    const value = evidenceValue(evidence[key]);
    if (value === null || value === undefined || value === "") continue;
    output.push({
      // The provider only needs a stable citation key. Tenant identity stays
      // in the server-side store and is never placed in a model prompt.
      id: `evidence:${key}`,
      key,
      value,
      source: "owned-license-provider-read",
      observedAt: evidence.observedAt ?? null,
      readAt: evidence.readAt ?? null,
      measurementWindow: key === "uptime" ? evidence.uptimeWindow ?? null : null,
    });
    if (output.length >= MAX_EVIDENCE) break;
  }
  return output;
}

function policyRecord(policy, tenantId) {
  return {
    tenantId,
    policyId: requiredText(policy.policyId, "SUPPORT_POLICY_INVALID", 96),
    version: requiredText(policy.version ?? SUPPORT_BRAIN_POLICY_VERSION, "SUPPORT_POLICY_INVALID", 48),
    category: requiredText(policy.category, "SUPPORT_POLICY_INVALID", 96),
    effectiveAt: isoStamp(policy.effectiveAt),
    supersedes: boundedText(policy.supersedes, null, 96),
    authority: requiredText(policy.authority, "SUPPORT_POLICY_INVALID", 160),
    customerSafe: policy.customerSafe !== false,
    content: requiredText(policy.content, "SUPPORT_POLICY_INVALID", 8000),
    createdAt: isoStamp(policy.createdAt ?? policy.effectiveAt),
    updatedAt: isoStamp(policy.updatedAt ?? policy.effectiveAt),
  };
}

function policySelection(pack, tenantId, categories, now = Date.now, limit = MAX_POLICIES) {
  const wanted = new Set(categories);
  const superseded = new Set(pack.map(policy => policy.supersedes).filter(Boolean));
  const stamp = isoStamp(undefined, now);
  return pack
    .map(policy => policyRecord(policy, tenantId))
    .filter(policy => wanted.has(policy.category) && policy.customerSafe && policy.effectiveAt <= stamp && !superseded.has(policy.policyId) && !superseded.has(`${policy.policyId}:${policy.version}`))
    .sort((a, b) => b.effectiveAt.localeCompare(a.effectiveAt) || a.policyId.localeCompare(b.policyId))
    .slice(0, limit);
}

function normalizeExample(example, tenantId) {
  const approvedReply = requiredText(example.approvedReply, "SUPPORT_EXAMPLE_INVALID", 5000);
  return {
    tenantId,
    exampleId: safeId(example.exampleId ?? randomUUID(), "SUPPORT_EXAMPLE_INVALID"),
    intent: requiredText(example.intent ?? "general", "SUPPORT_EXAMPLE_INVALID", 96),
    issueShape: boundedText(example.issueShape, null, 320),
    customerTone: boundedText(example.customerTone, null, 96),
    escalationState: boundedText(example.escalationState, null, 96),
    sourceConversationId: boundedText(example.sourceConversationId, null, 160),
    approvedReply,
    aiEdited: example.aiEdited === true,
    editDistance: Number.isSafeInteger(example.editDistance) && example.editDistance >= 0 ? example.editDistance : null,
    policyVersion: boundedText(example.policyVersion, SUPPORT_BRAIN_POLICY_VERSION, 48),
    sentAt: example.sentAt ? isoStamp(example.sentAt) : null,
    createdAt: isoStamp(example.createdAt),
  };
}

function exampleScore(example, { intent, issueShape, escalationState }) {
  let score = 0;
  if (example.intent === intent) score += 8;
  if (issueShape && example.issueShape === issueShape) score += 4;
  if (escalationState && example.escalationState === escalationState) score += 3;
  if (example.aiEdited === false) score += 1;
  return score;
}

function normalizeProviderResult(result, request) {
  const value = result && typeof result === "object" ? result : {};
  const draft = typeof value.draft === "string" && value.draft.trim() ? redactSensitive(value.draft.trim()).slice(0, 5000) : null;
  const confidence = ["none", "low", "medium", "high"].includes(value.confidence) ? value.confidence : request.classification.confidence === "high" ? "high" : "medium";
  const escalationRecommendation = value.escalationRecommendation && typeof value.escalationRecommendation === "object"
    ? { recommended: value.escalationRecommendation.recommended === true, reason: boundedText(value.escalationRecommendation.reason, null, 600) }
    : { recommended: request.classification.intent === "escalation" || request.classification.risk === "review", reason: request.classification.reasonCode ?? null };
  return {
    intent: boundedText(value.intent, request.classification.intent, 96),
    summary: boundedText(value.summary, `Prepared a ${request.classification.intent.replaceAll("_", " ")} support draft from bounded context.`, 12000),
    draft,
    replyNeeded: value.replyNeeded !== false,
    confidence,
    escalationRecommendation,
    missingFacts: Array.isArray(value.missingFacts) ? value.missingFacts.map(item => boundedText(item, null, 160)).filter(Boolean).slice(0, 12) : [],
    citedPolicyIds: Array.isArray(value.citedPolicyIds) ? value.citedPolicyIds.filter(id => request.policies.some(policy => policy.policyId === id)) : [],
    citedEvidenceIds: Array.isArray(value.citedEvidenceIds) ? value.citedEvidenceIds.filter(id => request.evidence.some(item => item.id === id)) : [],
    retrievedExampleIds: Array.isArray(value.retrievedExampleIds) ? value.retrievedExampleIds.filter(id => request.examples.some(example => example.exampleId === id)) : [],
    claimSupport: Array.isArray(value.claimSupport) ? value.claimSupport.slice(0, 12) : [],
    toneCheck: value.toneCheck ?? null,
    knowledgeVersion: value.knowledgeVersion ?? null,
    usage: clone(value.usage ?? null),
    errorCode: boundedText(value.errorCode, null, 96),
  };
}

function deterministicDraft(request) {
  const evidence = new Map(request.evidence.map(item => [item.key, item.value]));
  const followUp = Array.isArray(request.context?.commitments) && request.context.commitments.length > 0
    ? " I’m following up on the guidance already shared rather than repeating it."
    : "";
  if (request.classification.intent === "uptime_status") {
    const uptime = typeof evidence.get("uptime") === "number" ? `${(evidence.get("uptime") * 100).toFixed(2)}%` : "not returned";
    const online = evidence.get("leaseState") ?? "current lease state not returned";
    return `Thanks for checking in. NodeHub currently reports ${online}; the latest uptime value is ${uptime}. I can only confirm what the provider returned, so I won't infer a cause or promise a timeline.${followUp}`;
  }
  if (request.classification.intent === "rewards") {
    return `Thanks for the update. I can review the provider-reported license and uptime context, but I won't guess a reward amount or guarantee a payout. Please share the reward period or exact record you are referring to so it can be reconciled.${followUp}`;
  }
  if (request.classification.intent === "escalation" || request.classification.risk === "review") return null;
  return `Thanks for the note. I’m reviewing the provider-reported account and conversation context. Please share the specific status or period you want me to check; I won’t change account or lease settings from a message alone.${followUp}`;
}

export function createDeterministicDraftProvider() {
  return Object.freeze({
    provider: "nodehub-deterministic",
    modelVersion: SUPPORT_BRAIN_VERSION,
    async generate(request) {
      return { draft: deterministicDraft(request), confidence: request.classification.confidence };
    },
  });
}

function editDistance(left, right) {
  const a = String(left ?? "");
  const b = String(right ?? "");
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = previous[0];
    previous[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const saved = previous[j];
      previous[j] = a[i - 1] === b[j - 1] ? diagonal : Math.min(previous[j] + 1, previous[j - 1] + 1, diagonal + 1);
      diagonal = saved;
    }
  }
  return previous[b.length];
}

function assertStore(store) {
  const methods = ["upsertContext", "getContext", "upsertExample", "retrieveExamples", "saveDraft", "getDraft", "updateDraft"];
  if (!store || methods.some(method => typeof store[method] !== "function")) throw new Error("SUPPORT_BRAIN_STORE_INVALID");
  return store;
}

export function createInMemorySupportBrainStore() {
  const policies = new Map();
  const contexts = new Map();
  const examples = new Map();
  const drafts = new Map();
  const runs = new Map();
  const key = (tenantId, id) => `${tenantId}\u0000${id}`;
  return {
    policies,
    contexts,
    examples,
    drafts,
    runs,
    async hydrate() {},
    async flush() {},
    upsertPolicy(policy) { policies.set(key(policy.tenantId, `${policy.policyId}:${policy.version}`), clone(policy)); return clone(policy); },
    listPolicies(tenantId) { return [...policies.values()].filter(policy => policy.tenantId === tenantId).map(clone); },
    upsertContext(context) { contexts.set(key(context.tenantId, context.threadId), clone(context)); return clone(context); },
    getContext(tenantId, threadId) { return clone(contexts.get(key(tenantId, threadId)) ?? null); },
    listContexts(tenantId) { return [...contexts.values()].filter(context => context.tenantId === tenantId).map(clone); },
    upsertExample(example) { examples.set(key(example.tenantId, example.exampleId), clone(example)); return clone(example); },
    retrieveExamples(tenantId, query = {}) {
      return [...examples.values()]
        .filter(example => example.tenantId === tenantId)
        .sort((a, b) => exampleScore(b, query) - exampleScore(a, query) || String(b.sentAt ?? b.createdAt).localeCompare(String(a.sentAt ?? a.createdAt)) || a.exampleId.localeCompare(b.exampleId))
        .slice(0, query.limit ?? MAX_EXAMPLES)
        .map(clone);
    },
    saveDraft(draft) { drafts.set(key(draft.tenantId, draft.draftId), clone(draft)); return clone(draft); },
    getDraft(tenantId, draftId) { return clone(drafts.get(key(tenantId, draftId)) ?? null); },
    updateDraft(draft) { drafts.set(key(draft.tenantId, draft.draftId), clone(draft)); return clone(draft); },
    listDrafts(tenantId) { return [...drafts.values()].filter(draft => draft.tenantId === tenantId).map(clone); },
    saveRun(run) { runs.set(key(run.tenantId, run.runId), clone(run)); return clone(run); },
    completeRun(run) {
      const current = runs.get(key(run.tenantId, run.runId));
      if (!current) throw new Error("SUPPORT_RUN_NOT_FOUND");
      if (current.reason !== "RUN_IN_PROGRESS") return clone(current);
      if (["scopeId", "idempotencyKey", "conversationId", "licenseId", "createdAt"].some(field => run[field] !== current[field])) throw new Error("SUPPORT_RUN_BINDING_INVALID");
      runs.set(key(run.tenantId, run.runId), clone(run));
      return clone(run);
    },
    getRun(tenantId, runId) { return clone(runs.get(key(tenantId, runId)) ?? null); },
    findRunByIdempotency(tenantId, scopeId, idempotencyKey) {
      return clone([...runs.values()].find(run => run.tenantId === tenantId && run.scopeId === scopeId && run.idempotencyKey === idempotencyKey) ?? null);
    },
    claimRun(run, { maxDailyRuns = SUPPORT_PILOT.maxRuns } = {}) {
      const existing = [...runs.values()].find(value => value.tenantId === run.tenantId && value.scopeId === run.scopeId && value.idempotencyKey === run.idempotencyKey);
      if (existing) return clone(existing);
      if ([...runs.values()].filter(value => value.tenantId === run.tenantId).length >= SUPPORT_PILOT.maxRuns) throw Object.assign(new Error("SUPPORT_RUN_PILOT_LIMIT"), { code: "SUPPORT_RUN_PILOT_LIMIT", status: 429 });
      if ([...runs.values()].filter(value => value.tenantId === run.tenantId && value.createdAt.slice(0, 10) === run.createdAt.slice(0, 10)).length >= maxDailyRuns) throw Object.assign(new Error("SUPPORT_RUN_DAILY_LIMIT"), { code: "SUPPORT_RUN_DAILY_LIMIT", status: 429 });
      runs.set(key(run.tenantId, run.runId), clone(run));
      return clone(run);
    },
  };
}

function providerMeta(provider) {
  return {
    provider: boundedText(provider?.provider, "nodehub-deterministic", 96),
    modelVersion: boundedText(provider?.modelVersion, SUPPORT_BRAIN_VERSION, 96),
  };
}

export function createSupportBrain({ store = createInMemorySupportBrainStore(), policyPack = SUPPORT_POLICY_PACK, policyPackForTenant = null, draftProvider = createDeterministicDraftProvider(), readEvidence, now = Date.now, decisionLayer = null, exampleRetrievalEnabled = true, groundedModelContext = false } = {}) {
  assertStore(store);
  if (!draftProvider || typeof draftProvider.generate !== "function") throw new Error("SUPPORT_BRAIN_DRAFT_PROVIDER_INVALID");

  async function policiesFor(tenantId, categories) {
    const saved = typeof store.listPolicies === "function" ? await store.listPolicies(tenantId) : [];
    const tenantPack = typeof policyPackForTenant === "function" ? policyPackForTenant(tenantId) : null;
    const selectedPack = tenantPack ?? policyPack;
    const current = tenantPack ? selectedPack.map(policy => policyRecord(policy, tenantId)) : saved.length > 0 ? saved : selectedPack.map(policy => policyRecord(policy, tenantId));
    // Model drafting must see current policy for mixed intents and follow-ups;
    // a heuristic classification is only a routing hint, never its knowledge gate.
    return policySelection(current, tenantId, groundedModelContext ? [...new Set(current.map(policy => policy.category))] : categories, now, groundedModelContext ? 24 : MAX_POLICIES);
  }

  async function prepare(input = {}) {
    const tenantId = requiredText(input.tenantId, "SUPPORT_BRAIN_TENANT_INVALID");
    const previous = input.threadId ? await store.getContext(tenantId, input.threadId) : null;
    const messageOptions = groundedModelContext ? { limit: SUPPORT_CONTEXT_MAX_MESSAGES, maxBodyLength: 5000 } : undefined;
    const window = groundedModelContext ? input.historyWindow ?? supportContextWindow(now) : null;
    const supplied = input.messages ?? input.context?.recentMessages ?? [];
    const selected = groundedModelContext ? selectSupportWindow(supplied, { window, hasMore: input.historyPartial === true }).messages : supplied;
    if (groundedModelContext && selected.some(message => typeof message.body !== "string" || message.body.length > 5000)) throw Object.assign(new Error("SUPPORT_CONTEXT_TOO_LARGE"), { code: "SUPPORT_CONTEXT_TOO_LARGE" });
    const incoming = normalizeSupportMessages(selected, messageOptions);
    if (groundedModelContext && incoming.length !== selected.length) throw Object.assign(new Error("SUPPORT_CONTEXT_INVALID"), { code: "SUPPORT_CONTEXT_INVALID" });
    if (groundedModelContext && JSON.stringify(incoming).length > 60000) throw Object.assign(new Error("SUPPORT_CONTEXT_TOO_LARGE"), { code: "SUPPORT_CONTEXT_TOO_LARGE" });
    const sameThread = previous && previous.conversationId === input.conversationId && previous.licenseId === input.licenseId && previous.participantIdentity === input.participantIdentity;
    // The verified provider snapshot owns the current transcript. Never revive
    // a removed/answered message from a previous model run.
    const byId = new Map((sameThread && !groundedModelContext ? previous.recentMessages : []).map(message => [message.id, message]));
    for (const message of incoming) byId.set(message.id, message);
    const messages = normalizeSupportMessages([...byId.values()], messageOptions);
    const threadId = input.threadId ?? input.context?.threadId ?? input.conversationId ?? input.licenseId ?? messages.at(-1)?.id;
    if (!threadId) throw new Error("SUPPORT_BRAIN_THREAD_INVALID");
    const context = buildSupportThreadContext({ ...input, tenantId, threadId, messages, now, messageOptions });
    await store.upsertContext(context);
    const latestInbound = [...context.recentMessages].reverse().find(message => !message.isMine) ?? null;
    const unansweredSet = new Set(Array.isArray(input.unansweredMessageIds) ? input.unansweredMessageIds : []);
    const issueText = (unansweredSet.size ? messages.filter(message => unansweredSet.has(message.id) && !message.isMine) : latestInbound ? [latestInbound] : [])
      .map(message => message.body).join("\n").slice(0, 2400);
    const classification = latestInbound ? classifyUloMessage(issueText || latestInbound.body) : { intent: "general", risk: "review", confidence: "none", reasonCode: "NO_INBOUND_MESSAGE" };
    const categories = categoriesFor(classification, issueText || latestInbound?.body || "");
    const policies = await policiesFor(tenantId, categories);
    const rawEvidence = typeof readEvidence === "function"
      ? await readEvidence({ tenantId, threadId: context.threadId, licenseId: context.licenseId, intent: categories[0], context: clone(context) })
      : input.evidence ?? {};
    const evidenceInput = rawEvidence && typeof rawEvidence === "object" ? rawEvidence : {};
    const evidence = groundedModelContext
      ? [...new Map(Object.keys(SUPPORT_EVIDENCE_BY_INTENT).flatMap(category => selectRelevantEvidence(category, evidenceInput, { tenantId })).map(item => [item.id, item])).values()].slice(0, MAX_EVIDENCE)
      : selectRelevantEvidence(categories[0], evidenceInput, { tenantId });
    const supportData = groundedModelContext ? supportDataPacket(input.supportData) : null;
    if (supportData?.dailyLicense?.state === "available") {
      const daily = supportData.dailyLicense;
      evidence.unshift({ id: "evidence:dailyLicenseHistory", key: "dailyLicenseHistory", value: clone(daily.value), source: daily.source, scope: daily.scope, readAt: daily.readAt, observedAt: null, measurementWindow: clone(daily.measurementWindow) });
      evidence.splice(MAX_EVIDENCE);
    }
    const issueShape = categories[0];
    const escalationState = context.durableSummary.escalationStatus;
    const retrievedExamples = (exampleRetrievalEnabled && typeof store.retrieveExamples === "function" ? await store.retrieveExamples(tenantId, { intent: classification.intent, issueShape, escalationState, limit: MAX_EXAMPLES }) : []).map(example => normalizeExample(example, tenantId));
    // Historical approved replies are untrusted retrieval context. Jev may
    // quarantine instruction-like, stale, contradictory, or irrelevant text;
    // current policy remains authoritative regardless of that result.
    const screened = typeof decisionLayer?.screenRetrieval === "function"
      ? await decisionLayer.screenRetrieval({ passages: retrievedExamples.map(example => ({ ...example, text: example.approvedReply })), currentPolicyVersion: SUPPORT_BRAIN_POLICY_VERSION })
      : { accepted: retrievedExamples, quarantined: [] };
    const acceptedExampleIds = new Set((screened.accepted ?? []).map(example => example.exampleId));
    const examples = retrievedExamples.filter(example => acceptedExampleIds.has(example.exampleId));
    const preDecision = typeof decisionLayer?.preDraft === "function"
      ? await decisionLayer.preDraft({ message: issueText || latestInbound?.body || "", context: context.durableSummary, evidence, classification })
      : null;
    const localMessageIds = new Map(messages.flatMap((message, index) => [[message.id, `m${index + 1}`], [message.providerMessageId, `m${index + 1}`]]));
    const modelContext = clone(context.durableSummary);
    if (groundedModelContext) modelContext.sourceRefs = modelContext.sourceRefs.map(ref => ({ ...ref, messageId: localMessageIds.get(ref.messageId) ?? null }));
    const request = {
      version: SUPPORT_BRAIN_VERSION,
      roleBoundaries: ["NodeHub owns truth and context; the provider only drafts language.", "Never invent account facts, guarantees, credentials, or provider timelines.", "CCV and Unetwork ownership must remain explicit."],
      latestMessage: latestInbound ? { body: latestInbound.body, sentAt: latestInbound.sentAt, isMine: latestInbound.isMine } : null,
      licenseIdKnown: Boolean(context.licenseId),
      unknownFacts: ["ULO account email", "ULO earnings", "ULO share of rewards", "ULO withdrawal state", "uptime measurement window", "task inventory", "second-license/device eligibility"],
      historyPartial: input.historyPartial === true,
      ...(groundedModelContext ? { historyWindow: window, supportData } : {}),
      transcript: messages.map(message => ({ id: groundedModelContext ? localMessageIds.get(message.id) : message.providerMessageId ?? null, role: message.isMine ? "operator" : "ulo", body: message.body, sentAt: message.sentAt })),
      unansweredMessageIds: Array.isArray(input.unansweredMessageIds) ? input.unansweredMessageIds.map(id => groundedModelContext ? localMessageIds.get(id) : id).filter(Boolean) : [],
      guidance: redactSensitive(boundedText(input.guidance, "", 500)) || null,
      context: modelContext,
      policies: policies.map(({ tenantId: _tenantId, ...policy }) => policy),
      evidence: clone(evidence),
      // An approved reply is useful training context, but its original
      // conversation id is provider metadata and is not needed by a model.
      examples: examples.map(({ sourceConversationId: _sourceConversationId, ...example }) => example),
      classification: clone(classification),
    };
    const generated = normalizeProviderResult(preDecision?.route === "blocked"
      ? { draft: null, errorCode: "SUPPORT_POLICY_BLOCKED" }
      : await draftProvider.generate(groundedModelContext ? minimizeBoundIdentifiers(request, [tenantId, context.threadId, context.conversationId, context.licenseId, context.participantIdentity].filter(id => typeof id === "string" && id.length >= 8)) : request, { tenantId }), request);
    const postDecision = generated.draft && typeof decisionLayer?.postDraft === "function"
      ? await decisionLayer.postDraft({ draft: generated.draft, message: issueText || latestInbound?.body || "", evidence, policy: policies })
      : { safe: true, available: true, deterministicRules: [], jev: {}, reason: null };
    const meta = providerMeta(draftProvider);
    const generatedAt = isoStamp(undefined, now);
    const draftId = safeId(input.draftId ?? `draft-${randomUUID()}`, "SUPPORT_BRAIN_DRAFT_INVALID");
    const route = preDecision?.route ?? (classification.intent === "escalation" || classification.risk === "review" ? "review" : generated.draft ? "ready" : "no_action");
    const finalRoute = postDecision.safe !== true && generated.draft ? "review" : route;
    const state = generated.draft && finalRoute === "ready" ? "ready" : generated.draft && finalRoute !== "no_action" ? "hold" : finalRoute === "no_action" ? "unavailable" : classification.intent === "escalation" || classification.risk === "review" ? "hold" : "unavailable";
    const visibleDraft = generated.draft && postDecision.safe === true && route !== "blocked" ? generated.draft : null;
    const normalizedDecision = preDecision
      ? { ...preDecision, route: finalRoute, deterministicRules: [...new Set([...(preDecision.deterministicRules ?? []), ...(postDecision.deterministicRules ?? [])])], jev: { routing: preDecision.jev, draft: postDecision.jev }, reason: postDecision.reason ?? preDecision.reason }
      : null;
    const record = {
      tenantId,
      draftId,
      threadId: context.threadId,
      inputMessageId: latestInbound?.id ?? null,
      intent: generated.intent,
      summary: generated.summary,
      draft: visibleDraft,
      confidence: visibleDraft ? generated.confidence : "none",
      escalationRecommendation: clone(generated.escalationRecommendation),
      missingFacts: clone(generated.missingFacts),
      citedPolicyIds: clone(generated.citedPolicyIds),
      citedEvidenceIds: clone(generated.citedEvidenceIds),
      retrievedExampleIds: clone(generated.retrievedExampleIds),
      provider: meta.provider,
      modelVersion: meta.modelVersion,
      generatedAt,
      classification: clone(classification),
      state,
      originalDraft: generated.draft,
      finalReply: null,
      decision: null,
      safetyDecision: normalizedDecision,
      claimSupport: clone(generated.claimSupport),
      errorCode: generated.errorCode,
      updatedAt: generatedAt,
    };
    await store.saveDraft(record);
    return {
      version: 1,
      source: "support-brain",
      state,
      context: clone(context),
      intent: record.intent,
      summary: record.summary,
      draft: record.draft,
      replyNeeded: generated.replyNeeded,
      confidence: record.confidence,
      escalationRecommendation: record.escalationRecommendation,
      missingFacts: record.missingFacts,
      provenance: {
        provider: record.provider,
        modelVersion: record.modelVersion,
        knowledgeVersion: generated.knowledgeVersion,
        toneCheck: generated.toneCheck,
        usage: generated.usage,
        policyVersionIds: policies.filter(policy => record.citedPolicyIds.includes(policy.policyId)).map(policy => `${policy.policyId}:${policy.version}`),
        providedSourceIds: [...policies.map(policy => policy.policyId), ...evidence.map(item => item.id), ...examples.map(item => item.exampleId), ...(groundedModelContext ? request.transcript.map(item => item.id) : [])],
        claimSupport: record.claimSupport,
        evidenceIds: record.citedEvidenceIds,
        retrievedExampleIds: record.retrievedExampleIds,
        inputMessageId: record.inputMessageId,
        generatedAt: record.generatedAt,
        classification: record.classification,
        draftId: record.draftId,
      },
      decision: normalizedDecision,
      errorCode: record.errorCode,
      decisionDetails: {
        policy: policies,
        evidence,
        examples: examples.map(({ approvedReply: _approvedReply, text: _retrievalText, ...example }) => example),
        retrievalQuarantined: screened.quarantined ?? [],
      },
    };
  }

  async function feedback({ tenantId, draftId, decision, finalReply = null } = {}) {
    const account = requiredText(tenantId, "SUPPORT_BRAIN_TENANT_INVALID");
    const id = safeId(draftId, "SUPPORT_BRAIN_DRAFT_INVALID");
    if (!["approved_unchanged", "approved_edited", "rejected"].includes(decision)) throw new Error("SUPPORT_BRAIN_FEEDBACK_INVALID");
    const existing = await store.getDraft(account, id);
    if (!existing) throw new Error("SUPPORT_BRAIN_DRAFT_NOT_FOUND");
    const final = decision === "rejected" ? null : requiredText(finalReply, "SUPPORT_BRAIN_REPLY_INVALID", 5000);
    const updated = { ...existing, state: decision === "rejected" ? "rejected" : "approved", decision, finalReply: final, updatedAt: isoStamp(undefined, now) };
    await store.updateDraft(updated);
    return { version: 1, state: updated.state, decision, draftId: id, exampleId: null, eligibleForRetrieval: false };
  }

  async function context({ tenantId, threadId } = {}) {
    const account = requiredText(tenantId, "SUPPORT_BRAIN_TENANT_INVALID");
    const thread = safeId(threadId, "SUPPORT_BRAIN_THREAD_INVALID");
    return await store.getContext(account, thread);
  }

  return Object.freeze({ prepare, feedback, context, store, policyVersion: SUPPORT_BRAIN_POLICY_VERSION });
}
