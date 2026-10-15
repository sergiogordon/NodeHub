/**
 * Shared NodeHub support reply style (in-app Luna, suggested replies, ULO automation).
 */
export {
  ULO_REPLY_MAX_SENTENCES as SUPPORT_REPLY_MAX_SENTENCES,
  ULO_REPLY_TONE_REVIEW_EXTRA as SUPPORT_REPLY_TONE_REVIEW_EXTRA,
  ULO_REPLY_STYLE_FEW_SHOTS as SUPPORT_REPLY_STYLE_FEW_SHOTS,
  ULO_REPLY_STYLE_GUIDE as SUPPORT_REPLY_STYLE_GUIDE,
  applyContractions,
  draftRepeatsOperatorQuotedPercent,
  extractPercentFigures,
  isFirstUloOperatorReply,
  isLightweightInboundIssue,
  latestInboundMessageBody,
  lintUloReplyDraft as lintSupportReplyDraft,
  normalizeUloReplyTypography,
  operatorQuotedPercentsInThread,
  polishUloReplyDraft as polishSupportReplyDraft,
  polishUloReplyTypographyOnly as polishSupportReplyTypographyOnly,
  replaceEmEnDashes,
  replaceSemicolons,
  sentenceCount,
  splitUloReplySentences,
  trimUloReplyToMaxSentences,
  uloReplyThreadStructureGuidance as supportReplyThreadStructureGuidance,
} from "./ulo-reply-style.mjs";

export {
  ULO_REPLY_MAX_SENTENCES,
  ULO_REPLY_TONE_REVIEW_EXTRA,
  ULO_REPLY_STYLE_FEW_SHOTS,
  ULO_REPLY_STYLE_GUIDE,
  lintUloReplyDraft,
  polishUloReplyDraft,
  uloReplyThreadStructureGuidance,
} from "./ulo-reply-style.mjs";
