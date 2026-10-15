/**
 * ULO reply automation style: operator-approved tone on top of the CCV runtime skill.
 * Applied to every queued draft after generation (model or deterministic).
 */

export const ULO_REPLY_STYLE_GUIDE = Object.freeze([
  "Sound enthusiastic, warm, and genuinely useful. Stay engaged without forced cheer when the customer is frustrated.",
  "Write natural spoken English. Keep it casual and human, not corporate or AI-polished.",
  "Stay concise and easy to scan. Short paragraphs or a few short sentences beat long walls of text.",
  "Never use em dashes or en dashes in customer text. Use commas, periods, or a simple hyphen instead.",
  "Do not guarantee rewards, payouts, fixes, or timelines. Follow the CCV support skill boundaries.",
].join(" "));

const EM_DASH = /\u2014/g;
const EN_DASH = /\u2013/g;

export function replaceEmEnDashes(text) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(EM_DASH, ", ").replace(EN_DASH, "-");
}

export function polishUloReplyDraft(text) {
  if (typeof text !== "string") return text;
  let out = replaceEmEnDashes(text);
  out = out.replace(/\s{2,}/g, " ").replace(/ ,/g, ",").replace(/ \./g, ".").trim();
  return out;
}
