/**
 * Envelope encryption for Cloudflare-hosted at-rest data.
 *
 * The Node profile encrypts whole files with `node:crypto`. A Worker must not
 * depend on `node:fs`, and record-level encryption needs a value that cannot be
 * replayed into a different row, so this module is the shared crypto boundary
 * for the D1 adapters:
 *
 *   - WebCrypto only, so one code path runs under workerd and Node.
 *   - AES-256-GCM with a fresh 96-bit IV per record.
 *   - The record identity is authenticated as additional data, so a ciphertext
 *     moved to another row or another field fails to decrypt instead of
 *     silently becoming that row's value.
 *   - Per-purpose keys derived with HKDF, so session tokens and tenant state
 *     never share one key even though one Worker Secret feeds both.
 *
 * Envelopes are `v1.<base64url iv>.<base64url ciphertext||tag>`.
 *
 * Key rotation (`NODEHUB_STORAGE_KEY_NEXT`) adds a second envelope version:
 *
 *   - `v1` envelopes are sealed under keys derived from `NODEHUB_STORAGE_KEY`
 *     with the original HKDF salt. Nothing about them changes.
 *   - `v2` envelopes are sealed under keys derived from
 *     `NODEHUB_STORAGE_KEY_NEXT` with a distinct salt (`nodehub-storage-v2`).
 *
 * Three modes, chosen by which Secrets are set (`storageKeyFromEnv`):
 *
 *   legacy     old key only. The 64-hex string is passed through unchanged, the
 *              stores derive bare v1 keys, and behaviour is exactly as before
 *              rotation existed: v1 is written, v1 is read, v2 is rejected.
 *   rotating   old and new key. A keyring is passed instead: new writes are v2,
 *              v1 stays readable, and the stores' `rekey()` rewrites v1 as v2.
 *   next-only  new key alone (the post-migration host). Reads and writes v2
 *              only; a v1 envelope fails closed with
 *              `STORAGE_V1_KEY_UNAVAILABLE`, because no configured key could
 *              open it and treating it as absent would hide data loss.
 *
 * The record identity (AAD) is identical across versions: rotation changes
 * which key seals a value, never which row it is bound to.
 */

const KEY_PATTERN = /^[a-f0-9]{64}$/i;
const ENVELOPE_VERSION = "v1";
const ENVELOPE_VERSION_NEXT = "v2";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const MAX_AAD_CHARS = 512;
const MAX_PLAINTEXT_BYTES = 64 * 1024;
const HKDF_SALT = new TextEncoder().encode("nodehub-cloudflare-storage-v1");
const HKDF_SALT_NEXT = new TextEncoder().encode("nodehub-storage-v2");
// Brands, so plain data can never be mistaken for key material.
const KEYRING = Symbol("nodehub.storage-keyring");
const DERIVED_KEYRING = Symbol("nodehub.storage-derived-keyring");

export const STORAGE_KEY_INVALID = "STORAGE_KEY_INVALID";
export const STORAGE_KEY_LABEL_INVALID = "STORAGE_KEY_LABEL_INVALID";
export const STORAGE_ENVELOPE_INVALID = "STORAGE_ENVELOPE_INVALID";
export const STORAGE_DECRYPT_FAILED = "STORAGE_DECRYPT_FAILED";
/** A v1 envelope was read where only the new key is configured. Fail closed. */
export const STORAGE_V1_KEY_UNAVAILABLE = "STORAGE_V1_KEY_UNAVAILABLE";
/** The old/new key pair is not a valid rotation (malformed, or the same key twice). */
export const STORAGE_KEY_ROTATION_INVALID = "STORAGE_KEY_ROTATION_INVALID";
/** No usable storage key is configured. The code the BFF has always used. */
export const STORAGE_KEY_REQUIRED = "NODEHUB_STORAGE_KEY_REQUIRED";

