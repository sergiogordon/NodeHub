import { generateText, Output } from "ai";
import { z } from "zod";

/**
 * Live Vercel AI Gateway model defaults verified against
 * https://ai-gateway.vercel.sh/v1/models on 2026-11-26.
 *
 * Override via environment variables:
 *   NODEHUB_CM_MODEL_DRAFT  (e.g. Virtual Model "vmc/cm-draft")
 *   NODEHUB_CM_MODEL_VISION (e.g. Virtual Model "vmc/cm-vision")
 *   NODEHUB_CM_MODEL_TRIAGE (e.g. Virtual Model "vmc/cm-triage")
 */
export const DEFAULT_COMMUNITY_MODELS = Object.freeze({
  draft: "openai/gpt-6.1-terra",
  vision: "google/gemini-2.5-flash-lite",
  triage: "openai/gpt-6-luna",
});

export const BRIEF_STALE_MS = 3 * 24 * 60 * 60 * 1000;

export const OFFICIAL_COMMUNITY_URLS = Object.freeze({
  withdrawalGuide: "https://unetwork.crowncapitalventures.us/guide/withdrawal-unetwork-rewards",
  manage: "https://manage.unetwork.io",
  claim: "https://unetwork.crowncapitalventures.us/claim",
  androidReleases: "https://releases.unetwork.io/android/",
  growthHub: "https://uno-growth-hub.unetwork.io/",
});

export function resolveCommunityModel(tier, env = process.env) {
  if (tier === "draft") return env?.NODEHUB_CM_MODEL_DRAFT?.trim() || DEFAULT_COMMUNITY_MODELS.draft;
  if (tier === "vision") return env?.NODEHUB_CM_MODEL_VISION?.trim() || DEFAULT_COMMUNITY_MODELS.vision;
  if (tier === "triage") return env?.NODEHUB_CM_MODEL_TRIAGE?.trim() || DEFAULT_COMMUNITY_MODELS.triage;
  throw new Error(`UNKNOWN_COMMUNITY_MODEL_TIER:${String(tier)}`);
}

export function buildGatewayOptions({ flow = "general", tenantId = "", user = null, safetyIdentifier = null } = {}) {
  const gateway = {
    zeroDataRetention: true,
    disallowPromptTraining: true,
    tags: ["cm", `cm:${String(flow || "general")}`],
  };
  const resolvedUser = user || tenantId;
  if (resolvedUser) gateway.user = String(resolvedUser);
  const resolvedSafety = safetyIdentifier || tenantId;
  if (resolvedSafety) gateway.safetyIdentifier = String(resolvedSafety);
  return { gateway };
}

const URL_REGEX = /https?:\/\/[^\s<>()]+/gi;

function normalizeUrl(raw) {
  return String(raw || "").replace(/[.,!?;:]+$/, "").toLowerCase();
}

function extractUrls(text) {
  const matches = String(text || "").match(URL_REGEX) ?? [];
  return matches.map((m) => ({ raw: m, normalized: normalizeUrl(m) }));
}

function countSentences(text) {
  // Strip URLs before splitting sentences so dots inside domains don't count.
  const withoutUrls = String(text || "").replace(URL_REGEX, "URL").trim();
  if (!withoutUrls) return 0;
  const parts = withoutUrls
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length;
}

const UNCONTRACTED_RE = /\b(I am|you are|it is|we will|do not|have not|cannot|is not|are not|does not|did not|will not|would not|could not|should not|that is|there is)\b/i;
const COMMA_SPLICE_RE = /,\s+(?:however|therefore|moreover|furthermore|instead|otherwise|it's|you're|we're|they're|that's|there's|this is|you can|we can|they can|unetwork is|fault finding)\b/i;
const ROBOTIC_PHRASES_RE = /\b(kindly|please be advised|per our|i understand your concern|thank you for your inquiry|cannot promise|your uptime was)\b/i;
const KEEP_NODES_RUNNING_RE = /\bkeep your nodes running\b/i;
const PASS_IT_ALONG_RE = /\b(pass it along|pass this along|pass that along|forward (?:this|it) to unetwork)\b/i;
const RETIRED_UPTIME_CLOSER_RE = /\bkeep that 7[- ]day uptime strong\b/i;
const PROMISE_OR_TIMELINE_RE = /\b(by tomorrow|in a few days|within \d+ (?:hours|days)|guaranteed|promise (?:you|that))\b/i;
const SERGS_CALL_RE = /\b(refund|back ?pay|compensat(?:e|ion)|missed[- ]week|make-?up|gift|payout address|paypal address|usdc address|approve (?:my|the) claim|pay (?:my|the) claim|reject (?:my|the) claim)\b/i;
const FORBIDDEN_UPTIME_SCOPE_RE = /\b(30[- ]?day uptime|30[- ]?days? of uptime|fleet uptime|average fleet uptime)\b/i;
const ANY_UPTIME_RE = /\buptime\b/i;
const TELEGRAM_OR_MOD_RE = /\b(telegram|tg group|tg chat|mod said|moderator|insider uno)\b/i;

