/**
 * Shared NodeHub support reply style (in-app Luna, suggested replies, ULO automation).
 * Import via support-reply-style.mjs for new code; ULO-prefixed exports remain for compatibility.
 */

export const ULO_REPLY_MIN_SENTENCES = 2;
export const ULO_REPLY_MAX_SENTENCES = 4;

export const ULO_REPLY_TONE_REVIEW_EXTRA = Object.freeze([
  `ULO reply automation tone_review: the final customerDraft must be at most ${ULO_REPLY_MAX_SENTENCES} short sentences.`,
  "Structure: (1) opener per thread position, (2) helpful answer, (3) always end on an encouraging remark.",
  `Keep the whole reply to ${ULO_REPLY_MIN_SENTENCES}-${ULO_REPLY_MAX_SENTENCES} short sentences. No em dashes, en dashes, or comma splices.`,
  "First operator reply in the thread: thank them warmly for reaching out and show sympathy or empathy before the answer (plain greetings or empty 'quick question?' threads can skip sympathy). Follow-up: skip the thank-you; use a quick warm opener with an exclamation (Hey! or Hi!) — never a bare 'Hey,' comma opener.",
  "No semicolons. No cold openers like 'Your uptime was…'. Straight ASCII apostrophes in contractions. Stay enthusiastic and natural.",
].join(" "));

export const ULO_REPLY_STYLE_FEW_SHOTS = Object.freeze(`
GOOD (first reply in thread: thanks + sympathy + answer + encouraging close):
Customer: Earnings feel slow this week.
Reply: Thanks for reaching out! I know slow weeks are frustrating. You're around 35% uptime this past week, and that's a big driver of rewards. Try keeping the app open in the background. Happy to walk through battery settings with you!

GOOD (follow-up: brief warm opener, no thank-you repeat):
Customer: I tried that but it's still low.
Reply: Hey! Good on you for trying those steps. If uptime's still stuck, double-check battery optimization and stay on stable Wi-Fi. You've got this, and I'm here if you want to troubleshoot live.

BAD (first reply missing thanks or encouragement):
Customer: My uptime shows 0%.
Reply: Your uptime was 0% this past week. Keep the app running. Check battery settings.

GOOD (first reply, 0% uptime):
Customer: My uptime shows 0%.
Reply: Thanks for writing in, and I'm sorry that's been so annoying to watch. I saw about 0% uptime this past week on your license. Keep the app open in the background and turn off battery optimization if you can. We can sort this out together!

GOOD (withdrawal, first reply):
Customer: My withdrawal is still pending.
Reply: Thanks for reaching out! I totally get why you're wondering about the payout. I don't have the live queue status from here, but I can help you spot what usually slows things down. What date did you request it? You've been patient, and I'm glad to help.

BAD (withdrawal, formal, semicolon, please email):
Customer: My withdrawal is still pending.
Reply: Thank you for your inquiry regarding your withdrawal; please email support with your transaction ID, wallet address, and screenshots so we may investigate.

BAD (30-day uptime):
Customer: Earnings feel slow this week.
Reply: Your 30-day uptime average is 35%. Per policy, rewards correlate with uptime metrics.

BAD (em dash, corporate):
Customer: Withdrawal still pending.
Reply: Thanks for your patience — we are reviewing queue times and will update you accordingly.

BAD (stiff verified uptime reading):
Customer: Why is my uptime so low?
Reply: The verified uptime reading for your license was 0% for the past week. Please keep the app running.

GOOD (natural 7-day uptime phrasing):
Customer: Why is my uptime so low?
Reply: Thanks for reaching out! I know that's frustrating to see. Looks like you've been at about 35% uptime this past week, and that's a big driver of rewards. Try keeping the app open in the background. Happy to walk through battery settings with you!

GOOD (first reply, empathy without saying sorry):
Customer: I switched phones and I'm lost.
Reply: Thanks for reaching out! Switching phones can be a little confusing. Make sure the license is bound on this device and the app stays open in the background. I'm glad to walk you through it step by step!

BAD (follow-up repeats operator's uptime figure):
Operator earlier: You're around 0% uptime this past week.
Customer: I did that, still stuck.
Reply: Hey! You're still at about 0% uptime this week. Try Wi-Fi again. You've got this!

GOOD (follow-up adds a new tip, no repeat %):
Operator earlier: You're around 0% uptime this past week.
Customer: I did that, still stuck.
Reply: Hey! Good on you for sticking with it. Next, double-check battery optimization is off for the app and confirm the license shows active on this phone. I'm here if you want to troubleshoot live.
`.trim());

