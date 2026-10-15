import assert from "node:assert/strict";
import test from "node:test";
import { annotateOperatorMessages, outboundAfterInbound, uloReplyThreadState } from "./ulo-reply-thread.mjs";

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

test("annotateOperatorMessages marks operator sends as isMine for replyContext", () => {
  const ordered = annotateOperatorMessages([
    { id: "a", body: "hi", sentAt: "2026-10-15T10:00:00.000Z", senderUserId: ULO },
    { id: "b", body: "reply", sentAt: "2026-10-15T10:01:00.000Z", senderUserId: OP },
  ], OP);
  assert.equal(ordered.at(-1)?.isMine, true);
});
