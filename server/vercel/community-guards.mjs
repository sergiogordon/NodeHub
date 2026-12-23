import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { communityReviewAccess } from "../broadcast-community-access.mjs";
import { COMMUNITY_DELIVERY_ACCEPTED } from "../broadcast-community-delivery.mjs";
import { communityProductionExecutor } from "../community-production-executor.mjs";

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

// Test-only override of the source-controlled release acceptance. Refuses to run
// on Vercel or in production, so it can never open the gate for real traffic.
let acceptedOverride = null;
export function __setCommunityDeliveryAcceptedForTests(value) {
  if (process.env.VERCEL || process.env.NODE_ENV === "production") {
    throw new Error("COMMUNITY_ACCEPTANCE_OVERRIDE_FORBIDDEN");
  }
  acceptedOverride = value === null ? null : value === true;
}

/**
 * Release acceptance + review-tenant controls, the same two controls the BFF
 * enforces on its Community delivery path (server/broadcast-community-delivery.mjs
 * and server/broadcast-community-access.mjs):
 *   - delivery must be accepted: the source-controlled COMMUNITY_DELIVERY_ACCEPTED
 *     (false in production) or an enabled production executor. Env flags alone
 *     never authorize outreach.
 *   - the tenant must be allowed by the review gate: a set
 *     NODEHUB_COMMUNITY_REVIEW_TENANT_ID pins one tenant and never falls back to
 *     global access; otherwise NODEHUB_COMMUNITY_REVIEW=1 is required.
 * Fails closed when the tenant is unknown.
 */
export function communityDeliveryAuthorization(env = process.env, tenantId = null) {
  const executor = communityProductionExecutor(env ?? {});
  const accepted = acceptedOverride ?? (COMMUNITY_DELIVERY_ACCEPTED === true || executor.enabled === true);
  if (!accepted) return { ok: false, state: "delivery_not_accepted", code: "COMMUNITY_DELIVERY_NOT_ACCEPTED" };
  if (typeof tenantId !== "string" || !tenantId) {
    return { ok: false, state: "review_tenant_not_allowed", code: "COMMUNITY_REVIEW_UNAVAILABLE" };
  }
  if (executor.enabled && tenantId !== executor.tenantId) {
    return { ok: false, state: "review_tenant_not_allowed", code: "COMMUNITY_REVIEW_UNAVAILABLE" };
  }
  const access = communityReviewAccess({ ...env, DB: env?.DB ?? (env?.TURSO_DATABASE_URL ? true : undefined) });
  if (!access.allows({ tenantId })) {
    return { ok: false, state: "review_tenant_not_allowed", code: "COMMUNITY_REVIEW_UNAVAILABLE" };
  }
  return { ok: true };
}

/**
 * Dispatch-time gate shared by EVERY Community Manager send path (one-to-one,
 * broadcast chunk, adapted chunk, draft approval, campaign start/resume). It runs
 * on every call, so a retried step re-checks it. Gates: kill switches, release
 * acceptance and the review-tenant control (`tenantId` is required). Community
 * sends are deliberately NOT gated on UNETWORK_LIVE_MESSAGING /
 * UNETWORK_LIVE_MUTATIONS (Serg's decision). The messaging opt-in is re-read
 * separately per send.
 * @returns {{ ok: true } | { ok: false, state: string, code: string }}
 */
export function communityDispatchGate(env = process.env, { tenantId = null } = {}) {
  if (communityKillSwitchActive(env)) {
    return { ok: false, state: "kill_switch", code: "COMMUNITY_KILL_SWITCH" };
  }
  return communityDeliveryAuthorization(env, tenantId);
}

/* ── AI-adapted copy approval ───────────────────────────────────── */

/**
 * Per-recipient AI-adapted campaign copy is generated after campaign confirmation,
 * so the operator never approves the final linted text. Until a review step
 * exists that shows and approves that exact text (and binds a hash of it to the
 * send), adapted dispatch is DISABLED on every path. Flip this only together with
 * that approval flow.
 */
export const ADAPTED_DISPATCH_APPROVAL_IMPLEMENTED = false;
export const ADAPTED_APPROVAL_REQUIRED_CODE = "ADAPTED_COPY_APPROVAL_REQUIRED";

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