/**
 * Voice/lint gate for AI-adapted broadcast copy. Returns the lint flags (empty
 * array = clean). Used when copy is generated and again immediately before send,
 * so a body that was never linted never goes out.
 */
export function adaptedCopyFlags(body) {
  const lint = lintCommunityDraft(body, { kind: "broadcast_item" });
  return lint.ok ? [] : [...lint.flags];
}

/**
 * Deterministic linter enforcing all rules from support_ulo_SKILL.md.
 */
export function lintCommunityDraft(body, context = {}) {
  const text = String(body || "").trim();
  const flags = [];
  const urls = extractUrls(text);
  const sentenceCount = countSentences(text);
  const hasLinks = urls.length > 0;
  const maxSentences = context.isWithdrawal || hasLinks ? 5 : 4;

  if (!text) {
    flags.push("empty_body");
  } else {
    if (sentenceCount < 2) flags.push("sentence_count_low");
    if (sentenceCount > maxSentences) flags.push("sentence_count_high");
  }

  if (/[—–]/.test(text) || /\s-\s/.test(text)) flags.push("forbidden_dash");
  if (text.includes(";")) flags.push("forbidden_semicolon");
  if (/[\u2018\u2019\u201C\u201D]/.test(text)) flags.push("curly_quotes");
  if (UNCONTRACTED_RE.test(text)) flags.push("missing_contraction");
  if (COMMA_SPLICE_RE.test(text)) flags.push("possible_comma_splice");
  if (ROBOTIC_PHRASES_RE.test(text)) flags.push("robotic_phrase");
  if (KEEP_NODES_RUNNING_RE.test(text)) flags.push("forbidden_keep_nodes_running");
  if (PASS_IT_ALONG_RE.test(text)) flags.push("forbidden_pass_it_along");
  if (RETIRED_UPTIME_CLOSER_RE.test(text)) flags.push("retired_uptime_closer");
  if (PROMISE_OR_TIMELINE_RE.test(text)) flags.push("forbidden_promise_or_timeline");
  if (FORBIDDEN_UPTIME_SCOPE_RE.test(text)) flags.push("forbidden_30d_or_fleet_uptime");
  if (TELEGRAM_OR_MOD_RE.test(text)) flags.push("telegram_or_mod_reference");

  const allowUptime = Boolean(context.isUptimeQuestion) && context.kind !== "broadcast_item";
  if (!allowUptime && ANY_UPTIME_RE.test(text)) {
    flags.push("unexpected_uptime_mention");
  }

  for (const u of urls) {
    if (u.raw.endsWith(".")) {
      flags.push("period_after_url");
      break;
    }
  }

  const recentUrls = new Set();
  if (Array.isArray(context.recentMessages)) {
    for (const msg of context.recentMessages) {
      for (const u of extractUrls(msg?.body || "")) {
        recentUrls.add(u.normalized);
      }
    }
  }
  const repeatedUrls = urls.filter((u) => recentUrls.has(u.normalized)).map((u) => u.normalized);
  if (repeatedUrls.length > 0) flags.push("repeated_link");

  const hasClaimUrl = urls.some((u) => u.normalized === OFFICIAL_COMMUNITY_URLS.claim);
  if (hasClaimUrl && !/(?:let (?:us|me) know|tell (?:us|me))[^.!?]*submit/i.test(text)) {
    flags.push("missing_claim_followup_ask");
  }

  const sergsCall = SERGS_CALL_RE.test(String(context.inboundText || "")) || SERGS_CALL_RE.test(text);
  if (sergsCall) flags.push("sergs_call");

  const now = typeof context.now === "number" ? context.now : Date.now();
  if (typeof context.briefPublishedAt === "number" && now - context.briefPublishedAt > BRIEF_STALE_MS) {
    flags.push("brief_stale");
  }
  if (context.briefConflictsApprovedLines) {
    flags.push("brief_conflict");
  }

  return Object.freeze({
    ok: flags.length === 0,
    flags: Object.freeze([...new Set(flags)]),
    sentenceCount,
    urls: Object.freeze(urls.map((u) => u.normalized)),
    repeatedUrls: Object.freeze(repeatedUrls),
    sergsCall,
  });
}

