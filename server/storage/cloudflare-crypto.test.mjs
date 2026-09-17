import test from "node:test";
import assert from "node:assert/strict";
import { STORAGE_DECRYPT_FAILED, STORAGE_ENVELOPE_INVALID, STORAGE_KEY_INVALID, deriveStorageKey, openString, parseStorageKey, sealString } from "./cloudflare-crypto.mjs";
import { createStorageRegistry } from "./contract.mjs";

const KEY = "a1".repeat(32);
const AAD = "nodehub.v1|session|abc|access_token";

test("a sealed value round trips and is bound to its record identity", async () => {
  const key = await deriveStorageKey(parseStorageKey(KEY), "session-access-token");
  const envelope = await sealString(key, "provider-access-token", AAD);

  assert.notEqual(envelope, "provider-access-token");
  assert.equal(await openString(key, envelope, AAD), "provider-access-token");

  // Moving the ciphertext to another row or the other token column must fail
  // rather than producing a value that looks like that record's own.
  await assert.rejects(openString(key, envelope, "nodehub.v1|session|def|access_token"), new RegExp(STORAGE_DECRYPT_FAILED));
  await assert.rejects(openString(key, envelope, "nodehub.v1|session|abc|refresh_token"), new RegExp(STORAGE_DECRYPT_FAILED));
});

test("a key derived for another purpose cannot open the envelope", async () => {
  const access = await deriveStorageKey(parseStorageKey(KEY), "session-access-token");
  const other = await deriveStorageKey(parseStorageKey(KEY), "session-refresh-token");
  const envelope = await sealString(access, "secret", AAD);

  await assert.rejects(openString(other, envelope, AAD), new RegExp(STORAGE_DECRYPT_FAILED));
});

test("each seal uses a fresh IV", async () => {
  const key = await deriveStorageKey(parseStorageKey(KEY), "session-access-token");
  const first = await sealString(key, "same-plaintext", AAD);
  const second = await sealString(key, "same-plaintext", AAD);

  assert.notEqual(first, second);
  assert.equal(await openString(key, first, AAD), "same-plaintext");
  assert.equal(await openString(key, second, AAD), "same-plaintext");
});

test("malformed envelopes and keys are rejected", async () => {
  const key = await deriveStorageKey(parseStorageKey(KEY), "session-access-token");
  const envelope = await sealString(key, "secret", AAD);
  const [version, iv, ciphertext] = envelope.split(".");

  await assert.rejects(openString(key, `v2.${iv}.${ciphertext}`, AAD), new RegExp(STORAGE_ENVELOPE_INVALID));
  await assert.rejects(openString(key, `${version}.${iv}`, AAD), new RegExp(STORAGE_ENVELOPE_INVALID));
  await assert.rejects(openString(key, `${version}.${iv}.${ciphertext.slice(0, -4)}`, AAD), new RegExp(STORAGE_DECRYPT_FAILED));
  await assert.rejects(openString(key, null, AAD), new RegExp(STORAGE_ENVELOPE_INVALID));
  await assert.rejects(openString(key, envelope, ""), new RegExp(STORAGE_ENVELOPE_INVALID));

  assert.throws(() => parseStorageKey("not-a-key"), new RegExp(STORAGE_KEY_INVALID));
  assert.throws(() => parseStorageKey("a".repeat(63)), new RegExp(STORAGE_KEY_INVALID));
  assert.throws(() => parseStorageKey(undefined), new RegExp(STORAGE_KEY_INVALID));
  await assert.rejects(deriveStorageKey(new Uint8Array(31), "label"), new RegExp(STORAGE_KEY_INVALID));
  await assert.rejects(deriveStorageKey(parseStorageKey(KEY), ""), /STORAGE_KEY_LABEL_INVALID/);
});

test("the registry hydrates once per isolate and flushes in registration order", async () => {
  const calls = [];
  const adapter = (name) => ({
    async hydrate() { calls.push(`${name}:hydrate`); },
    async flush() { calls.push(`${name}:flush`); },
  });
  const registry = createStorageRegistry([adapter("session"), adapter("earning")]);

  await Promise.all([registry.hydrate(), registry.hydrate()]);
  assert.deepEqual(calls, ["session:hydrate", "earning:hydrate"]);

  await registry.flush();
  assert.deepEqual(calls, ["session:hydrate", "earning:hydrate", "session:flush", "earning:flush"]);
});

test("the registry tolerates synchronous adapters that have no lifecycle calls", async () => {
  const registry = createStorageRegistry([{ challenges: new Map(), sessions: new Map(), persist() {} }, null, undefined]);

  await registry.hydrate();
  await registry.flush();
  assert.equal(registry.adapters.length, 1);
});

test("a failed flush surfaces instead of confirming state the database lacks", async () => {
  const registry = createStorageRegistry([{ async flush() { throw new Error("SESSION_STORAGE_UNAVAILABLE"); } }]);

  await assert.rejects(registry.flush(), /SESSION_STORAGE_UNAVAILABLE/);
});