export const ULO_REPLY_STYLE_GUIDE = Object.freeze([
  "Always use contractions (you're, there's, I can't, it's, we'll) with straight apostrophes.",
  "Structure every draft in three beats: opener, helpful answer, encouraging close.",
  "First operator reply in the conversation (no prior operator messages in the thread): open by thanking them for reaching out and showing sympathy or understanding for their issue, then answer, then encourage.",
  "Follow-up replies (operator has already messaged in this thread): skip the thank-you; use a quick warm opener with an exclamation (Hey!, Hi!) — never a bare 'Hey,' comma opener — then answer, then encourage.",
  "Always end with an encouraging remark (offer to help, you've got this, glad to walk through it, etc.).",
  "Be genuinely enthusiastic and upbeat. Write like a friendly operator texting.",
  `${ULO_REPLY_MIN_SENTENCES}-${ULO_REPLY_MAX_SENTENCES} short sentences. Never open cold with bare 'Your uptime…' or 'Your withdrawal…'. No comma splices (two full thoughts joined only by a comma).`,
  "Never use em dashes, en dashes, or semicolons.",
  "No hedgy robot lines, 'please email' checklists, or 'please be advised'.",
  "Uptime: verified 7-day (past week) only when supplied; never 30-day uptime figures. Say it like a human ('Looks like you've been at about 35% uptime this past week'), never stiff lines like 'The verified uptime reading for your license was…'.",
  "Follow-up replies: if the operator already quoted a percentage in the thread, do not repeat that figure; add a new useful troubleshoot tip instead.",
  "Follow CCV support skill boundaries: no guaranteed payouts, fixes, or timelines.",
  ULO_REPLY_STYLE_FEW_SHOTS,
].join(" "));

const EM_DASH = /\u2014/g;
const EN_DASH = /\u2013/g;
const CURLY_APOSTROPHE = /\u2019/g;
const CURLY_OPEN_SINGLE = /\u2018/g;

const CONTRACTION_REWRITES = [
  [/\bI am\b/g, "I'm"],
  [/\bI will\b/g, "I'll"],
  [/\bI have\b/g, "I've"],
  [/\bI cannot\b/gi, "I can't"],
  [/\bI can not\b/gi, "I can't"],
  [/\bdo not\b/gi, "don't"],
  [/\bdoes not\b/gi, "doesn't"],
  [/\bis not\b/gi, "isn't"],
  [/\bare not\b/gi, "aren't"],
  [/\bwas not\b/gi, "wasn't"],
  [/\bwere not\b/gi, "weren't"],
  [/\bwill not\b/gi, "won't"],
  [/\bhave not\b/gi, "haven't"],
  [/\bhas not\b/gi, "hasn't"],
  [/\byou are\b/gi, "you're"],
  [/\bwe are\b/gi, "we're"],
  [/\bthey are\b/gi, "they're"],
  [/\bit is\b/gi, "it's"],
  [/\bthere is\b/gi, "there's"],
  [/\bthat is\b/gi, "that's"],
  [/\bwhat is\b/gi, "what's"],
  [/\bwho is\b/gi, "who's"],
  [/\blet us\b/gi, "let's"],
];

const STIFF_PHRASES = [
  /\bcannot promise\b/i,
  /\bplease be advised\b/i,
  /\bper our\b/i,
  /\bkindly\b/i,
  /\bI understand your concern\b/i,
  /\bplease email\b/i,
  /\bthank you for your inquiry\b/i,
];

const THANK_YOU = /\bthank(s| you)\b/i;
const SYMPATHY =
  /\b(sorry|understand|hear you|frustrating|frustrated|annoying|rough|tough|wondering|i get why|i know|confusing|tricky|can be a little|totally get|makes sense|i get it|a little confusing|bit confusing)\b/i;

const STIFF_UPTIME = /\bverified uptime reading\b/i;

const LIGHT_GREETING_ONLY =
  /^(?:hi|hello|hey|good\s+(?:morning|afternoon|evening))(?:\s+there)?[!.,?\s]*$/i;
const ENCOURAGING_CLOSE = /\b(happy to|glad to|want me to|here for you|you've got this|you can do|we can sort|together|rooting|cheer|walk you through|help you|i'm here|let's|you've been patient)\b/i;

const FLAT_OPENER = /^Your (uptime|rewards|withdrawal)\b/i;
const BARE_HEY_COMMA_OPENER = /^Hey,\s/i;
const COMMA_SPLICE = /,\s+(?:I|you|we|they|it|there|he|she)\s+(?:am|is|are|was|were|have|has|had|can|will|do|did|would|could|should)\b/i;