const TRIAGE_SCHEMA = z.object({
  intent: z.enum([
    "withdrawal",
    "paypal",
    "rewards_fault_finding",
    "ugrid_app",
    "early_match_claim",
    "kyc",
    "lease_extension",
    "uptime_question",
    "ack_thanks",
    "compensation_money",
    "other",
  ]),
  priority: z.enum(["low", "normal", "high", "urgent"]),
  sergsCall: z.boolean(),
  isUptimeQuestion: z.boolean(),
  isWithdrawal: z.boolean(),
  recommendedAction: z.enum(["draft_reply", "recommend_reject", "hold_for_serg", "extend_lease_and_draft"]),
  summary: z.string(),
});

export async function triageInboundMessage({
  tenantId,
  inboundText,
  recentMessages = [],
  licenseContext = {},
  brief = null,
  env = process.env,
  generateTextImpl = generateText,
}) {
  const modelId = resolveCommunityModel("triage", env);
  const threadText = recentMessages
    .slice(-10)
    .map((m) => `[${m.direction || "unknown"}] ${m.body || ""}`)
    .join("\n");

  const result = await generateTextImpl({
    model: modelId,
    output: Output.object({ schema: TRIAGE_SCHEMA }),
    providerOptions: buildGatewayOptions({ flow: "triage", tenantId }),
    system: [
      "You triage inbound ULO (Unetwork license operator) messages for Crown Capital Ventures (CCV).",
      "Flag sergsCall=true for anything involving money, gifts, compensation, back pay, refunds, payout addresses, or early-match approve/pay/reject decisions.",
      "Set recommendedAction='recommend_reject' only for simple closed-thread acks like 'thanks', 'ok', 'yeah'.",
      "Set isUptimeQuestion=true ONLY when the ULO explicitly asks about uptime or low earnings tied to uptime.",
    ].join(" "),
    prompt: [
      `Inbound message: ${String(inboundText || "")}`,
      threadText ? `Recent thread:\n${threadText}` : "",
      brief?.body ? `Latest brief title: ${brief.title || ""}` : "",
      licenseContext?.licenseAlias ? `License alias: ${licenseContext.licenseAlias}` : "",
    ].filter(Boolean).join("\n\n"),
  });

  const parsed = result.output ?? {};
  const sergsCall = Boolean(parsed.sergsCall) || SERGS_CALL_RE.test(String(inboundText || ""));

  return {
    intent: parsed.intent ?? "other",
    priority: sergsCall ? "urgent" : (parsed.priority ?? "normal"),
    sergsCall,
    isUptimeQuestion: Boolean(parsed.isUptimeQuestion),
    isWithdrawal: Boolean(parsed.isWithdrawal),
    recommendedAction: sergsCall ? "hold_for_serg" : (parsed.recommendedAction ?? "draft_reply"),
    summary: parsed.summary ?? "",
    modelId,
    generationId: result.response?.id ?? null,
  };
}

const COMMUNITY_DRAFT_SYSTEM_PROMPT = [
  "You draft warm, natural, spoken-English replies for Crown Capital Ventures (CCV) ULOs in Unetwork.",
  "STRICT RULES:",
  "- 2 to 4 short sentences (up to 5 short sentences only for withdrawals with links).",
  "- Always use contractions with straight ASCII apostrophes (I'm, you're, it's, we'll, don't, haven't).",
  "- NEVER use dashes (—, –, or ' - '), semicolons, comma splices, or curly quotes.",
  "- NEVER use stiff/robotic phrasing ('kindly', 'please be advised', 'per our', 'I understand your concern', 'thank you for your inquiry', 'cannot promise').",
  "- NEVER say 'keep your nodes running' or 'I'll pass it along'. Point technical/account issues to support@unetwork.io with their license ID.",
  "- NEVER promise income, rewards, payouts, refunds, compensation, back pay, dates, or timelines.",
  "- NEVER mention uptime in routine replies or weekly broadcasts. Cite 7-day uptime ONLY when the ULO explicitly asks about uptime; never cite 30-day or fleet uptime.",
  "- NEVER repeat a URL already sent in recentMessages; refer back to it instead ('the manage page I shared'). Never put a period directly after a raw URL.",
  "- If you include https://unetwork.crowncapitalventures.us/claim, ask them to let us know once they've submitted.",
  "- NEVER quote Telegram, name mods/staff, or repeat unofficial speculation.",
  "- Approved CCV lines always beat the Daily Unetwork Brief if they conflict.",
  "- End with a short encouraging close ('Hang in there!', 'You've got this!', 'Keep up the great work!').",
].join("\n");

