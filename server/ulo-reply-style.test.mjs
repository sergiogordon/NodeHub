import assert from "node:assert/strict";
import test from "node:test";
import { polishUloReplyDraft, replaceEmEnDashes, ULO_REPLY_STYLE_GUIDE } from "./ulo-reply-style.mjs";

test("replaceEmEnDashes rewrites em and en dashes", () => {
  assert.equal(replaceEmEnDashes("Thanks — we can help"), "Thanks ,  we can help");
  assert.equal(replaceEmEnDashes("2020–2024"), "2020-2024");
  assert.equal(replaceEmEnDashes("no dashes"), "no dashes");
});

test("polishUloReplyDraft normalizes dashes and whitespace", () => {
  const raw = "Hi there — thanks for writing.\n\nWe can check uptime – one step at a time.";
  const out = polishUloReplyDraft(raw);
  assert.ok(!out.includes("\u2014"));
  assert.ok(!out.includes("\u2013"));
  assert.match(out, /Hi there/);
});

test("style guide states warmth and no em dashes", () => {
  assert.match(ULO_REPLY_STYLE_GUIDE, /enthusiastic/i);
  assert.match(ULO_REPLY_STYLE_GUIDE, /em dashes/i);
});