function bytesToBase64url(bytes) {
  // Native workerd codecs avoid a JavaScript loop over every encrypted byte.
  // Older Node/V8 runtimes keep the same v1 envelope through the fallback.
  if (typeof bytes.toBase64 === "function") return bytes.toBase64({ alphabet: "base64url", omitPadding: true });
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64urlToBytes(value) {
  if (typeof value !== "string" || value.length === 0 || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error(STORAGE_ENVELOPE_INVALID);
  if (typeof Uint8Array.fromBase64 === "function") {
    try { return Uint8Array.fromBase64(value, { alphabet: "base64url" }); }
    catch { throw new Error(STORAGE_ENVELOPE_INVALID); }
  }
  const padded = value.replaceAll("-", "+").replaceAll("_", "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  let binary;
  try { binary = atob(padded); } catch { throw new Error(STORAGE_ENVELOPE_INVALID); }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function assertAad(aad) {
  if (typeof aad !== "string" || aad.length === 0 || aad.length > MAX_AAD_CHARS) throw new Error(STORAGE_ENVELOPE_INVALID);
  return new TextEncoder().encode(aad);
}

function assertLabel(label) {
  if (typeof label !== "string" || label.length === 0 || label.length > 64) throw new Error(STORAGE_KEY_LABEL_INVALID);
}

function parseHexKey(value) {
  if (typeof value !== "string" || !KEY_PATTERN.test(value)) throw new Error(STORAGE_KEY_INVALID);
  const bytes = new Uint8Array(KEY_BYTES);
  for (let index = 0; index < KEY_BYTES; index += 1) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

function sameBytes(left, right) {
  let difference = 0;
  for (let index = 0; index < KEY_BYTES; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

/**
 * Accept the same 64-hex-character key material the Node profile reads from
 * `*_STORE_KEY`, so one Worker Secret format covers every adapter. A keyring
 * (rotation key material) is already validated and is passed through, so every
 * adapter accepts a rotation through this one validator.
 */
export function parseStorageKey(value) {
  if (isStorageKeyring(value)) return value;
  return parseHexKey(value);
}

/**
 * Build rotation key material from the old (`current`) and new (`next`) 64-hex
 * Secrets. `next` is required; `current` is optional (next-only mode). The same
 * key twice is refused: a "rotation" to the existing key would let an operator
 * believe data had moved to a fresh key when it had not.
 */
export function createStorageKeyring({ current = null, next } = {}) {
  let nextBytes;
  let currentBytes = null;
  try {
    nextBytes = parseHexKey(next);
    if (current !== null && current !== undefined) currentBytes = parseHexKey(current);
  } catch {
    throw new Error(STORAGE_KEY_ROTATION_INVALID);
  }
  if (currentBytes && sameBytes(currentBytes, nextBytes)) throw new Error(STORAGE_KEY_ROTATION_INVALID);
  return Object.freeze({ [KEYRING]: true, v1: currentBytes, v2: nextBytes });
}

export function isStorageKeyring(value) {
  return Boolean(value && typeof value === "object" && value[KEYRING] === true);
}

/** `legacy` | `rotating` | `next-only` for any accepted storage key input. */
export function storageKeyMode(value) {
  if (isStorageKeyring(value)) return value.v1 ? "rotating" : "next-only";
  return "legacy";
}

/**
 * Accept every shape a store may be handed: the 64-hex Secret, the parsed
 * 32-byte key, or a keyring. Anything else is refused with the code
 * `parseStorageKey` uses.
 */
export function resolveStorageKey(value) {
  if (typeof value === "string") return parseHexKey(value);
  if (isStorageKeyring(value)) return value;
  if (value instanceof Uint8Array && value.byteLength === KEY_BYTES) return value;
  throw new Error(STORAGE_KEY_INVALID);
}

/**
 * The one place an environment becomes storage key material.
 *
 *   NODEHUB_STORAGE_KEY only        -> the hex string, unchanged (legacy)
 *   both, distinct                  -> keyring { v1, v2 }        (rotating)
 *   NODEHUB_STORAGE_KEY_NEXT only   -> keyring { v2 }            (next-only)
 *
 * A missing or malformed old key with no new key is reported as before. A
 * malformed new key, a malformed old key next to a new one, or a new key equal
 * to the old one fails closed instead of quietly continuing in legacy mode.
 */
export function storageKeyFromEnv(env = {}) {
  const current = env?.NODEHUB_STORAGE_KEY;
  const next = env?.NODEHUB_STORAGE_KEY_NEXT;
  const currentValid = typeof current === "string" && KEY_PATTERN.test(current);
  if (next === undefined || next === null) {
    if (!currentValid) throw new Error(STORAGE_KEY_REQUIRED);
    return current;
  }
  if (current !== undefined && current !== null && !currentValid) throw new Error(STORAGE_KEY_ROTATION_INVALID);
  return createStorageKeyring({ current: currentValid ? current : null, next });
}

async function deriveBitsFor(rawKey, label, salt) {
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== KEY_BYTES) throw new Error(STORAGE_KEY_INVALID);
  assertLabel(label);
  const material = await crypto.subtle.importKey("raw", rawKey, "HKDF", false, ["deriveBits"]);
  return crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info: new TextEncoder().encode(label) },
    material,
    256,
  );
}

async function deriveAesKey(rawKey, label, salt) {
  const bits = await deriveBitsFor(rawKey, label, salt);
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function isDerivedKeyring(key) {
  return Boolean(key && typeof key === "object" && key[DERIVED_KEYRING] === true);
}

/**
 * Derive a non-extractable AES-GCM key for one purpose. `label` is the domain
 * separator, so two stores fed by the same Secret cannot read each other.
 *
 * Given a keyring, the result is a derived keyring (v1 key under the original
 * salt when the old Secret is present, v2 key under the rotation salt) that
 * `sealString`/`openString` accept in place of a bare key.
 */
export async function deriveStorageKey(rawKey, label) {
  if (isStorageKeyring(rawKey)) {
    assertLabel(label);
    const [v1, v2] = await Promise.all([
      rawKey.v1 ? deriveAesKey(rawKey.v1, label, HKDF_SALT) : null,
      deriveAesKey(rawKey.v2, label, HKDF_SALT_NEXT),
    ]);
    return Object.freeze({ [DERIVED_KEYRING]: true, v1, v2 });
  }
  return deriveAesKey(rawKey, label, HKDF_SALT);
}

/** True when a derived key can both open v1 and seal v2, i.e. a re-key can run. */
export function canRekey(key) {
  return isDerivedKeyring(key) && key.v1 !== null && key.v2 !== null;
}

/**
 * The envelope version of a stored value without opening it: `v1`, `v2`, or
 * `null` for anything else. Used to decide whether a row needs re-keying.
 */
export function envelopeVersion(value) {
  if (typeof value !== "string") return null;
  if (value.startsWith(`${ENVELOPE_VERSION}.`)) return ENVELOPE_VERSION;
  if (value.startsWith(`${ENVELOPE_VERSION_NEXT}.`)) return ENVELOPE_VERSION_NEXT;
  return null;
}

/**
 * Derive a purpose-separated HMAC key for values that must be pseudonymized
 * before they are used as durable keys. The raw input key is never used
 * directly for an HMAC, and the result is non-extractable in both workerd and
 * Node.
 *
 * HMAC outputs are lookup keys (rate-limit subjects, response fingerprints),
 * not envelopes, so they cannot be re-keyed in place. While the old Secret is
 * configured it keeps feeding them, so values computed before and during a
 * rotation keep matching; only next-only mode switches to the new Secret (under
 * the rotation salt), where those short-lived values start over.
 */
export async function deriveHmacKey(rawKey, label) {
  let material = rawKey;
  let salt = HKDF_SALT;
  if (isStorageKeyring(rawKey)) {
    if (rawKey.v1) material = rawKey.v1;
    else { material = rawKey.v2; salt = HKDF_SALT_NEXT; }
  }
  const bits = await deriveBitsFor(material, label, salt);
  return crypto.subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function sealString(key, plaintext, aad) {
  if (typeof plaintext !== "string") throw new Error(STORAGE_ENVELOPE_INVALID);
  const encoded = new TextEncoder().encode(plaintext);
  if (encoded.byteLength > MAX_PLAINTEXT_BYTES) throw new Error(STORAGE_ENVELOPE_INVALID);
  // A keyring always holds the new key, so a rotating or next-only deployment
  // writes v2. A bare key is the legacy path and writes v1 exactly as before.
  const rotating = isDerivedKeyring(key);
  const version = rotating ? ENVELOPE_VERSION_NEXT : ENVELOPE_VERSION;
  const cryptoKey = rotating ? key.v2 : key;
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: assertAad(aad) }, cryptoKey, encoded));
  return `${version}.${bytesToBase64url(iv)}.${bytesToBase64url(ciphertext)}`;
}

export async function openString(key, envelope, aad) {
  if (typeof envelope !== "string") throw new Error(STORAGE_ENVELOPE_INVALID);
  const parts = envelope.split(".");
  if (parts.length !== 3) throw new Error(STORAGE_ENVELOPE_INVALID);
  let cryptoKey = key;
  if (isDerivedKeyring(key)) {
    if (parts[0] === ENVELOPE_VERSION_NEXT) cryptoKey = key.v2;
    else if (parts[0] === ENVELOPE_VERSION) {
      // Next-only mode has no key that could open this. Refuse loudly rather
      // than let a caller mistake an unreadable row for a missing one.
      if (!key.v1) throw new Error(STORAGE_V1_KEY_UNAVAILABLE);
      cryptoKey = key.v1;
    } else throw new Error(STORAGE_ENVELOPE_INVALID);
  } else if (parts[0] !== ENVELOPE_VERSION) throw new Error(STORAGE_ENVELOPE_INVALID);
  const iv = base64urlToBytes(parts[1]);
  if (iv.byteLength !== IV_BYTES) throw new Error(STORAGE_ENVELOPE_INVALID);
  const ciphertext = base64urlToBytes(parts[2]);
  // Validate the additional data before the decrypt attempt so a malformed
  // caller is reported as malformed rather than as a wrong-key failure.
  const additionalData = assertAad(aad);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, cryptoKey, ciphertext);
  } catch {
    // A wrong key, a truncated record, and a ciphertext moved from another row
    // are one indistinguishable failure on purpose.
    throw new Error(STORAGE_DECRYPT_FAILED);
  }
  return new TextDecoder().decode(plaintext);
}

export { ENVELOPE_VERSION, ENVELOPE_VERSION_NEXT };
