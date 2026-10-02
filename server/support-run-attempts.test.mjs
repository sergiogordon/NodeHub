import test from "node:test";
import assert from "node:assert/strict";
import { createSupportRunAttempts } from "../src/lib/support-run-attempts.ts";

const selection = { identity: "synthetic-owner", licenseId: "synthetic-license", conversationRef: "threadref-one", latestMessageId: "latest-one" };
const storage = () => { const rows = new Map(); return { rows, getItem: key => rows.get(key) ?? null, setItem: (key, value) => rows.set(key, value), removeItem: key => rows.delete(key) }; };

test("uncertain support attempts survive reload and navigation without storing identifiers or customer text", async () => {
  const state = storage(); const first = createSupportRunAttempts(() => state); const key = await first.reserve(selection);
  const restarted = createSupportRunAttempts(() => state);
  assert.equal(await restarted.reserve(selection), key);
  assert.equal(await restarted.reserve({ latestMessageId: selection.latestMessageId, conversationRef: selection.conversationRef, licenseId: selection.licenseId, identity: selection.identity }), key);
  assert.doesNotMatch(JSON.stringify([...state.rows]), /synthetic-owner|synthetic-license|threadref-one|latest-one/);
  const different = await restarted.reserve({ ...selection, latestMessageId: "latest-two" }); assert.notEqual(different, key);
  assert.notEqual(await restarted.reserve({ ...selection, identity: "other-owner" }), key);
  assert.notEqual(await restarted.reserve({ ...selection, conversationRef: "other-thread" }), key);
  await restarted.complete(selection, "not-the-current-key"); assert.equal(await restarted.reserve(selection), key);
  await restarted.complete(selection, key); assert.notEqual(await restarted.reserve(selection), key, "only a terminal result permits an explicit fresh run");
});

test("blocked browser storage keeps navigation recovery in bounded memory and never auto-evicts uncertain runs", async () => {
  const cache = createSupportRunAttempts(() => { throw new Error("storage denied"); }); const key = await cache.reserve(selection);
  assert.equal(await cache.reserve(selection), key);
  for (let index = 1; index < 100; index++) await cache.reserve({ ...selection, latestMessageId: `message-${index}` });
  await assert.rejects(cache.reserve({ ...selection, latestMessageId: "capacity" }), /SUPPORT_RUN_RECOVERY_LIMIT/);
  assert.equal(await cache.reserve(selection), key);
});

test("malformed saved request keys are not forwarded to the server", async () => {
  const state = storage(); const cache = createSupportRunAttempts(() => state); await cache.reserve(selection);
  const scope = [...state.rows.keys()][0]; state.rows.set(scope, "untrusted credential-like value");
  const fresh = await createSupportRunAttempts(() => state).reserve(selection); assert.match(fresh, /^[a-f0-9-]{36}$/);
});
