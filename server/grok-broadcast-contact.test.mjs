import assert from "node:assert/strict";
import test from "node:test";
import { createGrokBroadcastContactCallback } from "./bff.mjs";

test("Grok dispatch records a community contact only for a current target with a verified ULO identity", async () => {
  const session = { tenantId: "tenant-a" };
  const target = { licenseId: "license-a", eligibility: { uloUserId: "ulo-a" } };
  const calls = [];
  const callback = createGrokBroadcastContactCallback({
    enabled: true,
    communityAccess: { allows: value => value === session },
    broadcastCommunity: { recordContact: async (...args) => calls.push(args) },
    readOwnedMessagingTarget: async (actualSession, selection) => {
      assert.equal(actualSession, session);
      assert.deepEqual(selection, { licenseId: "license-a" });
      return target;
    },
  });
  await callback(session, { licenseId: "license-a" });
  assert.deepEqual(calls, [[session, target]]);
});

test("Grok dispatch skips contact persistence when the target has no usable ULO identity", async () => {
  const session = { tenantId: "tenant-a" };
  let contactWrites = 0;
  const callback = createGrokBroadcastContactCallback({
    enabled: true,
    communityAccess: { allows: () => true },
    broadcastCommunity: { recordContact: async () => { contactWrites += 1; } },
    readOwnedMessagingTarget: async () => ({ licenseId: "license-a", eligibility: { uloUserId: null } }),
  });
  await callback(session, { licenseId: "license-a" });
  assert.equal(contactWrites, 0);
});

test("Grok dispatch contact callback stays absent when community review is disabled", async () => {
  const callback = createGrokBroadcastContactCallback({
    enabled: false,
    communityAccess: { allows: () => true },
    broadcastCommunity: { recordContact: async () => assert.fail("disabled callback must not write") },
    readOwnedMessagingTarget: async () => assert.fail("disabled callback must not read provider data"),
  });
  assert.equal(callback, undefined);
});

test("hosted Grok delivery retains its pre-dispatch contact without looking up a replacement recipient", () => {
  const callback = createGrokBroadcastContactCallback({
    enabled: true,
    contactReservedBeforeDispatch: true,
    communityAccess: { allows: () => true },
    broadcastCommunity: { recordContact: async () => assert.fail("the original contact is already reserved") },
    readOwnedMessagingTarget: async () => assert.fail("a new lookup could resolve a replacement ULO"),
  });
  assert.equal(callback, undefined);
});
