import assert from "node:assert/strict";
import test from "node:test";
import {
  applyContractions,
  lintUloReplyDraft,
  polishUloReplyDraft,
  replaceEmEnDashes,
  ULO_REPLY_STYLE_GUIDE,
} from "./ulo-reply-style.mjs";

test("replaceEmEnDashes splits em dashes into sentences", () => {
  assert.equal(replaceEmEnDashes("Thanks — we can help"), "Thanks. We can help");
  assert.equal(replaceEmEnDashes("2020–2024"), "2020-2024");
});

test("polishUloReplyDraft normalizes dashes, contractions, and whitespace", () => {
  const raw = "Hi there — thanks for writing.\n\nWe will check uptime – one step at a time.";
  const out = polishUloReplyDraft(raw);
  assert.ok(!out.includes("\u2014"));
  assert.ok(!out.includes("\u2013"));
  assert.match(out, /We will|We'll/);
});

test("lint rejects dashes, stiff phrasing, missing contractions, and 30-day uptime", () => {
  const bad = "I understand your concern. Your 30-day uptime is low — please be advised.";
  const lint = lintUloReplyDraft(bad);
  assert.equal(lint.ok, false);
  assert.ok(lint.issues.includes("contains_em_or_en_dash"));
  assert.ok(lint.issues.includes("thirty_day_uptime_forbidden"));
});

test("lint accepts natural 7-day uptime sample", () => {
  const good =
    "Hey! You're around 35% uptime this past week, and that's a big piece of how rewards add up. Keep the app open in the background on stable Wi-Fi. Want help with battery settings?";
  assert.equal(lintUloReplyDraft(good).ok, true);
});

test("applyContractions rewrites common stiff forms", () => {
  assert.match(applyContractions("I cannot do that and you are right"), /I can't.*you're/);
});

test("style guide mentions 7-day only and no em dashes", () => {
  assert.match(ULO_REPLY_STYLE_GUIDE, /7-day|past week/i);
  assert.match(ULO_REPLY_STYLE_GUIDE, /Never quote 30-day/i);
  assert.match(ULO_REPLY_STYLE_GUIDE, /em dashes/i);
});