const MISSING_CONTRACTION_PATTERNS = [
  /\bI am\b/i,
  /\bI will\b/i,
  /\bI cannot\b/i,
  /\bdo not\b/i,
  /\byou are\b/i,
  /\bit is\b/i,
  /\bthere is\b/i,
  /\bwe are\b/i,
  /\bthey are\b/i,
  /\bis not\b/i,
  /\bare not\b/i,
];

export function isFirstUloOperatorReply(messages, operatorSubjectId) {
  const list = Array.isArray(messages) ? messages : [];
  for (const message of list) {
    if (message?.isMine === true) return false;
    if (operatorSubjectId && message?.senderUserId === operatorSubjectId) return false;
  }
  return true;
}

export function extractPercentFigures(text) {
  if (typeof text !== "string" || !text) return [];
  const matches = text.match(/\b\d{1,3}(?:\.\d+)?\s*%/g) ?? [];
  return [...new Set(matches.map(match => match.replace(/\s+/g, "").toLowerCase()))];
}

export function operatorQuotedPercentsInThread(messages, operatorSubjectId) {
  const list = Array.isArray(messages) ? messages : [];
  const percents = new Set();
  for (const message of list) {
    const isOperator =
      message?.isMine === true || (operatorSubjectId && message?.senderUserId === operatorSubjectId);
    if (!isOperator) continue;
    for (const figure of extractPercentFigures(message?.body ?? "")) percents.add(figure);
  }
  return [...percents];
}

export function draftRepeatsOperatorQuotedPercent(draft, operatorQuotedPercents) {
  if (!Array.isArray(operatorQuotedPercents) || !operatorQuotedPercents.length) return false;
  const quoted = new Set(operatorQuotedPercents.map(p => p.toLowerCase()));
  return extractPercentFigures(draft).some(figure => quoted.has(figure));
}

export function latestInboundMessageBody(messages, operatorSubjectId) {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    const isOperator =
      message?.isMine === true || (operatorSubjectId && message?.senderUserId === operatorSubjectId);
    if (!isOperator && typeof message?.body === "string") return message.body;
  }
  return "";
}

export function isLightweightInboundIssue(body) {
  const text = typeof body === "string" ? body.trim() : "";
  if (!text) return true;
  if (LIGHT_GREETING_ONLY.test(text)) return true;
  if (/\bquick question\b/i.test(text) && text.length < 160) {
    if (!/\b(uptime|withdrawal|earnings|license|reward|payout|0%|percent)\b/i.test(text)) return true;
  }
  if (
    text.length < 100 &&
    /^(?:hi|hello|hey)\b/i.test(text) &&
    /\b(help|question)\b/i.test(text) &&
    !/\b(uptime|withdrawal|earnings|license|reward|payout)\b/i.test(text)
  ) {
    return true;
  }
  return false;
}

export function uloReplyThreadStructureGuidance({ isFirstReply, operatorQuotedPercents = [] } = {}) {
  if (isFirstReply) {
    return "Thread position: FIRST operator reply in this conversation. Open with thanks for reaching out plus sympathy or empathy, then answer, then an encouraging close. Plain greetings or vague 'quick question?' messages can skip sympathy if you move straight to a warm helpful answer.";
  }
  let guidance =
    "Thread position: FOLLOW-UP (operator already replied earlier). Do not repeat a formal thank-you for reaching out; use a quick warm opener with an exclamation (not a bare 'Hey,'), then answer, then an encouraging close.";
  if (operatorQuotedPercents.length) {
    guidance += ` Do not repeat these figures already quoted in the thread: ${operatorQuotedPercents.join(", ")}. Offer a new useful troubleshoot tip instead.`;
  }
  return guidance;
}

export function normalizeUloReplyTypography(text) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(CURLY_OPEN_SINGLE, "'").replace(CURLY_APOSTROPHE, "'");
}

export function replaceEmEnDashes(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text.replace(/(\d)\u2013(\d)/g, "$1-$2");
  out = out.replace(/\s*\u2014\s*/g, ". ");
  out = out.replace(/\s*\u2013\s*/g, ". ");
  out = out.replace(/\.\s+([a-z])/g, (_, letter) => `. ${letter.toUpperCase()}`);
  return out.replace(/\.\s*\./g, ".").trim();
}

