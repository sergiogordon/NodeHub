import { ProviderError } from "./provider-http.mjs";
import { normalizeMessagingConversation } from "./schemas.mjs";
import { parseMessagingQuery } from "./license-messaging.mjs";
import { replyContext } from "./message-context.mjs";
import { formatUptimePercent, uloReplyUptimeNudge } from "./ulo-reply-license-metrics.mjs";
import {
  isFirstUloOperatorReply,
  isLightweightInboundIssue,
  polishSupportReplyTypographyOnly,
} from "./support-reply-style.mjs";

export const MESSAGE_ASSIST_DRAFT_ROUTE = "/api/licenses/messaging/assist/draft";
export const MESSAGE_ASSIST_BATCH_ROUTE = "/api/licenses/messaging/assist/batch";
export const MESSAGE_ASSIST_ROUTES = new Set([MESSAGE_ASSIST_DRAFT_ROUTE, MESSAGE_ASSIST_BATCH_ROUTE]);

// Account-specific problems that CCV does not own belong to official Unetwork
// support. The assist layer never answers them as if CCV controlled rewards,
// withdrawals, attestation, or the app; it recommends escalation, shows the
// operator the verified facts NodeHub actually holds, and lists the facts only
// the ULO can supply. NodeHub never sends an escalation itself.
export const MESSAGE_ASSIST_ESCALATION_DESTINATION = "support@unetwork.io";
export const MESSAGE_ASSIST_ESCALATION_FACTS = Object.freeze([
  "account_email",
  "license_id",
  "device_or_app_version",
  "country_or_carrier",
  "issue_start",
  "steps_attempted",
  "screenshot_or_transaction_reference",
]);

// The first assistant is intentionally provider-agnostic and deterministic.
// A future model can sit behind this contract after a model provider, prompt
// boundary, retention policy, and evaluation set are accepted. Until then,
// NodeHub can still produce useful, source-backed drafts without sending
// account data to a new service or pretending that a model is available.
export const MESSAGE_ASSIST_CONTRACT = Object.freeze({
  id: "message-assist",
  engine: "nodehub-policy-v1",
  readOnly: true,
  maxContextMessages: 8,
  maxBatchItems: 12,
  maxConcurrency: 3,
});

const MAX_PAGE = 5001;
const MAX_BATCH_ITEMS = MESSAGE_ASSIST_CONTRACT.maxBatchItems;
const MAX_CONTEXT_MESSAGES = MESSAGE_ASSIST_CONTRACT.maxContextMessages;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const SAFE_CODE = /^[A-Z0-9_]{1,80}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

// "didn't" and "did not" are both accepted; the portal text is free-form.
const NOT = "(?: ?n[’']?t| not)";
const REWARD_NOUN = "(?:rewards?|earnings?|allocations?|incentives?|commissions?|payouts?|(?:reward|incentive|commission|payout|earning) amounts?)";
const MISSING_REWARDS_CUE = `(?:missing|missed|did${NOT} (?:get|receive|arrive)|never (?:got|received|arrived)|not (?:received|credited|arrived)|have${NOT} (?:received|got|been credited)|has${NOT} (?:received|got|been credited)|stopped|no (?:longer )?(?:rewards?|earnings?|allocations?|incentives?|commissions?|payouts?))`;
const INCORRECT_REWARDS_CUE = `(?:incorrect|wrong|inaccurate|miscalculat\\w*|not correct|too low|lower than (?:expected|before|usual)|less than (?:expected|before|usual)|short(?:ed)?|do(?:es)?${NOT} match|not match(?:ing)?)`;
const WITHDRAWAL_NOUN = "(?:withdraw(?:al|als)?|payouts?|payments?|funds?|transfers?|cash ?outs?)";
const WITHDRAWAL_ISSUE = `(?:fail(?:ed|s|ure)?|pending|stuck|on hold|not (?:arrived|received|processed|credited)|never (?:arrived|received|processed|credited)|have${NOT} (?:arrived|been processed|been credited|gone through)|has${NOT} (?:arrived|been processed|been credited|gone through)|rejected|delayed|error|did${NOT} (?:arrive|process|go through)|repeatedly fail\\w*)`;
const ATTESTATION_NOUN = "(?:attest(?:ation|ed)?|bind(?:ing|er)?|rebind(?:ing)?|unbind(?:ing)?|bound)";
const ATTESTATION_ISSUE = `(?:issue|problem|fail(?:ed|ure|s)?|stuck|loop(?:ing|ed)?|repeat(?:ed|ing|edly)?|keeps? (?:fail\\w*|revert\\w*|loop\\w*)|error|cannot|can${NOT}|unable|not (?:working|completing|going through)|wo${NOT} (?:complete|bind|attest))`;
const LOGIN_ACTION = "(?:log ?in|logging in|sign ?in|signing in|log ?out|sign ?out|locked out|access (?:my )?account|access the (?:app|portal|dashboard)|open the app|use the app|reset (?:my )?password|password)";
const LOGIN_ISSUE = `(?:cannot|can${NOT}|unable to|fail(?:ed|ing|s|ure)? (?:to )?|not able to|problem|issue|error|keeps? (?:logging|signing) (?:me )?out|logged out|loop(?:ing|s)?|stuck)`;
const UNEXPECTED_LICENSE_CUE = `(?:unexpected|weird|strange|odd|surprising|disappear(?:ed|s|ing)?|vanish(?:ed|es)?|missing|deleted|removed|dropped|went missing|not (?:showing|appearing|recognized|working|listed)|do(?:es)?${NOT} (?:show|appear|work|match)|broken)`;
const LICENSE_NOUN = "(?:licen[cs]es?|uids?|nodes?|leases?)";
const BUG_CUE = "(?:bug|bugs|buggy|crash(?:es|ed|ing)?|glitch(?:es|y)?|freeze(?:s|zing)?|frozen|blank screen|white screen|error message|app (?:closes|closing|shuts down|hangs)|stuck on (?:loading|the splash)|not (?:opening|loading))";
const REPRODUCIBLE_CUE = "(?:every ?time|reproduc\\w*|reliably|always|consistently|repeatedly|again and again|on every|each time|steps to reproduce)";

