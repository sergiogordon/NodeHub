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
 */

const KEY_PATTERN = /^[a-f0-9]{64}$/i;
const ENVELOPE_VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const MAX_AAD_CHARS = 512;
const MAX_PLAINTEXT_BYTES = 64 * 1024;
const HKDF_SALT = new TextEncoder().encode("nodehub-cloudflare-storage-v1");

export const STORAGE_KEY_INVALID = "STORAGE_KEY_INVALID";
export const STORAGE_KEY_LABEL_INVALID = "STORAGE_KEY_LABEL_INVALID";
export const STORAGE_ENVELOPE_INVALID = "STORAGE_ENVELOPE_INVALID";
export const STORAGE_DECRYPT_FAILED = "STORAGE_DECRYPT_FAILED";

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

/**
 * Accept the same 64-hex-character key material the Node profile reads from
 * `*_STORE_KEY`, so one Worker Secret format covers every adapter.
 */
export function parseStorageKey(value) {
  if (typeof value !== "string" || !KEY_PATTERN.test(value)) throw new Error(STORAGE_KEY_INVALID);
  const bytes = new Uint8Array(KEY_BYTES);
  for (let index = 0; index < KEY_BYTES; index += 1) bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  return bytes;
}

/**
 * Derive a non-extractable AES-GCM key for one purpose. `label` is the domain
 * separator, so two stores fed by the same Secret cannot read each other.
 */
export async function deriveStorageKey(rawKey, label) {
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== KEY_BYTES) throw new Error(STORAGE_KEY_INVALID);
  if (typeof label !== "string" || label.length === 0 || label.length > 64) throw new Error(STORAGE_KEY_LABEL_INVALID);
  const material = await crypto.subtle.importKey("raw", rawKey, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: new TextEncoder().encode(label) },
    material,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

/**
 * Derive a purpose-separated HMAC key for values that must be pseudonymized
 * before they are used as durable keys. The raw input key is never used
 * directly for an HMAC, and the result is non-extractable in both workerd and
 * Node.
 */
export async function deriveHmacKey(rawKey, label) {
  if (!(rawKey instanceof Uint8Array) || rawKey.byteLength !== KEY_BYTES) throw new Error(STORAGE_KEY_INVALID);
  if (typeof label !== "string" || label.length === 0 || label.length > 64) throw new Error(STORAGE_KEY_LABEL_INVALID);
  const material = await crypto.subtle.importKey("raw", rawKey, "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: HKDF_SALT, info: new TextEncoder().encode(label) },
    material,
    256,
  );
  return crypto.subtle.importKey("raw", bits, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
}

export async function sealString(key, plaintext, aad) {
  if (typeof plaintext !== "string") throw new Error(STORAGE_ENVELOPE_INVALID);
  const encoded = new TextEncoder().encode(plaintext);
  if (encoded.byteLength > MAX_PLAINTEXT_BYTES) throw new Error(STORAGE_ENVELOPE_INVALID);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: assertAad(aad) }, key, encoded));
  return `${ENVELOPE_VERSION}.${bytesToBase64url(iv)}.${bytesToBase64url(ciphertext)}`;
}

export async function openString(key, envelope, aad) {
  if (typeof envelope !== "string") throw new Error(STORAGE_ENVELOPE_INVALID);
  const parts = envelope.split(".");
  if (parts.length !== 3 || parts[0] !== ENVELOPE_VERSION) throw new Error(STORAGE_ENVELOPE_INVALID);
  const iv = base64urlToBytes(parts[1]);
  if (iv.byteLength !== IV_BYTES) throw new Error(STORAGE_ENVELOPE_INVALID);
  const ciphertext = base64urlToBytes(parts[2]);
  // Validate the additional data before the decrypt attempt so a malformed
  // caller is reported as malformed rather than as a wrong-key failure.
  const additionalData = assertAad(aad);
  let plaintext;
  try {
    plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData }, key, ciphertext);
  } catch {
    // A wrong key, a truncated record, and a ciphertext moved from another row
    // are one indistinguishable failure on purpose.
    throw new Error(STORAGE_DECRYPT_FAILED);
  }
  return new TextDecoder().decode(plaintext);
}

export { ENVELOPE_VERSION };