export function replaceSemicolons(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text.replace(/;\s*/g, ". ");
  out = out.replace(/\.\s+([a-z])/g, (_, letter) => `. ${letter.toUpperCase()}`);
  return out.replace(/\.\s*\./g, ".").trim();
}

export function applyContractions(text) {
  if (typeof text !== "string" || !text) return text;
  let out = normalizeUloReplyTypography(text);
  for (const [pattern, replacement] of CONTRACTION_REWRITES) out = out.replace(pattern, replacement);
  return out;
}

export function splitUloReplySentences(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return [];
  const parts = trimmed.split(/(?<=[.!?])\s+/).map(part => part.trim()).filter(Boolean);
  return parts.length ? parts : [trimmed];
}

export function sentenceCount(text) {
  return splitUloReplySentences(text).length;
}

export function trimUloReplyToMaxSentences(text, max = ULO_REPLY_MAX_SENTENCES) {
  if (typeof text !== "string" || !text.trim() || !Number.isInteger(max) || max < 1) return text;
  const sentences = splitUloReplySentences(text);
  if (sentences.length <= max) return text.trim();
  return sentences.slice(0, max).join(" ").trim();
}

export function polishUloReplyTypographyOnly(text) {
  if (typeof text !== "string") return text;
  let out = normalizeUloReplyTypography(text);
  out = replaceEmEnDashes(out);
  out = replaceSemicolons(out);
  out = applyContractions(out);
  return out.replace(/\s{2,}/g, " ").replace(/ ,/g, ",").replace(/ \./g, ".").trim();
}

export function polishUloReplyDraft(text) {
  if (typeof text !== "string") return text;
  let out = polishUloReplyTypographyOnly(text);
  out = trimUloReplyToMaxSentences(out, ULO_REPLY_MAX_SENTENCES);
  return out.trim();
}

function openingText(text, sentenceLimit = 2) {
  return splitUloReplySentences(normalizeUloReplyTypography(text)).slice(0, sentenceLimit).join(" ");
}

function closingText(text) {
  const sentences = splitUloReplySentences(normalizeUloReplyTypography(text));
  return sentences[sentences.length - 1] ?? "";
}

export function lintUloReplyDraft(
  text,
  { isFirstReply = true, inboundIssueLightweight = false, operatorQuotedPercents = [] } = {},
) {
  const normalized = normalizeUloReplyTypography(text);
  const issues = [];
  if (typeof text !== "string" || !text.trim()) {
    issues.push("empty_draft");
    return { ok: false, issues };
  }
  if (text.includes("\u2014") || text.includes("\u2013")) issues.push("contains_em_or_en_dash");
  if (text.includes(";")) issues.push("contains_semicolon");
  if (text.includes("\u2019") || text.includes("\u2018")) issues.push("contains_curly_apostrophe");
  const sentences = sentenceCount(normalized);
  if (sentences > ULO_REPLY_MAX_SENTENCES) issues.push("too_many_sentences");
  if (sentences < ULO_REPLY_MIN_SENTENCES) issues.push("too_few_sentences");
  if (COMMA_SPLICE.test(normalized)) issues.push("comma_splice");
  if (FLAT_OPENER.test(normalized.trim())) issues.push("flat_opener");
  if (isFirstReply) {
    const open = openingText(normalized, 2);
    if (!THANK_YOU.test(open)) issues.push("missing_first_reply_thanks");
    if (!inboundIssueLightweight && !SYMPATHY.test(open)) issues.push("missing_first_reply_sympathy");
  } else {
    const opener = splitUloReplySentences(normalized)[0] ?? "";
    if (BARE_HEY_COMMA_OPENER.test(opener)) issues.push("bare_hey_comma_opener");
    if (draftRepeatsOperatorQuotedPercent(normalized, operatorQuotedPercents)) {
      issues.push("repeats_operator_quoted_figure");
    }
  }
  if (!ENCOURAGING_CLOSE.test(closingText(normalized))) issues.push("missing_encouraging_close");
  if (STIFF_UPTIME.test(normalized)) issues.push("stiff_uptime_phrasing");
  for (const pattern of MISSING_CONTRACTION_PATTERNS) {
    if (pattern.test(normalized)) {
      issues.push("missing_contractions");
      break;
    }
  }
  for (const pattern of STIFF_PHRASES) {
    if (pattern.test(normalized)) issues.push("stiff_phrasing");
  }
  if (/\b30\s*[-]?\s*day\b/i.test(normalized) && /\buptime\b/i.test(normalized)) issues.push("thirty_day_uptime_forbidden");
  return { ok: issues.length === 0, issues };
}
