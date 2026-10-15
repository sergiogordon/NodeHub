/**
 * ULO reply automation style on top of the CCV runtime skill.
 */

export const ULO_REPLY_MAX_SENTENCES = 5;

export const ULO_REPLY_TONE_REVIEW_EXTRA = Object.freeze([
  `ULO reply automation tone_review: the final customerDraft must be at most ${ULO_REPLY_MAX_SENTENCES} short sentences.`,
  "Structure: (1) opener per thread position, (2) helpful answer, (3) always end on an encouraging remark.",
  "First operator reply in the thread: thank them for reaching out and show sympathy before the answer. Follow-up: skip the thank-you, use only a brief warm opener.",
  "No semicolons. No cold openers like 'Your uptime was…'. Straight ASCII apostrophes in contractions.",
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
`.trim());

export const ULO_REPLY_STYLE_GUIDE = Object.freeze([
  "Always use contractions (you're, there's, I can't, it's, we'll) with straight apostrophes.",
  "Structure every draft in three beats: opener, helpful answer, encouraging close.",
  "First operator reply in the conversation (no prior operator messages in the thread): open by thanking them for reaching out and showing sympathy or understanding for their issue, then answer, then encourage.",
  "Follow-up replies (operator has already messaged in this thread): skip the thank-you; use a brief warm opener (Hey!, Hi!), then answer, then encourage.",
  "Always end with an encouraging remark (offer to help, you've got this, glad to walk through it, etc.).",
  "Be genuinely enthusiastic and upbeat. Write like a friendly operator texting.",
  `About ${ULO_REPLY_MAX_SENTENCES} short sentences max. Never open cold with bare 'Your uptime…' or 'Your withdrawal…'.`,
  "Never use em dashes, en dashes, or semicolons.",
  "No hedgy robot lines, 'please email' checklists, or 'please be advised'.",
  "Uptime: verified 7-day (past week) only when supplied; never 30-day uptime figures.",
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
const SYMPATHY = /\b(sorry|understand|hear you|frustrating|frustrated|annoying|rough|tough|wondering|i get why|i know)\b/i;
const ENCOURAGING_CLOSE = /\b(happy to|glad to|want me to|here for you|you've got this|you can do|we can sort|together|rooting|cheer|walk you through|help you|i'm here|let's|you've been patient)\b/i;

const FLAT_OPENER = /^Your (uptime|rewards|withdrawal)\b/i;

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

export function uloReplyThreadStructureGuidance({ isFirstReply } = {}) {
  if (isFirstReply) {
    return "Thread position: FIRST operator reply in this conversation. Open with thanks for reaching out plus sympathy, then answer, then an encouraging close.";
  }
  return "Thread position: FOLLOW-UP (operator already replied earlier). Do not repeat a formal thank-you for reaching out; use a brief warm opener, then answer, then an encouraging close.";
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

export function polishUloReplyDraft(text) {
  if (typeof text !== "string") return text;
  let out = normalizeUloReplyTypography(text);
  out = replaceEmEnDashes(out);
  out = replaceSemicolons(out);
  out = applyContractions(out);
  out = trimUloReplyToMaxSentences(out, ULO_REPLY_MAX_SENTENCES);
  out = out.replace(/\s{2,}/g, " ").replace(/ ,/g, ",").replace(/ \./g, ".").trim();
  return out;
}

function openingText(text, sentenceLimit = 2) {
  return splitUloReplySentences(normalizeUloReplyTypography(text)).slice(0, sentenceLimit).join(" ");
}

function closingText(text) {
  const sentences = splitUloReplySentences(normalizeUloReplyTypography(text));
  return sentences[sentences.length - 1] ?? "";
}

export function lintUloReplyDraft(text, { isFirstReply = true } = {}) {
  const normalized = normalizeUloReplyTypography(text);
  const issues = [];
  if (typeof text !== "string" || !text.trim()) {
    issues.push("empty_draft");
    return { ok: false, issues };
  }
  if (text.includes("\u2014") || text.includes("\u2013")) issues.push("contains_em_or_en_dash");
  if (text.includes(";")) issues.push("contains_semicolon");
  if (text.includes("\u2019") || text.includes("\u2018")) issues.push("contains_curly_apostrophe");
  if (sentenceCount(normalized) > ULO_REPLY_MAX_SENTENCES) issues.push("too_many_sentences");
  if (FLAT_OPENER.test(normalized.trim())) issues.push("flat_opener");
  if (isFirstReply) {
    const open = openingText(normalized, 2);
    if (!THANK_YOU.test(open)) issues.push("missing_first_reply_thanks");
    if (!SYMPATHY.test(open)) issues.push("missing_first_reply_sympathy");
  }
  if (!ENCOURAGING_CLOSE.test(closingText(normalized))) issues.push("missing_encouraging_close");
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
