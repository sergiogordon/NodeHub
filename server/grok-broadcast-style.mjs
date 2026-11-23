const EM_DASH = /\u2014/;
const SEMICOLON = /;/;
const CURLY_APOSTROPHE = /[\u2018\u2019]/;

export const GROK_BROADCAST_STYLE_GUIDE = Object.freeze([
  "Write a warm operator announcement to many ULOs, not a one-to-one support reply.",
  "Use natural spoken English with contractions.",
  "Do not use em dashes, en dashes, semicolons, or stiff list formatting.",
  "Open with a friendly line. An encouraging close is optional and does not block a send.",
  "Stay factual; do not invent uptime, rewards, or policy details.",
]);

export function lintGrokBroadcastBody(text) {
  const issues = [];
  if (typeof text !== "string" || !text.trim()) {
    issues.push("empty_body");
    return { ok: false, issues, warnings: [] };
  }
  const normalized = text.trim();
  if (normalized.length > 5000) issues.push("body_too_long");
  if (EM_DASH.test(normalized) || /(^|\s)-{2,}(\s|$)/.test(normalized)) issues.push("contains_dash");
  if (SEMICOLON.test(normalized)) issues.push("contains_semicolon");
  if (CURLY_APOSTROPHE.test(normalized)) issues.push("curly_apostrophe");
  if (!/\b(I'm|you're|we're|it's|don't|can't|won't|I'll|we'll|that's|isn't|aren't|haven't|hasn't|didn't|wasn't|weren't)\b/i.test(normalized)
    && !/'[a-z]/i.test(normalized)) issues.push("missing_contraction");
  const sentences = normalized.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length < 2) issues.push("too_short");
  const last = sentences.at(-1) ?? "";
  const warnings = [];
  // 1:1 ULO replies still require this close. A broadcast Serg already approved
  // must not fail the send because the last sentence uses a different blessing.
  if (!/(thanks|appreciate|here for you|keep going|rooting|cheering|glad|happy to|reach out|let us know|we've got|you've got)/i.test(last)) {
    warnings.push("missing_encouraging_close");
  }
  return { ok: issues.length === 0, issues, warnings };
}

// Line breaks are part of the message: paragraphs (\n\n), single breaks and
// bullet lines starting with "•" reach ULOs as written. Only spacing inside a
// line is tidied, and three or more blank lines become one.
export function polishGrokBroadcastBody(text) {
  if (typeof text !== "string") return "";
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/\u2014/g, ", ")
    .replace(/;+/g, ". ")
    .split("\n")
    .map(line => line.replace(/[^\S\n]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
