import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

/* ── Draft decisions ────────────────────────────────────────────── */

const DECISION_ACTIONS = new Set(["approve", "edit", "reject", "superseded"]);

/**
 * Normalize a hook payload into `{ action, body, decisionSource, newPayload }`.
 * Routes historically sent `decision`, workflows read `action`; accept either,
 * but ONLY known actions. Anything else returns `null` and callers must NOT send.
 */
export function normalizeDraftDecision(raw) {
  if (!raw || typeof raw !== "object") return null;
  const candidate = typeof raw.action === "string" ? raw.action : raw.decision;
  const action = typeof candidate === "string" ? candidate.trim() : "";
  if (!DECISION_ACTIONS.has(action)) return null;
  return {
    action,
    ...(typeof raw.body === "string" ? { body: raw.body } : {}),
    ...(typeof raw.decisionSource === "string" ? { decisionSource: raw.decisionSource } : {}),
    ...(raw.newPayload ? { newPayload: raw.newPayload } : {}),
  };
}

/* ── Kill switches ──────────────────────────────────────────────── */

/**
 * Community Manager sends are blocked when either kill switch is "1":
 * NODEHUB_COMMUNITY_KILL_SWITCH (this feature) or the existing
 * NODEHUB_GROK_BROADCAST_KILL_SWITCH (global Grok automation).
 */
export function communityKillSwitchActive(env = process.env) {
  return env?.NODEHUB_COMMUNITY_KILL_SWITCH === "1" || env?.NODEHUB_GROK_BROADCAST_KILL_SWITCH === "1";
}

/**
 * Dispatch-time gate shared by EVERY Community Manager send path (one-to-one,
 * broadcast chunk, adapted chunk). It runs on every call, so a retried step
 * re-checks it. Mirrors the existing bff gates: the kill switches plus the
 * live-messaging deployment opt-ins (UNETWORK_LIVE_MESSAGING and
 * UNETWORK_LIVE_MUTATIONS must both be "1"). Fails closed.
 * @returns {{ ok: true } | { ok: false, state: string, code: string }}
 */
export function communityDispatchGate(env = process.env) {
  if (communityKillSwitchActive(env)) {
    return { ok: false, state: "kill_switch", code: "COMMUNITY_KILL_SWITCH" };
  }
  if (env?.UNETWORK_LIVE_MESSAGING !== "1" || env?.UNETWORK_LIVE_MUTATIONS !== "1") {
    return { ok: false, state: "live_messaging_disabled", code: "LIVE_MESSAGING_NOT_ACCEPTED" };
  }
  return { ok: true };
}

/* ── Webhook SSRF protection ────────────────────────────────────── */

function ipv4Octets(ip) {
  const parts = ip.split(".").map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null;
}

function isBlockedIpv4(ip) {
  const o = ipv4Octets(ip);
  if (!o) return true;
  const [a, b] = o;
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isBlockedIpv6(ip) {
  const lower = ip.toLowerCase();
  if (lower === "::" || lower === "::1") return true;
  const mapped = lower.match(/^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (mapped) {
    if (mapped[1]) return isBlockedIpv4(mapped[1]);
    const hi = parseInt(mapped[2], 16);
    const lo = parseInt(mapped[3], 16);
    return isBlockedIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const first = parseInt(lower.split(":")[0] || "0", 16);
  return (
    (first & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (first & 0xffc0) === 0xfe80 || // fe80::/10 link local
    (first & 0xff00) === 0xff00 || // multicast
    first === 0x2001 && lower.startsWith("2001:db8") // documentation
  );
}

export function isBlockedIp(ip) {
  const kind = isIP(ip);
  if (kind === 4) return isBlockedIpv4(ip);
  if (kind === 6) return isBlockedIpv6(ip);
  return true;
}

const BLOCKED_HOST_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home", ".corp", ".intranet"];

/**
 * Validate a webhook URL: https only, no credentials, default/443 port only,
 * no literal private/loopback/link-local/metadata addresses or internal-looking
 * hostnames. Returns `{ ok, url?, reason? }` (synchronous, no DNS).
 */
export function validateWebhookUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? ""));
  } catch {
    return { ok: false, reason: "webhook_url_invalid" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "webhook_url_https_required" };
  if (url.username || url.password) return { ok: false, reason: "webhook_url_credentials_forbidden" };
  if (url.port && url.port !== "443") return { ok: false, reason: "webhook_url_port_forbidden" };
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, reason: "webhook_url_invalid" };
  if (isIP(host)) {
    return isBlockedIp(host) ? { ok: false, reason: "webhook_url_private_address" } : { ok: true, url };
  }
  // Numeric-looking hosts such as "2130706433" or "0x7f.1" are normalized by URL
  // for most forms; reject anything that is not a dotted name with a letter TLD.
  if (!host.includes(".") || /^[\d.x]+$/i.test(host)) return { ok: false, reason: "webhook_url_private_address" };
  if (host === "localhost" || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: "webhook_url_private_address" };
  }
  return { ok: true, url };
}

/**
 * `validateWebhookUrl` plus a DNS check: every resolved address must be public.
 * Fails closed when resolution fails. `lookupImpl` is injectable for tests.
 */
export async function assertSafeWebhookTarget(raw, { lookupImpl = dnsLookup } = {}) {
  const checked = validateWebhookUrl(raw);
  if (!checked.ok) return checked;
  const host = checked.url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return checked;
  let addresses;
  try {
    addresses = await lookupImpl(host, { all: true, verbatim: true });
  } catch {
    return { ok: false, reason: "webhook_url_unresolvable" };
  }
  if (!Array.isArray(addresses) || addresses.length === 0 || addresses.some((a) => isBlockedIp(a.address))) {
    return { ok: false, reason: "webhook_url_private_address" };
  }
  return checked;
}
