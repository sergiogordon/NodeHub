import assert from "node:assert/strict";
import test from "node:test";
import { GROK_BROADCAST_STYLE_GUIDE, lintGrokBroadcastBody, polishGrokBroadcastBody } from "./grok-broadcast-style.mjs";
import { lintUloReplyDraft } from "./ulo-reply-style.mjs";

const GOOD = "Hey everyone, we're rolling out a small update today and wanted you to hear it from us first. Thanks for keeping your nodes online, and reach out if anything feels off.";

test("lint accepts warm announcement copy", () => {
  assert.equal(lintGrokBroadcastBody(GOOD).ok, true);
  assert.match(GROK_BROADCAST_STYLE_GUIDE.join(" "), /announcement/i);
});

test("lint rejects dashes semicolons and stiff copy", () => {
  assert.equal(lintGrokBroadcastBody("Hi; we're here.").ok, false);
  assert.equal(lintGrokBroadcastBody("Hi — team").ok, false);
  assert.equal(lintGrokBroadcastBody("One sentence only.").ok, false);
});

test("an approved broadcast blessing is a warning and still sends", () => {
  const approved = "Hey everyone, we're sending a note to the whole fleet. Hope everyone has a blessed week!";
  const result = lintGrokBroadcastBody(approved);
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(result.warnings, ["missing_encouraging_close"]);
  const reply = lintUloReplyDraft("Hey! Good on you for trying those steps. Hope everyone has a blessed week!", { isFirstReply: false });
  assert.equal(reply.ok, false);
  assert.ok(reply.issues.includes("missing_encouraging_close"));
});

test("polish normalizes punctuation", () => {
  const polished = polishGrokBroadcastBody("Hi — team; we're on it.");
  assert.doesNotMatch(polished, /[—;]/);
  assert.match(polished, /'/);
});

test("newlines collapsed in broadcast body: polish keeps paragraphs, line breaks and bullets", () => {
  const body = "Hey team,  we've got news.\r\n\r\n\r\n\r\nHere's what's new:\n•  Faster payouts \n•\tNew dashboard\n\nThanks for keeping going!  ";
  assert.equal(
    polishGrokBroadcastBody(body),
    "Hey team, we've got news.\n\nHere's what's new:\n• Faster payouts\n• New dashboard\n\nThanks for keeping going!",
  );
});
