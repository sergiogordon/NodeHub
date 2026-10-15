import assert from "node:assert/strict";
import test from "node:test";
import {
  applyContractions,
  draftRepeatsOperatorQuotedPercent,
  extractPercentFigures,
  isFirstUloOperatorReply,
  isLightweightInboundIssue,
  lintUloReplyDraft,
  normalizeUloReplyTypography,
  operatorQuotedPercentsInThread,
  polishUloReplyDraft,
  polishUloReplyTypographyOnly,
  replaceEmEnDashes,
  sentenceCount,
  trimUloReplyToMaxSentences,
  ULO_REPLY_MAX_SENTENCES,
  ULO_REPLY_STYLE_GUIDE,
} from "./ulo-reply-style.mjs";

const FIRST_SAMPLE =
  "Thanks for reaching out! I know slow weeks are frustrating. You're around 35% uptime this past week. Happy to walk through battery settings with you!";

const FOLLOW_UP_SAMPLE =
  "Hey! Good on you for trying those steps. If uptime's still stuck, double-check battery optimization. You've got this, and I'm here if you want to troubleshoot live.";

test("isFirstUloOperatorReply detects thread position", () => {
  assert.equal(isFirstUloOperatorReply([{ senderUserId: "ulo-1" }], "op-1"), true);
  assert.equal(
    isFirstUloOperatorReply([{ senderUserId: "ulo-1" }, { senderUserId: "op-1", isMine: true }], "op-1"),
    false,
  );
});

test("lint first reply requires thanks, sympathy, and encouraging close", () => {
  assert.equal(lintUloReplyDraft(FIRST_SAMPLE, { isFirstReply: true }).ok, true);
  const missingThanks = "Hey! Slow weeks are frustrating. You're at 35% uptime. Keep the app open. Happy to help!";
  assert.ok(lintUloReplyDraft(missingThanks, { isFirstReply: true }).issues.includes("missing_first_reply_thanks"));
});

test("lint follow-up skips thanks requirement but still needs encouraging close", () => {
  assert.equal(lintUloReplyDraft(FOLLOW_UP_SAMPLE, { isFirstReply: false }).ok, true);
  const flat = "Hey! Try battery settings again. Check Wi-Fi.";
  assert.ok(lintUloReplyDraft(flat, { isFirstReply: false }).issues.includes("missing_encouraging_close"));
});

test("replaceEmEnDashes splits em dashes into sentences", () => {
  assert.equal(replaceEmEnDashes("Thanks — we can help"), "Thanks. We can help");
});

test("polish trims to max sentences and normalizes curly apostrophes", () => {
  const curly = "Hey! You\u2019re at 35% uptime; we can help.";
  const polished = polishUloReplyDraft(curly);
  assert.ok(!polished.includes("\u2019"));
  assert.ok(!polished.includes(";"));
  const six = "One. Two. Three. Four. Five. Six.";
  assert.equal(sentenceCount(polishUloReplyDraft(six)), ULO_REPLY_MAX_SENTENCES);
  assert.equal(sentenceCount(trimUloReplyToMaxSentences(six)), ULO_REPLY_MAX_SENTENCES);
});

test("typography-only polish keeps long deterministic drafts intact", () => {
  const six = "One. Two. Three. Four. Five. Six.";
  assert.equal(sentenceCount(polishUloReplyTypographyOnly(six)), 6);
});

test("normalizeUloReplyTypography maps curly apostrophes to straight", () => {
  assert.equal(normalizeUloReplyTypography("you\u2019re"), "you're");
});

test("applyContractions rewrites common stiff forms", () => {
  assert.match(applyContractions("I cannot do that and you are right"), /I can't.*you're/);
});

test("style guide documents three-part structure", () => {
  assert.match(ULO_REPLY_STYLE_GUIDE, /encouraging close/i);
  assert.match(ULO_REPLY_STYLE_GUIDE, /First operator reply/i);
  assert.match(ULO_REPLY_STYLE_GUIDE, /Follow-up/i);
});

test("sympathy lint accepts empathy phrasing like a little confusing", () => {
  const sample =
    "Thanks for reaching out! Switching phones can be a little confusing. Bind the license on this device and keep the app open. Happy to walk you through it!";
  assert.equal(lintUloReplyDraft(sample, { isFirstReply: true }).ok, true);
});

test("lightweight greeting skips sympathy requirement", () => {
  const greetingReply =
    "Thanks for saying hi! What can I help you with today? I'm glad to jump in whenever you need.";
  assert.equal(
    lintUloReplyDraft(greetingReply, { isFirstReply: true, inboundIssueLightweight: true }).ok,
    true,
  );
  assert.ok(isLightweightInboundIssue("Hi there, can you help me with a quick question?"));
});

test("lint flags bare Hey, comma opener on follow-ups", () => {
  const bare = "Hey, try battery settings again. Double-check Wi-Fi. I'm here if you need me!";
  assert.ok(lintUloReplyDraft(bare, { isFirstReply: false }).issues.includes("bare_hey_comma_opener"));
  assert.equal(lintUloReplyDraft(FOLLOW_UP_SAMPLE, { isFirstReply: false }).ok, true);
});

test("lint flags comma splices and very short drafts", () => {
  const splice = "Hey! You're at 35% uptime, I can help you check battery saver. Turn it off and keep the app open. Happy to help!";
  assert.ok(lintUloReplyDraft(splice, { isFirstReply: false }).issues.includes("comma_splice"));
  const one = "Thanks for reaching out, happy to help anytime!";
  assert.ok(lintUloReplyDraft(one, { isFirstReply: true }).issues.includes("too_few_sentences"));
});

test("follow-up lint flags repeating operator-quoted uptime percent", () => {
  const thread = [
    { senderUserId: "ulo-1", body: "Still stuck" },
    { senderUserId: "op-1", isMine: true, body: "You're around 0% uptime this past week." },
  ];
  assert.deepEqual(operatorQuotedPercentsInThread(thread, "op-1"), ["0%"]);
  const badFollowUp =
    "Hey! You're still at about 0% uptime. Try Wi-Fi again. You've got this, and I'm here if you need me!";
  assert.ok(draftRepeatsOperatorQuotedPercent(badFollowUp, ["0%"]));
  assert.ok(
    lintUloReplyDraft(badFollowUp, { isFirstReply: false, operatorQuotedPercents: ["0%"] }).issues.includes(
      "repeats_operator_quoted_figure",
    ),
  );
  const goodFollowUp =
    "Hey! Good on you for trying those steps. Double-check battery optimization and confirm the license is active on this phone. I'm here if you want to troubleshoot live!";
  assert.equal(
    lintUloReplyDraft(goodFollowUp, { isFirstReply: false, operatorQuotedPercents: ["0%"] }).ok,
    true,
  );
});

test("stiff verified uptime reading fails lint", () => {
  const stiff =
    "Thanks for reaching out! The verified uptime reading for your license was 0% this past week. Keep the app open. Happy to help!";
  assert.ok(lintUloReplyDraft(stiff, { isFirstReply: true }).issues.includes("stiff_uptime_phrasing"));
});

test("extractPercentFigures normalizes spacing", () => {
  assert.deepEqual(extractPercentFigures("about 35 % and 0%"), ["35%", "0%"]);
});
