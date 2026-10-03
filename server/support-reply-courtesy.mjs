// Only typography-equivalent quotes and whitespace are canonicalized for
// matching. Preserve numbers, names, dashes, Unicode compatibility characters
// and the original customer-visible draft.
export const normalizeClaimText = value => value.replace(/[\u2018\u2019]/g, "'")
  .replace(/[\u201c\u201d]/g, '"').replace(/\s+/g, " ").trim();

const greetings = Object.freeze([
  "Hi", "Hello", "Hey", "Hi there", "Hello there",
  "Good morning", "Good afternoon", "Good evening",
]);
export const SUPPORT_COURTESY_PHRASES = Object.freeze([
  ...greetings,
  "Thanks", "Thank you", "Thanks for the update", "Thank you for the update",
  "Thanks for sharing the model and Android version", "Thanks for reaching out",
  "Thanks for letting me know", "Thanks for your patience", "You're welcome",
  "Glad that helped", "Glad it helped", "Glad this helped", "Happy to help",
  "I hear you", "I understand why this is frustrating",
  "Let me know if you have any questions", "Let me know if you have any other questions",
  "Let me know if you need anything else",
  "Regards, Serg", "Regards Serg", "Best, Serg", "Best Serg",
  "Thanks, Serg", "Thanks Serg", "Cheers, Serg", "Cheers Serg",
  "Kind regards, Serg", "Kind regards Serg",
]);
const courtesy = new Set(SUPPORT_COURTESY_PHRASES.map(value => normalizeClaimText(value).toLowerCase()));
const greetingPrefix = new RegExp(`^\\s*(?:${greetings.join("|")})\\s*[,!.]\\s*`, "i");

export function isSupportCourtesy(sentence) {
  return courtesy.has(normalizeClaimText(sentence).replace(/[.!]+$/, "").trim().toLowerCase());
}

export function supportCourtesyPrefixLength(sentence) {
  return sentence.match(greetingPrefix)?.[0].length ?? 0;
}

export const SUPPORT_COURTESY_INSTRUCTIONS = `Only these complete courtesy phrases may be uncited (optional final period or exclamation mark): ${SUPPORT_COURTESY_PHRASES.join("; ")}. Only these greetings may precede a comma and another courtesy phrase or a cited sentence: ${greetings.join("; ")}. Do not invent or strip a person's name. Other wording, substantive questions, instructions and uncertainty statements require exact claimSupport spans and supplied source IDs.`;
