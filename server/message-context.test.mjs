import assert from "node:assert/strict";
import test from "node:test";
import { messageTime, orderMessages, replyContext } from "./message-context.mjs";

test("ordering preserves nanoseconds and equivalent timezone timestamps without mutating input", () => {
  const later = { id: "a", sentAt: "2026-10-01T10:00:00.000000002Z", isMine: true };
  const earlier = { id: "z", sentAt: "2026-10-01T11:00:00.000000001+01:00", isMine: false };
  const messages = [later, earlier];
  assert.deepEqual(orderMessages(messages), [earlier, later]);
  assert.deepEqual(messages, [later, earlier]);
  assert.equal(messageTime(later) - messageTime(earlier), 1n);
  assert.equal(replyContext(messages).latest, later);
});

test("precision beyond the supported ordering contract and invalid dates fail closed", () => {
  for (const sentAt of ["invalid", "2026-10-01T10:00:00.0000000001Z"]) {
    assert.throws(() => messageTime({ sentAt }), /MESSAGING_MESSAGE_TIME_INVALID/);
    assert.throws(() => orderMessages([{ id: "only-message", sentAt }]), /MESSAGING_MESSAGE_TIME_INVALID/);
  }
});