export async function draftCommunityMessage({
  tenantId,
  kind = "inbound_reply",
  inboundText = "",
  recentMessages = [],
  licenseContext = {},
  brief = null,
  guidance = "",
  isFirstReply = false,
  isUptimeQuestion = false,
  isWithdrawal = false,
  env = process.env,
  generateTextImpl = generateText,
}) {
  const modelId = resolveCommunityModel("draft", env);
  const now = Date.now();
  const briefPublishedAt = typeof brief?.publishedAt === "number" ? brief.publishedAt : null;
  const briefIsStale = briefPublishedAt !== null && now - briefPublishedAt > BRIEF_STALE_MS;

  const sentUrls = [];
  for (const msg of recentMessages) {
    for (const u of extractUrls(msg?.body || "")) {
      if (!sentUrls.includes(u.normalized)) sentUrls.push(u.normalized);
    }
  }

  const promptParts = [
    `Draft kind: ${kind}`,
    `Thread position: ${isFirstReply ? "first reply" : "follow-up"}`,
    inboundText ? `Inbound message:\n${inboundText}` : "",
    recentMessages.length > 0
      ? `Recent messages:\n${recentMessages.slice(-10).map((m) => `[${m.direction || "unknown"}] ${m.body || ""}`).join("\n")}`
      : "",
    sentUrls.length > 0 ? `URLs already sent in this thread (DO NOT repeat): ${sentUrls.join(", ")}` : "",
    isUptimeQuestion && typeof licenseContext?.uptime7d === "number"
      ? `Uptime question: YES. 7-day uptime is ${Math.round(licenseContext.uptime7d * 100)}%.`
      : "Uptime question: NO (do NOT mention uptime).",
    isWithdrawal ? "Withdrawal question: YES. Ask if they already claimed the early operator bonus match and how much they're trying to withdraw (unless already answered)." : "",
    brief?.body && !briefIsStale ? `Daily Unetwork Brief (${brief.title || "latest"}):\n${brief.body}` : "",
    briefIsStale ? "NOTE: Daily Unetwork Brief is stale (>3 days old); rely on approved CCV lines only." : "",
    guidance ? `Additional guidance:\n${guidance}` : "",
    "Return ONLY the final message text with no quotes or preamble.",
  ].filter(Boolean);

  const result = await generateTextImpl({
    model: modelId,
    providerOptions: buildGatewayOptions({ flow: kind, tenantId }),
    system: COMMUNITY_DRAFT_SYSTEM_PROMPT,
    prompt: promptParts.join("\n\n"),
  });

  const body = String(result.text || "").trim();
  const lint = lintCommunityDraft(body, {
    kind,
    inboundText,
    recentMessages,
    isUptimeQuestion,
    isWithdrawal,
    briefPublishedAt,
    now,
  });

  return {
    body,
    lint,
    flags: lint.flags,
    modelId,
    generationId: result.response?.id ?? null,
  };
}

export async function extractScreenshotText({
  tenantId,
  imageUrl = null,
  imageBase64 = null,
  mimeType = "image/png",
  prompt = "Extract all visible text, numbers, balances, error messages, and app version from this Unetwork screenshot. Be concise and factual.",
  env = process.env,
  generateTextImpl = generateText,
}) {
  const modelId = resolveCommunityModel("vision", env);
  const imagePart = imageUrl
    ? { type: "image", image: new URL(imageUrl) }
    : { type: "image", image: imageBase64, mediaType: mimeType };

  const result = await generateTextImpl({
    model: modelId,
    providerOptions: buildGatewayOptions({ flow: "vision", tenantId }),
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: prompt },
          imagePart,
        ],
      },
    ],
  });

  const extractedText = String(result.text || "").trim();
  return {
    extractedText,
    summary: extractedText.slice(0, 300),
    modelId,
    generationId: result.response?.id ?? null,
  };
}
