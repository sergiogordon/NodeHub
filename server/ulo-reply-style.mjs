/**
 * ULO reply automation style on top of the CCV runtime skill.
 */

export const ULO_REPLY_STYLE_FEW_SHOTS = Object.freeze(`
GOOD (natural 7-day uptime, varied wording, contractions, upbeat tip when low):
Customer: Earnings feel slow this week.
Reply: Hey! I noticed you've been averaging about 35% uptime this past week, and uptime's one of the biggest drivers of rewards. Try keeping the app open in the background and turning off battery optimization if your phone allows it. Happy to walk through settings if you want!

GOOD (another natural uptime phrasing):
Customer: Why are my rewards so low?
Reply: You're sitting around 35% uptime for the past week on this license, so lighter rewards make sense until that picks up. Leave the app running on stable Wi-Fi when you can. Want me to help you check battery saver settings?

BAD (30-day uptime, template, stiff):
Customer: Earnings feel slow this week.
Reply: Your 30-day uptime average is 35%. Per policy, rewards correlate with uptime metrics. Please optimize your device configuration.

BAD (stiff, hedgy, no contractions):
Customer: My uptime shows 0%.
Reply: I understand your concern. Uptime may vary. I cannot promise a fix timeline. Please ensure the application remains operational.

GOOD (quick greeting, no uptime unless asked):
Customer: Hi, quick question.
Reply: Hey there! I'm here. What's going on with your node today?

BAD (em dash, corporate):
Customer: Withdrawal still pending.
Reply: Thanks for your patience — we are reviewing queue times and will update you accordingly.
`.trim());

export const ULO_REPLY_STYLE_GUIDE = Object.freeze([
  "Always use contractions (you're, there's, I can't, it's, we'll).",
  "Be genuinely enthusiastic and upbeat with warm energy. One exclamation is fine when it fits. Never sound manic or fake.",
  "Write like a friendly operator texting: natural spoken English, not corporate or AI-polished.",
  "Keep replies to 2-4 short sentences. Lead with the most useful next step.",
  "End with a helpful offer when it fits (happy to walk through settings, tell me which day looked off, etc.).",
  "Never use em dashes or en dashes in customer text.",
  "Do not use hedgy robot lines like 'I cannot promise a fix timeline' or 'please be advised'.",
  "For uptime, use only verified 7-day (past week) figures when supplied. Mention them naturally and vary the wording; never use a fixed script. Never quote 30-day uptime or any other uptime window. If 7-day uptime is missing, do not invent a percentage.",
  "When verified 7-day reward figures are supplied, you may cite them for earnings questions. If evidence is missing, do not invent dollar amounts.",
  "Follow CCV support skill boundaries: no guaranteed payouts, fixes, or timelines.",
  ULO_REPLY_STYLE_FEW_SHOTS,
].join(" "));

const EM_DASH = /\u2014/g;
const EN_DASH = /\u2013/g;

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
];

export function replaceEmEnDashes(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text.replace(/(\d)\u2013(\d)/g, "$1-$2");
  out = out.replace(/\s*\u2014\s*/g, ". ");
  out = out.replace(/\s*\u2013\s*/g, ". ");
  out = out.replace(/\.\s+([a-z])/g, (_, letter) => `. ${letter.toUpperCase()}`);
  return out.replace(/\.\s*\./g, ".").trim();
}

export function applyContractions(text) {
  if (typeof text !== "string" || !text) return text;
  let out = text;
  for (const [pattern, replacement] of CONTRACTION_REWRITES) out = out.replace(pattern, replacement);
  return out;
}

export function polishUloReplyDraft(text) {
  if (typeof text !== "string") return text;
  let out = replaceEmEnDashes(text);
  out = applyContractions(out);
  out = out.replace(/\s{2,}/g, " ").replace(/ ,/g, ",").replace(/ \./g, ".").trim();
  return out;
}

function sentenceCount(text) {
  const trimmed = typeof text === "string" ? text.trim() : "";
  if (!trimmed) return 0;
  const parts = trimmed.split(/(?<=[.!?])\s+/).filter(part => part.trim());
  return parts.length || 1;
}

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

export function lintUloReplyDraft(text) {
  const issues = [];
  if (typeof text !== "string" || !text.trim()) {
    issues.push("empty_draft");
    return { ok: false, issues };
  }
  if (text.includes("\u2014") || text.includes("\u2013")) issues.push("contains_em_or_en_dash");
  if (sentenceCount(text) > 4) issues.push("too_many_sentences");
  for (const pattern of MISSING_CONTRACTION_PATTERNS) {
    if (pattern.test(text)) {
      issues.push("missing_contractions");
      break;
    }
  }
  for (const pattern of STIFF_PHRASES) {
    if (pattern.test(text)) issues.push("stiff_phrasing");
  }
  if (/\b30\s*[-]?\s*day\b/i.test(text) && /\buptime\b/i.test(text)) issues.push("thirty_day_uptime_forbidden");
  return { ok: issues.length === 0, issues };
}
