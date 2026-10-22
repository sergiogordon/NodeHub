import assert from "node:assert/strict";
import test from "node:test";
import {
  annotateOperatorMessages,
  compactUloReplyRecentMessages,
  outboundAfterInbound,
  uloReplyThreadState,
  ULO_REPLY_RECENT_MESSAGE_BODY_CAP,
  ULO_REPLY_RECENT_MESSAGE_LIMIT,
} from "./ulo-reply-thread.mjs";

const OP = "operator-subject";
const ULO = "ulo-user";

test("uloReplyThreadState uses the latest unanswered inbound, not an older one", () => {
  const messages = [
    { id: "m1", body: "This is his email", sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
    { id: "m2", body: "Why ugrid not sharing internet", sentAt: "2026-10-15T10:05:00.000Z", senderUserId: ULO },
  ];
  const thread = uloReplyThreadState(messages, OP);
  assert.equal(thread.kind, "ready");
  assert.equal(thread.inbound.id, "m2");
  assert.equal(thread.inboundPreview, "Why ugrid not sharing internet");
  assert.deepEqual(thread.unansweredMessageIds, ["m1", "m2"]);
});

test("uloReplyThreadState skips when the latest message is operator outbound", () => {
  const messages = [
    { id: "m1", body: "Withdrawal question", sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
    { id: "m2", body: "We already replied manually", sentAt: "2026-10-15T10:01:00.000Z", senderUserId: OP },
  ];
  const thread = uloReplyThreadState(messages, OP);
  assert.equal(thread.kind, "skip");
  assert.equal(thread.reason, "already_answered");
});

test("outboundAfterInbound detects a newer operator message after the queued inbound", () => {
  const messages = [
    { id: "inbound-old", body: "Need help", sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
    { id: "manual-send", body: "Manual Grok send", sentAt: "2026-10-15T10:00:21.000Z", senderUserId: OP },
  ];
  const outbound = outboundAfterInbound(messages, OP, "inbound-old");
  assert.equal(outbound?.id, "manual-send");
});

test("compactUloReplyRecentMessages returns the last four messages oldest-to-newest with direction and capped body", () => {
  const address = "0x" + "a".repeat(40);
  const messages = [
    { id: "m0", body: "Earlier outbound", sentAt: "2026-10-15T09:00:00.000Z", senderUserId: OP },
    { id: "m1", body: address, sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
    { id: "m2", body: "Above is my Base USDC address", sentAt: "2026-10-15T10:01:00.000Z", senderUserId: ULO },
    { id: "m3", body: "Sir are you there", sentAt: "2026-10-15T10:02:00.000Z", senderUserId: ULO },
    { id: "m4", body: "One more ping", sentAt: "2026-10-15T10:03:00.000Z", senderUserId: ULO },
  ];
  const recent = compactUloReplyRecentMessages(messages, OP);
  assert.equal(recent.length, ULO_REPLY_RECENT_MESSAGE_LIMIT);
  assert.equal(recent[0].direction, "inbound");
  assert.equal(recent[0].body, address);
  assert.equal(recent.at(-1)?.body, "One more ping");
  assert.deepEqual(recent.map(entry => entry.direction), ["inbound", "inbound", "inbound", "inbound"]);
  const longBody = "x".repeat(ULO_REPLY_RECENT_MESSAGE_BODY_CAP + 50);
  const capped = compactUloReplyRecentMessages([
    { id: "long", body: longBody, sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
  ], OP);
  assert.equal(capped[0].body.length, ULO_REPLY_RECENT_MESSAGE_BODY_CAP + 1);
  assert.ok(capped[0].body.endsWith("…"));
});

test("annotateOperatorMessages marks operator sends as isMine for replyContext", () => {
  const ordered = annotateOperatorMessages([
    { id: "a", body: "hi", sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
    { id: "b", body: "reply", sentAt: "2026-10-15T10:01:00.000Z", senderUserId: OP },
  ], OP);
  assert.equal(ordered.at(-1)?.isMine, true);
});