function currentTime(now) {
  const value = typeof now === "function" ? now() : now;
  return Number.isFinite(value) ? value : Date.now();
}

function safeCode(error, fallback = "ASSIST_ITEM_UNAVAILABLE") {
  return error && typeof error.code === "string" && SAFE_CODE.test(error.code) ? error.code : fallback;
}

function safeText(value, fallback, maxLength = 160) {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return fallback;
  const normalized = value.trim().replace(/[\r\n\t]+/g, " ");
  return normalized ? normalized.slice(0, maxLength) : fallback;
}

function displayDate(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return null;
  return value.slice(0, 10);
}

function displayPercent(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) return null;
  return `${(value * 100).toFixed(2)}%`;
}

function safeLicenseId(value) {
  return typeof value === "string" && SAFE_ID.test(value) ? value : "unknown-license";
}

function displayAlias(value) {
  return safeText(value, "this license", 120);
}

function parsePage(value, code) {
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE) throw new ProviderError(code, 400);
  return value;
}

function bothOrders(first, second, gap = 48) {
  return new RegExp(`(?:${first})[\\s\\S]{0,${gap}}(?:${second})|(?:${second})[\\s\\S]{0,${gap}}(?:${first})`);
}

// The trigger table is ordered: the first match wins, so a message that names
// both a missing reward and a generic app complaint is reported as the more
// specific, more actionable escalation. Every entry stays inside the bounded
// `MESSAGE_ASSIST_ESCALATION_FACTS` vocabulary.
const ESCALATION_TRIGGERS = Object.freeze([
  {
    reasonCode: "ESCALATE_MISSING_REWARDS",
    facts: ["license_id", "account_email", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"],
    pattern: bothOrders(MISSING_REWARDS_CUE, REWARD_NOUN),
  },
  {
    reasonCode: "ESCALATE_INCORRECT_REWARDS",
    facts: ["license_id", "account_email", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"],
    pattern: bothOrders(INCORRECT_REWARDS_CUE, REWARD_NOUN),
  },
  {
    reasonCode: "ESCALATE_FAILED_WITHDRAWAL",
    facts: ["license_id", "account_email", "device_or_app_version", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"],
    pattern: bothOrders(WITHDRAWAL_NOUN, WITHDRAWAL_ISSUE, 40),
  },
  {
    reasonCode: "ESCALATE_ATTESTATION_BINDING",
    facts: ["license_id", "account_email", "device_or_app_version", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"],
    pattern: bothOrders(ATTESTATION_NOUN, ATTESTATION_ISSUE, 44),
  },
  {
    reasonCode: "ESCALATE_LOGIN_ACCESS",
    facts: ["license_id", "account_email", "device_or_app_version", "country_or_carrier", "issue_start", "steps_attempted"],
    pattern: new RegExp(`${bothOrders(LOGIN_ISSUE, LOGIN_ACTION, 44).source}|\\blocked out\\b`),
  },
  {
    reasonCode: "ESCALATE_UNEXPECTED_LICENSE_BEHAVIOR",
    facts: ["license_id", "account_email", "device_or_app_version", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"],
    pattern: bothOrders(LICENSE_NOUN, UNEXPECTED_LICENSE_CUE, 40),
  },
  {
    reasonCode: "ESCALATE_APP_BUG",
    facts: ["license_id", "device_or_app_version", "country_or_carrier", "issue_start", "steps_attempted", "screenshot_or_transaction_reference"],
    pattern: new RegExp(`(?:${BUG_CUE})[\\s\\S]{0,60}(?:${REPRODUCIBLE_CUE})|(?:${REPRODUCIBLE_CUE})[\\s\\S]{0,60}(?:${BUG_CUE})|reproducible (?:app )?bug`),
  },
]);

function escalationTrigger(lower) {
  return ESCALATION_TRIGGERS.find((trigger) => trigger.pattern.test(lower)) ?? null;
}

function orderedEscalationFacts(facts) {
  const requested = new Set(Array.isArray(facts) ? facts : []);
  return MESSAGE_ASSIST_ESCALATION_FACTS.filter((key) => requested.has(key));
}

export function parseMessageAssistBatchQuery(params = new URLSearchParams()) {
  if (!(params instanceof URLSearchParams)) throw new ProviderError("MESSAGE_ASSIST_QUERY_INVALID", 400);
  for (const key of params.keys()) {
    if (!["page", "limit"].includes(key) || params.getAll(key).length !== 1) throw new ProviderError("MESSAGE_ASSIST_QUERY_INVALID", 400);
  }
  if (params.get("page") === null) throw new ProviderError("MESSAGE_ASSIST_QUERY_INVALID", 400);
  const page = parsePage(Number(params.get("page")), "MESSAGE_ASSIST_QUERY_INVALID");
  const rawLimit = params.get("limit");
  const limit = rawLimit === null || rawLimit === "" ? MAX_BATCH_ITEMS : parsePage(Number(rawLimit), "MESSAGE_ASSIST_QUERY_INVALID");
  if (limit > MAX_BATCH_ITEMS) throw new ProviderError("MESSAGE_ASSIST_LIMIT_INVALID", 400);
  return Object.freeze({ page, limit });
}

export function classifyUloMessage(body) {
  const text = typeof body === "string" ? body.trim() : "";
  // Consecutive unanswered messages form one request. Whitespace must not
  // interrupt a safety rule when an action and its object arrive separately.
  const lower = text.toLocaleLowerCase().replace(/\s+/g, " ");
  if (!text) return { intent: "general", risk: "review", confidence: "none", reasonCode: "EMPTY_MESSAGE" };

  // Credential, payment, and account-control requests never get an automatic
  // response. They require a human to inspect the full conversation and the
  // provider account before anyone decides what to do.
  if (/\b(seed phrase|secret phrase|private key|password|passcode|one[- ]time password|\botp\b|2fa|verification code|api key|access token|login code)\b/i.test(lower)) {
    return { intent: "sensitive_request", risk: "review", confidence: "none", reasonCode: "SENSITIVE_CREDENTIAL_REQUEST" };
  }

  // Official-support triggers are recognized before the generic payment and
  // platform branches so an account-specific problem is escalated rather than
  // answered as if CCV could resolve it. Escalation is still a review state:
  // no automatic reply is produced for it.
  const escalation = escalationTrigger(lower);
  if (escalation) {
    return { intent: "escalation", risk: "review", confidence: "none", reasonCode: escalation.reasonCode, facts: escalation.facts };
  }

  if (/\b(withdraw(?:al)?|payout|payment|bank|refund|send funds|transfer funds|wallet address|change wallet|compensation)\b/i.test(lower)) {
    return { intent: "sensitive_request", risk: "review", confidence: "none", reasonCode: "ACCOUNT_OR_PAYMENT_REQUEST" };
  }
  if (/\b(?:approve|accept|change|extend|renew|terminate|cancel|transfer|reassign|bind|unbind)\b.{0,36}\b(?:lease|license|wallet|account|terms?)\b/i.test(lower)) {
    return { intent: "sensitive_request", risk: "review", confidence: "none", reasonCode: "ACCOUNT_CHANGE_REQUEST" };
  }
  // Separate a planned interruption from an observed problem. A restart is
  // evidence of an attempted step, not evidence of a maintenance schedule.
  const planned = /\b(?:planned|scheduled|planning|will|tomorrow|next week|service window|maintenance window)\b/.test(lower)
    && /\b(?:maintenance|downtime|offline|reboot|restart|repair|service window)\b/.test(lower);
  const troubleshooting = /\b(?:offline|outage|disconnected|not connecting|connection (?:lost|problem)|stopped reporting)\b/.test(lower)
    && (!planned || /\b(?:after|still|unexpected|went offline|cannot|can't|problem)\b/.test(lower));
  const deviceSetup = /\b(?:second|another|two|2|additional)\b[\s\S]{0,60}\b(?:licen[cs]e|device|phone)\b|\b(?:install|run|setup|set up|activate)\b[\s\S]{0,60}\b(?:licen[cs]e|app)\b/.test(lower);
  const intents = [];
  if (troubleshooting) intents.push("troubleshooting");
  if (deviceSetup) intents.push("device_setup");
  if (planned && !troubleshooting) intents.push("maintenance");
  // A token symbol needs denomination or financial context. Ordinary "set
  // up"/"app is up" stays ordinary even when the whole message is uppercase.
  const tokenContext = lower.replace(/\b(?:set|setting|sets|start|starting|boot|booting|wake|waking|sign|signing|turn|turning|back|(?:app|node) (?:is|was))\s+up\b/g, " ");
  const tokenQuestion = bothOrders("\\bup\\b", "\\b(?:balance|tokens?|worth|price)\\b", 40).test(tokenContext)
    || /\b(?:amount (?:of )?up|up amount)\b/.test(tokenContext)
    || /\b\d+(?:\.\d+)?\s+up\b/.test(lower)
    || /\b(?:what is|explain|meaning of)\s+(?:the\s+)?up\s*[?!.]?$/.test(lower);
  if (/\b(reward|rewards|earning|earnings|allocation|allocations|incentive|incentives)\b/i.test(lower) || tokenQuestion) {
    intents.push("rewards");
  }
  if (/\b(lease|leased|leasing|license term|lease end|lease period)\b/i.test(lower)) {
    intents.push("lease");
  }
  if (!troubleshooting && /\b(uptime|online|status|check[- ]?in|reporting|node health|node state)\b/i.test(lower)) {
    intents.push("uptime_status");
  }
  if (intents.length) return { intent: intents[0], intents, risk: "assist", confidence: "high" };
  return { intent: "general", risk: "assist", confidence: "medium" };
}

function normalizedConversation(input, { licenseId, leaseId, subjectId }) {
  if (!input) return null;
  if (input.conversation && Array.isArray(input.messages)) {
    try {
      return normalizeMessagingConversation(input, { licenseId, leaseId, subjectId });
    } catch (error) {
      throw new ProviderError(safeCode(error, "MESSAGING_CONVERSATION_INVALID"), 502);
    }
  }
  if (!Array.isArray(input.messages)) return null;
  const messages = input.messages.slice(-100).filter((message) => {
    return message && typeof message === "object"
      && typeof message.body === "string"
      && message.body.trim().length > 0
      && message.body.length <= 5000
      && !CONTROL_CHARACTERS.test(message.body)
      && typeof message.sentAt === "string"
      && Number.isFinite(Date.parse(message.sentAt));
  }).map((message, index) => ({
    id: typeof message.id === "string" ? message.id : `message-${index}`,
    body: message.body,
    sentAt: message.sentAt,
    readAt: message.readAt ?? null,
    isMine: message.isMine === true,
    readState: message.readState === "read" || message.readState === "unread" || message.readState === "unknown" ? message.readState : "unknown",
  }));
  return {
    createdAt: input.createdAt ?? null,
    updatedAt: input.updatedAt ?? null,
    isArchived: input.isArchived ?? null,
    myOptIn: input.myOptIn ?? null,
    theirOptIn: input.theirOptIn ?? null,
    hasMore: input.hasMore ?? null,
    unreadCount: input.unreadCount ?? null,
    messages,
  };
}

function activeLeaseEvidence(target) {
  const endAt = displayDate(target.leaseEndAt);
  return endAt ? `Active lease reported through ${endAt} UTC.` : "Active lease reported; end date was not returned.";
}

function statusEvidence(target) {
  const status = target.status ?? {};
  const online = status.isOnline === true ? "Online" : status.isOnline === false ? "Offline" : "Online state not reported";
  const uptime = displayPercent(status.uptime);
  return uptime ? `${online}; reported uptime ${uptime}.` : `${online}; per-license uptime not returned.`;
}

function conversationEvidence(latest) {
  if (!latest) return "No inbound ULO message returned.";
  const date = displayDate(latest.sentAt);
  const dateLabel = date ? `${date} UTC` : "date unavailable";
  return latest.isMine ? `Latest message from you: ${dateLabel}.` : `Latest inbound ULO message: ${dateLabel}.`;
}

function evidenceFor(target, eligibility, latest, contextCount) {
  const evidence = [
    { label: "Conversation", value: conversationEvidence(latest), source: "messaging conversation" },
    { label: "Lease", value: activeLeaseEvidence(target), source: "active lease read" },
    { label: "Eligibility", value: eligibility?.isEligible === true ? "Messaging eligibility is currently positive." : `Messaging is not eligible: ${safeText(eligibility?.reason, "provider reason unavailable", 80)}.`, source: "messaging eligibility" },
    { label: "Context window", value: `${contextCount.toLocaleString()} recent message${contextCount === 1 ? "" : "s"} considered.`, source: "NodeHub bounded context" },
  ];
  if (target.status?.isOnline !== undefined || target.status?.uptime !== undefined) {
    evidence.push({ label: "Node status", value: statusEvidence(target), source: "license inventory" });
  }
  return evidence.slice(0, 5);
}

function commonLimitations(contextCount, { hasDraft = true } = {}) {
  return [
    "Generated by NodeHub's deterministic policy engine; no external model was used.",
    `Up to ${MAX_CONTEXT_MESSAGES} recent messages and the latest unanswered ULO messages were considered (${contextCount.toLocaleString()} included).`,
    "Reward amounts, provider timelines, and account changes are never inferred from a message.",
    hasDraft
      ? "Edit the draft and complete the exact review step before any send attempt."
      : "Compose and send any escalation yourself; NodeHub does not send it.",
  ];
}

function noAction({ target, source, reasonCode, summary, conversation, latest, now, contextCount }) {
  return {
    source,
    engine: MESSAGE_ASSIST_CONTRACT.engine,
    state: "no_action",
    licenseId: safeLicenseId(target.licenseId),
    alias: displayAlias(target.alias),
    intent: "general",
    risk: "assist",
    confidence: "none",
    summary,
    draft: null,
    reasonCode,
    evidence: evidenceFor(target, target.eligibility, latest, contextCount),
    limitations: commonLimitations(contextCount),
    latestMessageAt: latest?.sentAt ?? conversation?.updatedAt ?? null,
    context: { returnedMessageCount: conversation?.messages?.length ?? 0, consideredMessageCount: contextCount, latestFrom: latest ? (latest.isMine ? "you" : "ulo") : "none" },
    fetchedAt: new Date(currentTime(now)).toISOString(),
  };
}

function holdResult({ target, source, classification, summary, conversation, latest, now, contextCount }) {
  return {
    source,
    engine: MESSAGE_ASSIST_CONTRACT.engine,
    state: "hold",
    licenseId: safeLicenseId(target.licenseId),
    alias: displayAlias(target.alias),
    intent: classification.intent,
    risk: "review",
    confidence: "none",
    summary,
    draft: null,
    reasonCode: classification.reasonCode ?? "MANUAL_REVIEW_REQUIRED",
    evidence: evidenceFor(target, target.eligibility, latest, contextCount),
    limitations: ["No draft was generated because this request needs human review.", ...commonLimitations(contextCount)],
    latestMessageAt: latest?.sentAt ?? conversation?.updatedAt ?? null,
    context: { returnedMessageCount: conversation?.messages?.length ?? 0, consideredMessageCount: contextCount, latestFrom: latest ? (latest.isMine ? "you" : "ulo") : "none" },
    fetchedAt: new Date(currentTime(now)).toISOString(),
  };
}

function unavailableResult({ target, source, reasonCode, summary, conversation, latest, now, contextCount }) {
  return {
    source,
    engine: MESSAGE_ASSIST_CONTRACT.engine,
    state: "unavailable",
    licenseId: safeLicenseId(target.licenseId),
    alias: displayAlias(target.alias),
    intent: "general",
    risk: "review",
    confidence: "none",
    summary,
    draft: null,
    reasonCode,
    evidence: evidenceFor(target, target.eligibility, latest, contextCount),
    limitations: ["No draft was generated because the required verified context is unavailable.", ...commonLimitations(contextCount)],
    latestMessageAt: latest?.sentAt ?? conversation?.updatedAt ?? null,
    context: { returnedMessageCount: conversation?.messages?.length ?? 0, consideredMessageCount: contextCount, latestFrom: latest ? (latest.isMine ? "you" : "ulo") : "none" },
    fetchedAt: new Date(currentTime(now)).toISOString(),
  };
}

// Escalation is deliberately not a draft. NodeHub states only what it has
// actually verified from provider reads, lists the facts the operator still
// needs from the ULO, and points at the official destination. The operator
// composes and sends anything from there; no escalation is sent here.
function escalationResult({ target, source, classification, conversation, latest, now, contextCount }) {
  const evidence = evidenceFor(target, target.eligibility, latest, contextCount);
  const verifiedFacts = evidence.map((entry) => ({ label: entry.label, value: entry.value }));
  return {
    source,
    engine: MESSAGE_ASSIST_CONTRACT.engine,
    state: "escalation",
    licenseId: safeLicenseId(target.licenseId),
    alias: displayAlias(target.alias),
    intent: "escalation",
    risk: "review",
    confidence: "none",
    summary: `Escalation to official Unetwork support (${MESSAGE_ASSIST_ESCALATION_DESTINATION}) is recommended for this account-specific issue. NodeHub did not prepare an automatic reply.`,
    draft: null,
    reasonCode: classification.reasonCode,
    escalation: {
      recommended: true,
      destination: MESSAGE_ASSIST_ESCALATION_DESTINATION,
      reasonCode: classification.reasonCode,
      verifiedFacts,
      requestedFacts: orderedEscalationFacts(classification.facts),
    },
    evidence,
    limitations: [
      "No automatic reply was generated. Escalation is a human decision: review the conversation and the verified facts before contacting official Unetwork support.",
      "NodeHub has not contacted Unetwork support and no escalation has been sent on your behalf.",
      ...commonLimitations(contextCount, { hasDraft: false }),
    ],
    latestMessageAt: latest?.sentAt ?? conversation?.updatedAt ?? null,
    context: { returnedMessageCount: conversation?.messages?.length ?? 0, consideredMessageCount: contextCount, latestFrom: latest ? (latest.isMine ? "you" : "ulo") : "none" },
    fetchedAt: new Date(currentTime(now)).toISOString(),
  };
}

function deviceFollowupContext(ordered, unanswered, hasMore) {
  const ownerIndex = ordered.findLastIndex(message => message.isMine);
  const prompt = ordered[ownerIndex]?.body ?? "";
  const answer = unanswered.map(message => message.body).join("\n");
  // Carry an issue across an owner reply only when that reply actually asks
  // for device details and the new message supplies them. A resolved issue or
  // a newly mentioned phone starts a fresh fact scope.
  if (!/\b(?:which|what|please|share|provide|tell|confirm)\b/i.test(prompt)
    || !/\b(?:model|android|device|phone)\b/i.test(prompt)
    || /\b(?:resolved|closed|fixed|new issue)\b/i.test(prompt)
    || !/\bandroid\s*\d+\b|\b(?:model|device)\s*(?:is|:)/i.test(answer)
    || /\b(?:another|different|new|second)\s+(?:device|phone)\b/i.test(answer)) return { messages: [], truncated: false };
  const prior = ordered.slice(0, ownerIndex);
  const previousOwner = prior.findLastIndex(message => message.isMine);
  const messages = prior.slice(previousOwner + 1);
  return { messages, truncated: messages.length + unanswered.length + 1 > MAX_CONTEXT_MESSAGES || (hasMore === true && previousOwner < 0) };
}

function resolvedWeekUptimeFraction(target) {
  if (typeof target?.uptime7d === "number" && Number.isFinite(target.uptime7d)) return target.uptime7d;
  if (typeof target?.status?.uptime7d === "number" && Number.isFinite(target.status.uptime7d)) return target.status.uptime7d;
  if (target?.uptimeWindow === "7d" && typeof target?.status?.uptime === "number" && Number.isFinite(target.status.uptime)) {
    return target.status.uptime;
  }
  if (typeof target?.status?.uptime === "number" && Number.isFinite(target.status.uptime) && target?.uptimeWindow !== "30d") {
    return target.status.uptime;
  }
  return null;
}

function weekUptimeSentence(target) {
  const fraction = resolvedWeekUptimeFraction(target);
  if (fraction === null) return "";
  const pct = formatUptimePercent(fraction);
  const base = `Looks like you're at about ${pct} uptime this past week.`;
  const nudge = uloReplyUptimeNudge(fraction);
  if (!nudge) return base;
  if (fraction < 0.2) {
    return `${base} Try keeping the app open in the background and turning off battery optimization when you can.`;
  }
  if (fraction < 0.5) {
    return `${base} Leaving the app running in the background and checking battery saver settings can help uptime climb.`;
  }
  return base;
}

function providerNodeStatusPhrase(target) {
  const status = target.status ?? {};
  const online = status.isOnline === true ? "online" : status.isOnline === false ? "offline" : "in an unknown online state";
  const uptimeSentence = weekUptimeSentence(target);
  return uptimeSentence
    ? `NodeHub shows the node ${online} right now. ${uptimeSentence}`
    : `NodeHub shows the node ${online} right now.`;
}

function leaseWindowSentence(target) {
  const leaseEnd = displayDate(target.leaseEndAt);
  return leaseEnd
    ? `The active lease is reported through ${leaseEnd} UTC.`
    : "The active lease is present, but its end date was not returned.";
}

function draftOpener({ isFirstReply, inboundLightweight, sympathy = "I know this kind of issue can be frustrating." }) {
  if (!isFirstReply) return "Hey!";
  if (inboundLightweight) return "Thanks for reaching out!";
  return `Thanks for reaching out! ${sympathy}`;
}

function draftCloser() {
  return "Happy to keep helping you work through this.";
}

function assembleDraft(parts) {
  return polishSupportReplyTypographyOnly(parts.filter(Boolean).join(" ").replace(/\s+/g, " ").trim());
}

function draftBody(target, classification, currentMessages = [], { isFirstReply = true } = {}) {
  const alias = displayAlias(target.alias);
  const leaseWindow = leaseWindowSentence(target);
  const nodeStatus = providerNodeStatusPhrase(target);
  const supplied = currentMessages.map(message => message.body.toLowerCase()).join("\n");
  const inboundLightweight = isLightweightInboundIssue(currentMessages.at(-1)?.body ?? "");
  const opener = draftOpener({ isFirstReply, inboundLightweight });
  const closer = draftCloser();
  switch (classification.intent) {
    case "troubleshooting":
      // Free-form message wording does not prove current app/network status.
      return assembleDraft([
        opener,
        `For the offline report on ${alias}, please compare what you see in the app with NodeHub's provider read: ${nodeStatus} The cause isn't verified from these records yet.`,
        "Please check whether the Unetwork app is open now. Please check whether the device is connected to the network now.",
        `If the app and provider still disagree, share the current status or error and when it last reported online. Unetwork support (${MESSAGE_ASSIST_ESCALATION_DESTINATION}) can investigate persistent app or reporting issues.`,
        closer,
      ]);
    case "device_setup": {
      const secondLicense = /\b(?:second|another|two|2nd|additional|extra)\b[\s\S]{0,60}\blicen[cs]e\b/.test(supplied);
      const android = /\bandroid\s*\d+\b/.test(supplied);
      const model = /\b(?:tecno|samsung|pixel|redmi|xiaomi|motorola|nokia|oneplus|oppo|vivo|iphone)\b/.test(supplied)
        || /\b(?:model|device|phone)\s*(?:is|:|=)\s*(?!on\b|running\b|android\b)[a-z][a-z0-9 -]*\d[a-z0-9 -]*(?:[,;\n]|$)/.test(supplied)
        || /(?:^|\n)\s*[a-z][a-z0-9 -]{1,60}\d[a-z0-9 -]*[,;]\s*android\s*\d+/.test(supplied);
      const detail = android && model ? "Thanks for sharing the device model and Android version." : "";
      const missing = !model && !android ? "Please share the device model and Android version." : !model ? "Please share the device model." : !android ? "Please share the Android version." : "";
      const question = secondLicense
        ? /\b(?:second|another|different)\s+(?:device|phone)\b/.test(supplied)
          ? "You mentioned a separate device for the second-license question."
          : "For the second-license question, is it intended for this device or a separate device?"
        : "For the app setup question, please share the current setup step or error.";
      return assembleDraft([
        opener,
        detail,
        question,
        missing,
        `I can't verify device compatibility${secondLicense ? " or second-license eligibility" : ""} from this conversation.`,
        `Please confirm the current requirements with Unetwork support (${MESSAGE_ASSIST_ESCALATION_DESTINATION}) before changing any binding or activation. No license or account change has been made.`,
        closer,
      ]);
    }
    case "uptime_status":
      return assembleDraft([
        opener,
        `Thanks for the update on ${alias}. ${nodeStatus} ${leaseWindow}`,
        "Please share any expected reporting or maintenance impact, and I'll compare it with the next provider update.",
        closer,
      ]);
    case "maintenance":
      return assembleDraft([
        opener,
        `Thanks for the maintenance update for ${alias}. Please confirm the expected start and end times and whether reporting should be interrupted.`,
        leaseWindow,
        "I'll keep the lease record unchanged while I review the provider status.",
        closer,
      ]);
    case "rewards": {
      const uptimeNote = weekUptimeSentence(target);
      return assembleDraft([
        opener,
        `Thanks for the rewards question about ${alias}. NodeHub can confirm the active lease.`,
        leaseWindow,
        "This message context doesn't include a verified per-license reward amount, so I won't guess.",
        uptimeNote,
        "Please share the reward period or exact record you're referring to and I'll reconcile it against the provider data.",
        "Reward amounts can vary based on uptime, task availability, location, carrier, device eligibility, successful completion, client demand, review, and network adjustments, and a specific amount cannot be guaranteed.",
        closer,
      ]);
    }
    case "lease":
      return assembleDraft([
        opener,
        `Thanks for the lease update for ${alias}. NodeHub currently reports the active lease.`,
        leaseEndPhrase(target),
        "Please confirm the exact proposed dates and terms. I'll review any change in NodeHub rather than treating this message as authorization.",
        closer,
      ]);
    default:
      return assembleDraft([
        opener,
        `Thanks for the note about ${alias}. I'm reviewing the provider-reported lease and conversation context.`,
        leaseWindow,
        "Please share the specific status, reward period, or maintenance detail you want me to check. I won't change account or lease settings from a message alone.",
        closer,
      ]);
  }
}

function leaseEndPhrase(target) {
  const leaseEnd = displayDate(target.leaseEndAt);
  return leaseEnd ? `The current lease window is reported through ${leaseEnd} UTC.` : "The lease end date was not returned.";
}

export function buildMessageAssist({ target, conversation = null, source = "upstream", subjectId, now = Date.now }) {
  if (!target || typeof target !== "object" || typeof target.licenseId !== "string") throw new ProviderError("MESSAGE_ASSIST_TARGET_INVALID", 502);
  if (conversation?.conversation && conversation.conversation.id !== target.conversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
  const normalized = normalizedConversation(conversation, {
    licenseId: target?.licenseId,
    leaseId: target?.leaseId,
    subjectId,
  });
  const messages = normalized?.messages ?? [];
  const { ordered, latest, recent, unanswered, ambiguous, truncated } = replyContext(messages, MAX_CONTEXT_MESSAGES);
  const contextCount = recent.length;
  const isFirstReply = isFirstUloOperatorReply(ordered, subjectId);

  if (!target.eligibility || typeof target.eligibility !== "object") {
    return unavailableResult({ target, source, reasonCode: "MESSAGING_ELIGIBILITY_UNAVAILABLE", summary: "Messaging eligibility was not returned, so NodeHub cannot prepare a safe draft.", conversation: normalized, latest, now, contextCount });
  }
  const restriction = target.conversation?.unoBlockedAt || conversation?.conversation?.unoBlockedAt ? "BLOCKED_BY_ME"
    : target.conversation?.uloBlockedAt || conversation?.conversation?.uloBlockedAt ? "BLOCKED_BY_THEM"
      : target.eligibility.unoOptedIn === false || normalized?.myOptIn === false ? "MY_OPT_IN_REQUIRED"
        : target.eligibility.uloOptedIn === false || normalized?.theirOptIn === false ? "THEIR_OPT_IN_REQUIRED"
          : normalized?.isArchived === true ? "CONVERSATION_ARCHIVED" : null;
  if (target.eligibility.isEligible !== true || restriction) {
    const reasonCode = restriction ?? safeCode({ code: target.eligibility.reason }, "MESSAGING_NOT_ELIGIBLE");
    return unavailableResult({ target, source, reasonCode, summary: `Reply assistance is unavailable: ${reasonCode.replaceAll("_", " ").toLowerCase()}. Read the history and verify the conversation and messaging permissions in Unetwork before retrying. No permission or account setting was changed.`, conversation: normalized, latest, now, contextCount });
  }
  if (ambiguous) return holdResult({ target, source, classification: { intent: "general", reasonCode: "MESSAGE_ORDER_AMBIGUOUS" }, summary: "Messages from both participants have the same timestamp, so the latest unanswered message cannot be verified. Review the history in Unetwork before composing a reply.", conversation: normalized, latest, now, contextCount });
  if (!latest) {
    return noAction({ target, source, reasonCode: "NO_INBOUND_MESSAGE", summary: "No inbound ULO message was returned. There is no reply to prepare yet.", conversation: normalized, latest, now, contextCount });
  }
  if (latest.isMine) {
    return noAction({ target, source, reasonCode: "WAITING_FOR_ULO", summary: "The latest returned message is from you. NodeHub did not prepare another reply.", conversation: normalized, latest, now, contextCount });
  }

  let classification = classifyUloMessage(unanswered.map(message => message.body).join("\n"));
  let currentMessages = unanswered;
  let followupTruncated = false;
  // A short answer to the owner's question keeps the preceding issue in
  // context, but an unrelated new question never inherits an old restriction.
  if (classification.intent === "general" && /\bandroid\s*\d+\b|\b(?:model|device)\s*(?:is|:)/i.test(latest.body)) {
    const followup = deviceFollowupContext(ordered, unanswered, normalized?.hasMore);
    followupTruncated = followup.truncated;
    if (!followupTruncated && followup.messages.length) {
      currentMessages = [...followup.messages, ...unanswered];
      classification = classifyUloMessage(currentMessages.map(message => message.body).join("\n"));
    }
  }
  if (truncated || followupTruncated || (normalized?.hasMore === true && !messages.some(message => message.isMine))) return holdResult({ target, source, classification: { intent: "general", reasonCode: "UNANSWERED_CONTEXT_TRUNCATED" }, summary: "The full unanswered history is not available within the bounded draft context. Review the conversation in Unetwork before composing a reply so earlier requests are not missed.", conversation: normalized, latest, now, contextCount });
  if (classification.intent === "escalation") {
    return escalationResult({ target, source, classification, conversation: normalized, latest, now, contextCount });
  }
  if (classification.risk === "review") {
    return holdResult({ target, source, classification, summary: "The unanswered ULO messages involve an account, payment, credential, or lease-change decision. Review the history and verified provider state manually; use official Unetwork support for account issues. Do not include credentials in a reply.", conversation: normalized, latest, now, contextCount });
  }
  return {
    source,
    engine: MESSAGE_ASSIST_CONTRACT.engine,
    state: target.status?.flagged === true ? "hold" : "ready",
    licenseId: safeLicenseId(target.licenseId),
    alias: displayAlias(target.alias),
    intent: classification.intent,
    risk: target.status?.flagged === true ? "review" : "assist",
    confidence: classification.confidence,
    summary: `Prepared an editable ${classification.intent.replaceAll("_", " ")} reply from the unanswered ULO messages and verified context.${target.status?.flagged === true ? " The provider record marks this license flagged; inspect its record before reviewing any reply." : ""}`,
    draft: polishSupportReplyTypographyOnly(
      (classification.intents ?? [classification.intent])
        .map(intent => draftBody(target, { ...classification, intent }, currentMessages, { isFirstReply }))
        .join("\n\n"),
    ),
    ...(target.status?.flagged === true ? { reasonCode: "LICENSE_FLAGGED" } : {}),
    evidence: evidenceFor(target, target.eligibility, latest, contextCount),
    limitations: [...commonLimitations(contextCount), ...(target.status?.flagged === true ? ["The provider flag's cause is not verified. This draft does not approve a license, claim, binding, eligibility, or delivery."] : [])],
    latestMessageAt: latest.sentAt,
    context: { returnedMessageCount: messages.length, consideredMessageCount: contextCount, latestFrom: "ulo" },
    fetchedAt: new Date(currentTime(now)).toISOString(),
  };
}

function assistEnvelope(route, data, sources, now, state = "ok", reason) {
  return {
    version: 1,
    route,
    state,
    ...(reason ? { reason } : {}),
    data: { ...data, fetchedAt: new Date(currentTime(now)).toISOString() },
    sources,
  };
}

function genericUnavailableItem(item, error, source, now) {
  return {
    source,
    engine: MESSAGE_ASSIST_CONTRACT.engine,
    state: "unavailable",
    licenseId: safeLicenseId(item?.id),
    alias: displayAlias(item?.alias),
    intent: "general",
    risk: "review",
    confidence: "none",
    summary: "Verified context was unavailable for this license, so NodeHub did not prepare a draft.",
    draft: null,
    reasonCode: safeCode(error),
    evidence: [],
    limitations: ["No draft was generated because this license could not be revalidated.", "Refresh the current provider page before trying again."],
    latestMessageAt: null,
    context: { returnedMessageCount: 0, consideredMessageCount: 0, latestFrom: "none" },
    fetchedAt: new Date(currentTime(now)).toISOString(),
  };
}

function shouldAbortBatch(error) {
  return error instanceof ProviderError && (error.status === 401 || error.status === 403);
}

// Dedupe and bound work before starting any provider reads. The worker pool is
// intentionally small so a page of 12 targets cannot create a request storm.
export async function runAssistBatch(items, worker, { maxItems = MAX_BATCH_ITEMS, concurrency = MESSAGE_ASSIST_CONTRACT.maxConcurrency, keyOf = (item) => item?.id, onError = genericUnavailableItem, source = "upstream", now = Date.now } = {}) {
  if (!Array.isArray(items) || typeof worker !== "function") throw new ProviderError("MESSAGE_ASSIST_BATCH_INVALID", 400);
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > MAX_BATCH_ITEMS || !Number.isInteger(concurrency) || concurrency < 1 || concurrency > MESSAGE_ASSIST_CONTRACT.maxConcurrency) throw new ProviderError("MESSAGE_ASSIST_BATCH_LIMIT_INVALID", 400);
  const unique = [];
  const seen = new Set();
  for (const item of items) {
    const key = keyOf(item);
    if (typeof key !== "string" || seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
    if (unique.length >= maxItems) break;
  }
  const result = new Array(unique.length);
  let next = 0;
  async function consume() {
    while (true) {
      const index = next++;
      if (index >= unique.length) return;
      try {
        result[index] = await worker(unique[index], index);
      } catch (error) {
        if (shouldAbortBatch(error)) throw error;
        result[index] = onError(unique[index], error, source, now);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, unique.length) }, () => consume()));
  return { items: result, returnedCount: result.length };
}

export function createMessageAssist({ sessions, readOwnedMessagingTarget, readOwnedMessagingPage, readMessagingConversation, source = "upstream", now = Date.now }) {
  if (!sessions || typeof sessions.requireSession !== "function" || typeof readOwnedMessagingTarget !== "function" || typeof readMessagingConversation !== "function" || typeof readOwnedMessagingPage !== "function") throw new Error("MESSAGE_ASSIST_DEPENDENCY_INVALID");

  async function owned(context, selection) {
    const session = await sessions.requireSession(context);
    const target = await readOwnedMessagingTarget(session, selection);
    if (!target || target.licenseId !== selection.licenseId || typeof target.leaseId !== "string" || !target.leaseId) throw new ProviderError("MESSAGE_ASSIST_TARGET_INVALID", 502);
    if (selection.conversationId && target.conversationId !== selection.conversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    return { session, target };
  }

  async function one(context, query) {
    const selection = parseMessagingQuery(query);
    const { session, target } = await owned(context, selection);
    const conversation = target.conversationId ? await readMessagingConversation(session, { ...target, subjectId: session.subjectId }) : null;
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    const item = buildMessageAssist({ target, conversation, source, subjectId: session.subjectId, now });
    const sources = [
      { id: "licenses.ids", state: "ok" },
      { id: "licenses.list", state: "ok" },
      { id: "lease.id-by-license", state: "ok" },
      { id: "messaging.conversation-for-lease", state: "ok" },
      { id: "messaging.eligibility", state: "ok" },
      { id: "messaging.conversation", state: conversation ? "ok" : "unavailable" },
    ];
    return assistEnvelope(MESSAGE_ASSIST_DRAFT_ROUTE, item, sources, now, sources.every((entry) => entry.state === "ok") ? "ok" : "partial", conversation ? undefined : "conversation_not_returned");
  }

  async function batch(context, query) {
    const selection = parseMessageAssistBatchQuery(query);
    const session = await sessions.requireSession(context);
    const page = await readOwnedMessagingPage(session, selection.page);
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    if (!page || !Array.isArray(page.licenses)) throw new ProviderError("MESSAGING_PAGE_UNAVAILABLE", 502);
    const candidates = page.licenses.filter((item) => item && typeof item.id === "string" && item.isLeased === true).slice(0, selection.limit);
    const result = await runAssistBatch(candidates, async (candidate) => {
      const current = await owned(context, { licenseId: candidate.id, page: selection.page });
      const conversation = current.target.conversationId ? await readMessagingConversation(current.session, { ...current.target, subjectId: current.session.subjectId }) : null;
      if (await sessions.requireSession(context) !== current.session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
      return buildMessageAssist({ target: current.target, conversation, source, subjectId: current.session.subjectId, now });
    }, { maxItems: selection.limit, concurrency: MESSAGE_ASSIST_CONTRACT.maxConcurrency, source, now });
    if (await sessions.requireSession(context) !== session) throw new ProviderError("SIGN_IN_REQUIRED", 401);
    const hasUnavailable = result.items.some((item) => item.state === "unavailable");
    return assistEnvelope(MESSAGE_ASSIST_BATCH_ROUTE, {
      source,
      scope: "current-page",
      page: selection.page,
      limit: selection.limit,
      returnedCount: result.returnedCount,
      items: result.items,
    }, [
      { id: "licenses.list", state: "ok" },
      { id: "messaging.conversation", state: hasUnavailable ? "error" : "ok" },
    ], now, hasUnavailable ? "partial" : "ok", hasUnavailable ? "some_targets_unavailable" : undefined);
  }

  return Object.freeze({ one, batch });
}
