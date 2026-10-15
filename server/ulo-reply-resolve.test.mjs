import assert from "node:assert/strict";
import test from "node:test";
import { abbreviateLicenseIdentifier, matchMessagingConversationQuery, parseComposeTarget } from "./ulo-reply-resolve.mjs";
import { ProviderError } from "./provider-http.mjs";

const ROWS = [
  {
    id: "conv-aa",
    licenseId: "0x731234567890abcdef0000000000000000000000F8E",
    licenseAlias: "Alpha Node",
    unoUserId: "subject-1",
    unreadCount: 1,
    isArchived: false,
  },
  {
    id: "conv-zz",
    licenseId: "license-zzzz-58F6",
    licenseAlias: "L-58F6",
    unoUserId: "subject-1",
    unreadCount: 0,
    isArchived: false,
  },
];

test("abbreviateLicenseIdentifier matches UI license display", () => {
  assert.equal(abbreviateLicenseIdentifier("0x731234567890abcdef0000000000000000000000F8E"), "0x73…0F8E");
});

test("matchMessagingConversationQuery resolves wallet mask and license shorthand", () => {
  const wallet = matchMessagingConversationQuery("0x73…0F8E", ROWS, { subjectId: "subject-1" });
  assert.equal(wallet.conversationId, "conv-aa");
  const license = matchMessagingConversationQuery("L-58F6", ROWS, { subjectId: "subject-1" });
  assert.equal(license.licenseId, "license-zzzz-58F6");
  const abbreviated = matchMessagingConversationQuery("0x73…0F8E", ROWS, { subjectId: "subject-1" });
  assert.equal(abbreviated.licenseId, ROWS[0].licenseId);
});

test("parseComposeTarget requires exactly one selector", () => {
  assert.deepEqual(parseComposeTarget({ conversationId: "conv-1", body: "hi" }), { conversationId: "conv-1", licenseId: null, licenseAlias: null });
  assert.throws(() => parseComposeTarget({ conversationId: "a", licenseId: "b", body: "hi" }), (error) => error instanceof ProviderError && error.code === "ULO_REPLY_TARGET_INVALID");
});
