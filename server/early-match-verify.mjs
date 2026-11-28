import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { ProviderError } from "./provider-http.mjs";

export const EARLY_MATCH_VERIFY_ROUTE = "/api/integrations/ccv/early-match/verify";
export const INTEGRATION_TOKENS_ROUTE = "/api/settings/integration-tokens";
export const INTEGRATION_TOKENS_REVOKE_ROUTE = "/api/settings/integration-tokens/revoke";

/** 5 UP. 1 UP = 1,000,000 micro-UP. Eligibility is this one license, ULO perspective. */
export const EARLY_MATCH_THRESHOLD_MICROS = 5_000_000n;
export const EARLY_MATCH_EVIDENCE_BASIS = "current_split_estimate";
/**
 * Owner-session `rewards_get_allocations` rows of type `license_owner` are the
 * UNO incentive. ULO micros = those lease-scoped micros × current ULO share /
 * current UNO share, rounded to the nearest micro with ties away from zero.
 * This is the same ratio as `deriveUloMicros` in src/lib/license-share.ts.
 */
export const EARLY_MATCH_EARNINGS_FORMULA = "uloMicros = roundHalfAwayFromZero(leaseScopedLicenseOwnerMicros * uloPercentage / unoPercentage)";

const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const CLAIM_ID = /^[A-Za-z0-9_-]{1,80}$/;
const EXACT_LICENSE_ID = /^[A-Za-z0-9_-]{8,128}$/;
const TOKEN_TEXT = /^nhi_[A-Za-z0-9_-]{43}$/;
const LABEL_TEXT = /^[\p{L}\p{N}][\p{L}\p{N} .,'()_-]{0,59}$/u;
const MAX_CLAIMS = 8;
const MAX_ACTIVE_TOKENS = 5;
// The provider rejects page sizes above its 100-row cap with HTTP 400.
// Probing 1000, 500, and 250 is the three `licenses_get_licenses` failures
// that preceded every slow verify. Refresh pages stay on this size, and skip
// stays a multiple of it.
const LIST_PAGE_SIZE = 100;
const REFRESH_PAGE_BUDGET = 60;
const REFRESH_LESSEE_LOOKUPS = 80;
const SNAPSHOT_MAX_AGE_MS = 45 * 60 * 1000;
const REQUEST_LESSEE_LOOKUPS = 8;
const ALLOCATION_PAGE_SIZE = 500;
const ALLOCATION_MAX_PAGES = 24;
const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

const windows = new Map();

function failure(code, status) {
  return new ProviderError(code, status);
}

export function hashIntegrationToken(token) {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function parseMicros(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value !== "string" || !/^-?\d{1,128}$/.test(value)) return null;
  return BigInt(value);
}

function validShare(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100;
}

function decimalShare(value) {
  const [coefficient, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = coefficient.split(".");
  const scale = fraction.length - Number(exponent);
  if (!/^-?\d+$/.test(whole + fraction) || !Number.isSafeInteger(scale)) return null;
  return { units: BigInt(whole + fraction), scale };
}

/** Same ratio and rounding as src/lib/license-share.ts `deriveUloMicros`. */
export function estimateUloMicros(unoValue, distribution) {
  const unoMicros = parseMicros(unoValue);
  if (unoMicros === null || !distribution || !validShare(distribution.unoPercentage) || !validShare(distribution.uloPercentage)) return null;
  if (distribution.unoPercentage <= 0 || distribution.unoPercentage + distribution.uloPercentage !== 100) return null;
  const uno = decimalShare(distribution.unoPercentage);
  const ulo = decimalShare(distribution.uloPercentage);
  if (!uno || !ulo) return null;
  const scale = Math.max(uno.scale, ulo.scale);
  const numerator = unoMicros * ulo.units * 10n ** BigInt(scale - ulo.scale);
  const denominator = uno.units * 10n ** BigInt(scale - uno.scale);
  if (denominator === 0n) return null;
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  return sign * ((absolute + denominator / 2n) / denominator);
}

function shareBps(percentage) {
  if (!validShare(percentage)) return null;
  const text = String(percentage);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole + fraction.padEnd(2, "0"));
}

function visibleParts(value) {
  if (typeof value !== "string") return null;
  const match = /^([A-Za-z0-9]{4,16})(?:\.{3}|\u2026)([A-Za-z0-9]{4,8})$/.exec(value.trim());
  if (!match) return null;
  return { prefix: match[1].toLowerCase(), suffix: match[2].toLowerCase() };
}

function matchesVisible(licenseId, parts) {
  const id = licenseId.toLowerCase();
  return id.startsWith(parts.prefix) && id.endsWith(parts.suffix) && id.length > parts.prefix.length + parts.suffix.length;
}

function text(value) {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function holdsCurrentLease(row) {
  if (!row || row.isLeased === false) return false;
  return Boolean(text(row.leaseId) || row.isLeased === true);
}

function resolvedLeaseId(row, lease, audience) {
  const fromRow = text(row?.leaseId);
  if (fromRow) return fromRow;
  const fromLease = text(lease?.leaseCode);
  if (fromLease) return fromLease;
  if (!Array.isArray(audience) || !text(row?.id)) return null;
  const ids = [...new Set(audience.filter(candidate => candidate?.licenseId === row.id && text(candidate.leaseId)).map(candidate => candidate.leaseId))];
  return ids.length === 1 ? ids[0] : null;
}

function sameWallet(left, right) {
  return typeof left === "string" && typeof right === "string" && left.toLowerCase() === right.toLowerCase();
}

function licenseUrl(origin, licenseId) {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password || url.search) return null;
    url.pathname = "/";
    url.hash = `#/licenses?license=${encodeURIComponent(licenseId)}`;
    return url.toString();
  } catch {
    return null;
  }
}

function reasonResult(claimId, state, reasonCode, extra = {}) {
  return { claimId, state, reasonCode, reasonCodes: [reasonCode], ...extra };
}

function consumeRate(tokenHash, nowMs) {
  const current = windows.get(tokenHash) ?? [];
  const fresh = current.filter(stamp => nowMs - stamp < RATE_WINDOW_MS);
  if (fresh.length >= RATE_LIMIT) {
    windows.set(tokenHash, fresh);
    throw failure("INTEGRATION_RATE_LIMITED", 429);
  }
  fresh.push(nowMs);
  windows.set(tokenHash, fresh);
  if (windows.size > 5000) {
    for (const [key, stamps] of windows) if (stamps.every(stamp => nowMs - stamp >= RATE_WINDOW_MS)) windows.delete(key);
  }
}

function parseVerifyBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
  if (body.version !== 2 || !ACCOUNT_ID.test(body.accountId ?? "")) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
  if (!Array.isArray(body.claims) || body.claims.length < 1 || body.claims.length > MAX_CLAIMS) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
  const claims = body.claims.map(claim => {
    if (!claim || typeof claim !== "object" || Array.isArray(claim) || !CLAIM_ID.test(claim.claimId ?? "")) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
    const licenseId = claim.licenseId == null || claim.licenseId === "" ? null : claim.licenseId;
    const visibleIdentifier = claim.visibleIdentifier == null || claim.visibleIdentifier === "" ? null : claim.visibleIdentifier;
    if (licenseId !== null && (typeof licenseId !== "string" || !EXACT_LICENSE_ID.test(licenseId))) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
    if (visibleIdentifier !== null && (typeof visibleIdentifier !== "string" || visibleIdentifier.length > 80)) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
    if (licenseId === null && visibleIdentifier === null) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
    return { claimId: claim.claimId, licenseId, visibleIdentifier };
  });
  if (new Set(claims.map(claim => claim.claimId)).size !== claims.length) throw failure("EARLY_MATCH_REQUEST_INVALID", 400);
  return { accountId: body.accountId, claims };
}

function normalizeLabel(label) {
  if (typeof label !== "string") throw failure("INTEGRATION_TOKEN_LABEL_INVALID", 400);
  const trimmed = label.trim();
  if (!LABEL_TEXT.test(trimmed)) throw failure("INTEGRATION_TOKEN_LABEL_INVALID", 400);
  return trimmed;
}

function bearerToken(header) {
  if (typeof header !== "string") return null;
  const match = /^Bearer ([A-Za-z0-9_-]{16,128})$/.exec(header);
  return match ? match[1] : null;
}

async function readListPage(read, session, offset, pageSize) {
  return read(session, "licenses.list", { source: "licenses.list", offset, pageSize });
}

function appendLicenseRows(rows, seen, batch) {
  if (!Array.isArray(batch)) return false;
  for (const row of batch) {
    if (row?.id && seen.has(row.id)) return false;
    if (row?.id) seen.add(row.id);
    rows.push(row);
  }
  return true;
}

/**
 * Read aligned 100-row license pages. `startOffset` resumes a snapshot build.
 * A short page followed by an empty aligned page is the end of the wallet.
 */
async function readInventory(read, session, { startOffset = 0, maxPages = REFRESH_PAGE_BUDGET } = {}) {
  const rows = [];
  const seen = new Set();
  const pageSize = LIST_PAGE_SIZE;
  let offset = startOffset;
  if (offset % pageSize !== 0) return { rows, complete: false, nextOffset: offset, pageSize };
  for (let page = 0; page < maxPages; page += 1) {
    let batch;
    try {
      batch = await readListPage(read, session, offset, pageSize);
    } catch {
      return { rows, complete: false, nextOffset: offset, pageSize };
    }
    if (!Array.isArray(batch) || batch.length > pageSize || !appendLicenseRows(rows, seen, batch)) {
      return { rows, complete: false, nextOffset: offset, pageSize };
    }
    if (batch.length < pageSize) {
      const tailOffset = offset + pageSize;
      let tail;
      try {
        tail = await readListPage(read, session, tailOffset, pageSize);
      } catch {
        return { rows, complete: false, nextOffset: offset, pageSize };
      }
      if (!Array.isArray(tail)) return { rows, complete: false, nextOffset: offset, pageSize };
      if (tail.length === 0) return { rows, complete: true, nextOffset: offset + batch.length, pageSize };
      if (!appendLicenseRows(rows, seen, tail)) return { rows, complete: false, nextOffset: tailOffset, pageSize };
      if (tail.length < pageSize) return { rows, complete: true, nextOffset: tailOffset + tail.length, pageSize };
      return { rows, complete: false, nextOffset: tailOffset + pageSize, pageSize };
    }
    offset += pageSize;
  }
  return { rows, complete: false, nextOffset: offset, pageSize };
}

async function readAllocations(read, session, licenseId, leaseId) {
  let uno = 0n;
  const seen = new Set();
  let earningsThroughAt = null;
  let pendingExcluded = false;
  for (let page = 0; page < ALLOCATION_MAX_PAGES; page += 1) {
    const offset = page * ALLOCATION_PAGE_SIZE;
    const batch = await read(session, "rewards.allocations", { source: "rewards.allocations", offset, pageSize: ALLOCATION_PAGE_SIZE }, { licenseId });
    if (!Array.isArray(batch) || batch.length > ALLOCATION_PAGE_SIZE) return { complete: false };
    for (const row of batch) {
      if (typeof row?.id !== "string" || seen.has(row.id)) return { complete: false };
      seen.add(row.id);
      if (row.licenseId !== licenseId) return { complete: false };
      if (row.type !== "license_owner") continue;
      if (typeof row.licenseLeaseId !== "string" || row.licenseLeaseId.length === 0) return { complete: false, reasonCode: "ALLOCATION_LEASE_UNSCOPED" };
      if (row.licenseLeaseId !== leaseId) continue;
      if (!row.completedAt) {
        pendingExcluded = true;
        continue;
      }
      const amount = parseMicros(row.amountMicros);
      if (amount === null) return { complete: false };
      uno += amount;
      if (!earningsThroughAt || row.completedAt > earningsThroughAt) earningsThroughAt = row.completedAt;
    }
    if (batch.length < ALLOCATION_PAGE_SIZE) {
      const tail = await read(session, "rewards.allocations", { source: "rewards.allocations", offset: offset + batch.length, pageSize: ALLOCATION_PAGE_SIZE }, { licenseId });
      if (!Array.isArray(tail) || tail.length !== 0) return { complete: false };
      return { complete: true, unoMicros: uno, earningsThroughAt, pendingExcluded };
    }
  }
  return { complete: false };
}

const LESSEE_LOOKUP_LIMIT = 80;

function rowLessee(row) {
  return text(row?.leaseUserId) || text(row?.lease_user_id) || null;
}

function audienceEntries(audience) {
  const entries = new Map();
  if (!Array.isArray(audience)) return entries;
  for (const row of audience) {
    if (!text(row?.licenseId) || !text(row?.uloUserId)) continue;
    const bucket = entries.get(row.licenseId) ?? [];
    bucket.push({ leaseId: text(row.leaseId), uloUserId: row.uloUserId });
    entries.set(row.licenseId, bucket);
  }
  return entries;
}

function uniqueUser(bucket) {
  if (!bucket?.length) return null;
  const users = [...new Set(bucket.map(entry => entry.uloUserId).filter(Boolean))];
  return users.length === 1 ? users[0] : null;
}

function lesseeByLicense(audience) {
  const users = new Map();
  for (const [licenseId, bucket] of audienceEntries(audience)) {
    const user = uniqueUser(bucket);
    if (user) users.set(licenseId, user);
    else users.set(licenseId, null);
  }
  return users;
}

function identityLeaseSet(identities) {
  if (!Array.isArray(identities)) return null;
  const leased = new Set();
  for (const row of identities) if (text(row?.id) && row.isLeased === true) leased.add(row.id);
  return leased;
}

function rowsByLicense(rows) {
  const byId = new Map();
  for (const row of rows) if (text(row?.id) && !byId.has(row.id)) byId.set(row.id, row);
  return byId;
}

function lesseeForLicense(licenseId, byId, known, extra) {
  const fromRow = rowLessee(byId.get(licenseId));
  if (fromRow) return fromRow;
  const filled = extra?.get(licenseId);
  if (typeof filled === "string" && filled) return filled;
  const fromAudience = known.has(licenseId) ? known.get(licenseId) : undefined;
  return typeof fromAudience === "string" ? fromAudience : null;
}

async function attributeLessees(read, session, ids, byId, audience, { limit = LESSEE_LOOKUP_LIMIT, includeConversations = true } = {}) {
  const extra = new Map();
  const entries = audienceEntries(audience);
  const pending = ids.filter(id => !rowLessee(byId.get(id)) && !uniqueUser(entries.get(id)));
  if (pending.length === 0 || limit <= 0) return extra;
  if (includeConversations) {
    try {
    const conversationRows = await read(session, "messaging.conversations");
    if (Array.isArray(conversationRows)) {
      const grouped = new Map();
      for (const row of conversationRows) {
        if (!text(row?.licenseId) || !text(row?.uloUserId)) continue;
        const bucket = grouped.get(row.licenseId) ?? [];
        bucket.push({ uloUserId: row.uloUserId });
        grouped.set(row.licenseId, bucket);
      }
      for (const id of pending) {
        const user = uniqueUser(grouped.get(id));
        if (user) extra.set(id, user);
      }
    }
    } catch (error) {
      if (error?.status === 401) throw error;
    }
  }
  let used = 0;
  for (const id of pending) {
    if (extra.has(id) || used >= limit) continue;
    const bucket = entries.get(id) ?? [];
    const leaseIds = [...new Set(bucket.map(entry => entry.leaseId).filter(Boolean))];
    if (leaseIds.length > 1) {
      used += 1;
      try {
        const details = await read(session, "lease.id-by-license", undefined, { licenseId: id });
        const matched = bucket.filter(entry => entry.leaseId && entry.leaseId === text(details?.leaseCode));
        const user = uniqueUser(matched);
        if (user) {
          extra.set(id, user);
          continue;
        }
      } catch (error) {
        if (error?.status === 401) throw error;
      }
    }
    if (used >= limit) break;
    used += 1;
    try {
      const eligibility = await read(session, "messaging.eligibility", undefined, { licenseId: id, role: "uno" });
      const user = Array.isArray(eligibility) ? uniqueUser(eligibility.map(row => ({ uloUserId: text(row?.uloUserId) })).filter(row => row.uloUserId)) : null;
      if (user) extra.set(id, user);
    } catch (error) {
      if (error?.status === 401) throw error;
    }
  }
  return extra;
}

function countOperatorLicenses(rows, complete, leaseUserId, audience, identities, extra) {
  const known = lesseeByLicense(audience);
  const byId = rowsByLicense(rows);
  const leasedIds = identityLeaseSet(identities);
  const ids = leasedIds
    ? [...leasedIds]
    : [...byId.keys()].filter(id => holdsCurrentLease(byId.get(id)));
  const seen = new Set();
  let identified = 0;
  let anonymous = 0;
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const user = lesseeForLicense(id, byId, known, extra);
    if (!user) anonymous += 1;
    else if (user === leaseUserId) identified += 1;
  }
  const audienceCount = Array.isArray(audience)
    ? new Set(audience.filter(row => row?.uloUserId === leaseUserId && text(row.licenseId)).map(row => row.licenseId)).size
    : null;
  if (leasedIds == null && !complete) {
    const lower = Math.max(identified, audienceCount ?? 0);
    if (lower > 1) return { state: "at_least", count: lower, scope: "tenant_wallet", binding: "lease_user_id" };
    return { state: "undetermined", count: null, scope: "tenant_wallet", binding: "lease_user_id" };
  }
  if (anonymous > 0) {
    if (identified > 1) return { state: "at_least", count: identified, scope: "tenant_wallet", binding: "lease_user_id" };
    return { state: "undetermined", count: null, scope: "tenant_wallet", binding: "lease_user_id" };
  }
  return { state: "determined", count: identified, scope: "tenant_wallet", binding: "lease_user_id" };
}

function claimantBinding(operatorLicenses) {
  if ((operatorLicenses.state === "determined" || operatorLicenses.state === "at_least") && operatorLicenses.count > 1) return "multiple";
  if (operatorLicenses.state === "determined" && operatorLicenses.count === 1) return "bound";
  return "unresolved";
}

function splitFrom(lease, row) {
  const fromLease = typeof lease?.sharePercentage === "number" ? lease.sharePercentage : null;
  const fromRow = typeof row?.leaseSharePercentage === "number" ? row.leaseSharePercentage : null;
  const unoPercentage = fromLease ?? fromRow;
  if (!validShare(unoPercentage)) return null;
  const distribution = { unoPercentage, uloPercentage: 100 - unoPercentage, source: fromLease != null ? "active-lease" : "license-row" };
  const unoShareBps = shareBps(distribution.unoPercentage);
  const uloShareBps = shareBps(distribution.uloPercentage);
  if (unoShareBps == null || uloShareBps == null || unoShareBps + uloShareBps !== 10_000) return null;
  return { ...distribution, unoShareBps, uloShareBps, recordedOn: fromLease != null ? "lease" : "license" };
}

function incompleteAmount() {
  return {
    valueMicros: null,
    unoOwnerAllocationMicros: null,
    perspective: "ulo",
    evidenceBasis: EARLY_MATCH_EVIDENCE_BASIS,
    sourceMethod: "rewards_get_allocations",
    formula: EARLY_MATCH_EARNINGS_FORMULA,
    coverage: "incomplete",
    completeness: "incomplete",
    thresholdUp: 5,
    thresholdMet: null,
    pendingExcluded: null,
  };
}

export function projectEarlyMatchClaim({ claim, resolution, operatorLicenses, lease, leaseId = null, allocation, observedAt, origin }) {
  if (!resolution?.row) {
    const reasonCode = resolution?.reasonCode ?? "LICENSE_UNRESOLVED";
    return {
      claimId: claim.claimId,
      state: "incomplete",
      reasonCode,
      reasonCodes: [reasonCode],
      license: {
        canonicalId: null,
        matchMethod: resolution?.matchMethod ?? "unresolved",
        ownershipCheck: "unconfirmed",
        candidateCount: resolution?.candidateCount ?? 0,
        inventoryCoverage: resolution?.inventoryCoverage ?? "incomplete",
        inventoryIndexedAt: null,
        nodeHubUrl: null,
      },
      assignment: { licenseLeaseId: null, claimantBinding: "unresolved", attribution: "unresolved", startAt: null, endAt: null },
      split: null,
      amount: incompleteAmount(),
      operatorLicenses: operatorLicenses ?? { state: "undetermined", count: null, scope: "tenant_wallet", binding: "unavailable" },
      source: { observedAt, coverage: "incomplete", freshness: "observed", earningsThroughAt: null },
      eligibleRewardCategories: ["license_owner"],
    };
  }
  const row = resolution.row;
  const binding = claimantBinding(operatorLicenses);
  const split = splitFrom(lease, row);
  leaseId = text(leaseId);
  const reasonCodes = [];
  if (!leaseId) reasonCodes.push("CURRENT_LEASE_UNAVAILABLE");
  if (!split) reasonCodes.push("SPLIT_UNAVAILABLE");
  if (operatorLicenses.binding !== "lease_user_id") reasonCodes.push("ULO_IDENTITY_UNAVAILABLE");
  if (operatorLicenses.state !== "determined" || operatorLicenses.count !== 1) {
    if (binding === "multiple") reasonCodes.push("MULTIPLE_ULO_LICENSES");
    else reasonCodes.push("ULO_LICENSE_COUNT_UNDETERMINED");
  }
  let amount = { perspective: "ulo", evidenceBasis: EARLY_MATCH_EVIDENCE_BASIS, sourceMethod: "rewards_get_allocations", formula: EARLY_MATCH_EARNINGS_FORMULA, coverage: "incomplete", completeness: "incomplete" };
  if (leaseId && split && allocation?.complete === true) {
    const ulo = estimateUloMicros(allocation.unoMicros, split);
    if (ulo === null) reasonCodes.push("EARNINGS_INCOMPLETE");
    else {
      amount = {
        valueMicros: ulo.toString(),
        unoOwnerAllocationMicros: allocation.unoMicros.toString(),
        perspective: "ulo",
        evidenceBasis: EARLY_MATCH_EVIDENCE_BASIS,
        sourceMethod: "rewards_get_allocations",
        formula: EARLY_MATCH_EARNINGS_FORMULA,
        coverage: "complete",
        completeness: "complete",
        thresholdUp: 5,
        thresholdMet: ulo >= EARLY_MATCH_THRESHOLD_MICROS,
        pendingExcluded: allocation.pendingExcluded === true,
      };
    }
  } else if (leaseId && split) reasonCodes.push(allocation?.reasonCode ?? "EARNINGS_INCOMPLETE");
  const blocking = reasonCodes.length > 0;
  return {
    claimId: claim.claimId,
    state: blocking ? "incomplete" : "available",
    ...(reasonCodes.length ? { reasonCode: reasonCodes[0], reasonCodes } : { reasonCodes: [] }),
    license: {
      canonicalId: row.id,
      matchMethod: resolution.matchMethod,
      ownershipCheck: "confirmed",
      candidateCount: resolution.candidateCount,
      inventoryCoverage: resolution.inventoryCoverage,
      inventoryIndexedAt: resolution.inventoryCoverage === "complete" ? observedAt : null,
      nodeHubUrl: licenseUrl(origin, row.id),
    },
    assignment: {
      licenseLeaseId: leaseId,
      claimantBinding: binding,
      attribution: leaseId ? "current_lease" : "unresolved",
      startAt: lease?.startAt ?? row.leaseFrom ?? null,
      endAt: lease?.endAt ?? row.leaseTo ?? null,
    },
    split: split ? {
      unoShareBps: split.unoShareBps,
      uloShareBps: split.uloShareBps,
      source: split.recordedOn === "lease" ? "current_lease" : "license_row",
      historicalApplicability: "current_recorded_split",
      allocationSemantics: "license_owner_amount_micros_are_uno",
    } : null,
    amount,
    operatorLicenses,
    source: {
      observedAt,
      coverage: amount.completeness === "complete" ? "complete" : "incomplete",
      freshness: "observed",
      earningsThroughAt: allocation?.earningsThroughAt ?? null,
    },
    eligibleRewardCategories: ["license_owner"],
  };
}

function alignedResume(offset) {
  if (offset % LIST_PAGE_SIZE === 0) return offset;
  return offset + (LIST_PAGE_SIZE - (offset % LIST_PAGE_SIZE));
}

function unresolvedLesseeIds(licenses, audience) {
  const entries = audienceEntries(audience);
  return licenses.filter(row => row?.isLeased === true && !rowLessee(row) && !uniqueUser(entries.get(row.id))).map(row => row.id);
}

async function readArray(read, session, source) {
  try {
    const rows = await read(session, source);
    return Array.isArray(rows) ? rows : null;
  } catch (error) {
    if (error?.status === 401) throw error;
    return null;
  }
}

function writeResolvedLessees(byId, extra) {
  for (const [id, user] of extra) {
    const row = byId.get(id);
    if (row && !row.leaseUserId) row.leaseUserId = user;
  }
}

/**
 * Build or resume one tenant snapshot. The license walk uses only 100-row
 * pages. A published generation stays readable while a newer build is in
 * progress, and a tick that cannot finish the walk records its offset.
 */
async function refreshTenantSnapshot({ read, inventoryStore, session, now }) {
  const tenantId = session.tenantId;
  const stamp = now();
  const progress = await inventoryStore.progress(tenantId);
  if (progress?.publishedAt && stamp - progress.publishedAt < SNAPSHOT_MAX_AGE_MS && !progress.buildingGeneration) {
    const published = await inventoryStore.readPublished(tenantId);
    const unresolved = published ? unresolvedLesseeIds(published.licenses, published.audience) : [];
    if (!published || unresolved.length === 0) return { tenantId, state: "fresh" };
    const byId = rowsByLicense(published.licenses);
    const extra = await attributeLessees(read, session, unresolved, byId, published.audience, { limit: REFRESH_LESSEE_LOOKUPS, includeConversations: false });
    if (extra.size === 0) return { tenantId, state: "fresh" };
    writeResolvedLessees(byId, extra);
    await inventoryStore.finishBuild(tenantId, published.generation, { observedAt: stamp, licenses: [...byId.values()], audience: published.audience });
    return { tenantId, state: "complete", filled: extra.size };
  }
  // With a published snapshot and no build in progress, a walk that finishes in
  // this tick is merged into the published generation in place: `finishBuild`
  // writes only the rows that changed. Staging a new generation instead writes
  // every license and audience row again and then deletes the old generation,
  // on every refresh, which made this snapshot most of NodeHub's row writes.
  // A walk that cannot finish here, or a tick whose identity or audience read
  // fails, falls back to the staged generation exactly as before.
  const inPlace = Boolean(progress?.publishedGeneration) && !progress.buildingGeneration
    && typeof inventoryStore.mergeLicenseRows === "function";
  let build = inPlace ? null : await inventoryStore.beginBuild(tenantId, stamp);
  const inventory = await readInventory(read, session, { startOffset: build ? build.offset : 0, maxPages: REFRESH_PAGE_BUDGET });
  if (build && inventory.rows.length) await inventoryStore.appendLicenses(tenantId, build.generation, inventory.rows);
  const stage = async () => {
    if (build) return;
    build = await inventoryStore.beginBuild(tenantId, stamp);
    if (inventory.rows.length) await inventoryStore.appendLicenses(tenantId, build.generation, inventory.rows);
  };
  if (!inventory.complete) {
    await stage();
    await inventoryStore.markProgress(tenantId, build.generation, inventory.nextOffset);
    return { tenantId, state: "partial", nextOffset: inventory.nextOffset };
  }
  const [identities, audience] = await Promise.all([
    readArray(read, session, "licenses.ids"),
    readArray(read, session, "messaging.massMessageRecipients"),
  ]);
  if (!identities || !audience) {
    await stage();
    await inventoryStore.markProgress(tenantId, build.generation, alignedResume(inventory.nextOffset));
    return { tenantId, state: "partial" };
  }
  const byId = rowsByLicense(build
    ? await inventoryStore.readGeneration(tenantId, build.generation)
    : inventoryStore.mergeLicenseRows(inventory.rows));
  for (const identity of identities) {
    const id = text(identity?.id);
    if (!id) continue;
    const current = byId.get(id) ?? { id };
    const isLeased = identity.isLeased === true ? true : identity.isLeased === false ? false : current.isLeased ?? null;
    byId.set(id, { ...current, id, isLeased });
  }
  const extra = await attributeLessees(read, session, unresolvedLesseeIds([...byId.values()], audience), byId, audience, { limit: REFRESH_LESSEE_LOOKUPS, includeConversations: false });
  writeResolvedLessees(byId, extra);
  await inventoryStore.finishBuild(tenantId, build ? build.generation : progress.publishedGeneration, { observedAt: stamp, licenses: [...byId.values()], audience });
  return { tenantId, state: "complete", count: byId.size };
}

export function createEarlyMatchIntegration({ store, inventoryStore = null, read, requireTenantSession, now = () => Date.now(), origin = "https://manage.unetworknodes.io", random = randomBytes } = {}) {
  if (!store || typeof read !== "function" || typeof requireTenantSession !== "function") throw failure("EARLY_MATCH_NOT_CONFIGURED", 500);

  async function authenticate(authorizationHeader, accountId) {
    const presented = bearerToken(authorizationHeader);
    if (!presented || !TOKEN_TEXT.test(presented)) throw failure("INTEGRATION_TOKEN_INVALID", 401);
    const tokenHash = hashIntegrationToken(presented);
    const record = await store.findByHash(tokenHash);
    const digest = Buffer.from(tokenHash, "hex");
    const stored = Buffer.from(record?.tokenHash ?? tokenHash, "hex");
    if (!record || record.revokedAt != null || digest.length !== stored.length || !timingSafeEqual(digest, stored)) throw failure("INTEGRATION_TOKEN_INVALID", 401);
    if (record.tenantId !== accountId) throw failure("INTEGRATION_ACCOUNT_MISMATCH", 403);
    consumeRate(tokenHash, now());
    await store.touch({ tokenHash, usedAt: now() }).catch(() => {});
    return record;
  }

  async function audienceFor(session) {
    try {
      const rows = await read(session, "messaging.massMessageRecipients");
      return Array.isArray(rows) ? rows : null;
    } catch {
      return null;
    }
  }

  async function identitiesFor(session) {
    try {
      const rows = await read(session, "licenses.ids");
      return Array.isArray(rows) ? rows : null;
    } catch {
      return null;
    }
  }

  function resolveFromInventory(claim, rows, complete) {
    const parts = visibleParts(claim.visibleIdentifier);
    if (claim.licenseId) {
      const matches = rows.filter(row => row?.id === claim.licenseId);
      if (parts && matches.length === 1 && !matchesVisible(matches[0].id, parts)) return { row: null, matchMethod: "unresolved", candidateCount: 0, reasonCode: "IDENTIFIER_MISMATCH", inventoryCoverage: complete ? "complete" : "incomplete" };
      return { exactId: claim.licenseId, inventoryCoverage: complete ? "complete" : "incomplete" };
    }
    if (!parts) return { row: null, matchMethod: "unresolved", candidateCount: 0, reasonCode: "LICENSE_UNRESOLVED", inventoryCoverage: complete ? "complete" : "incomplete" };
    const matches = rows.filter(row => typeof row?.id === "string" && matchesVisible(row.id, parts));
    if (!complete) {
      if (matches.length > 1) return { row: null, matchMethod: "unresolved", candidateCount: matches.length, reasonCode: "LICENSE_AMBIGUOUS", inventoryCoverage: "incomplete" };
      return { row: null, matchMethod: "unresolved", candidateCount: matches.length, reasonCode: "INVENTORY_INCOMPLETE", inventoryCoverage: "incomplete" };
    }
    if (matches.length !== 1) return { row: null, matchMethod: "unresolved", candidateCount: matches.length, reasonCode: matches.length > 1 ? "LICENSE_AMBIGUOUS" : "LICENSE_UNRESOLVED", inventoryCoverage: "complete" };
    return { exactId: matches[0].id, matchMethod: "prefix_suffix_unique", candidateCount: 1, inventoryCoverage: "complete" };
  }

  function rowsWithExact(rows, exact) {
    if (!text(exact?.id)) return rows;
    let found = false;
    const next = rows.map(candidate => {
      if (candidate?.id !== exact.id) return candidate;
      found = true;
      return {
        ...candidate,
        leaseId: text(candidate.leaseId) || text(exact.leaseId) || candidate.leaseId,
        leaseUserId: text(candidate.leaseUserId) || text(exact.leaseUserId) || candidate.leaseUserId,
        isLeased: candidate.isLeased ?? exact.isLeased,
      };
    });
    if (!found) next.push(exact);
    return next;
  }

  async function verifyClaim(session, claim, inventory, audience, identities, lessees, observedAt) {
    const resolved = resolveFromInventory(claim, inventory.rows, inventory.complete);
    if (!resolved.exactId) return projectEarlyMatchClaim({ claim, resolution: resolved, operatorLicenses: { state: "undetermined", count: null, scope: "tenant_wallet", binding: "unavailable" }, lease: null, leaseId: null, allocation: null, observedAt, origin });
    let listed;
    let leasePrefetch = null;
    try {
      const [listedResult, leaseResult] = await Promise.all([
        read(session, "licenses.list", undefined, { licenseId: resolved.exactId }).then(value => ({ ok: true, value }), error => ({ ok: false, error })),
        read(session, "lease.id-by-license", undefined, { licenseId: resolved.exactId }).then(value => ({ ok: true, value }), error => ({ ok: false, error })),
      ]);
      if (!listedResult.ok) {
        if (listedResult.error?.status === 401) return reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE");
        return reasonResult(claim.claimId, "incomplete", "LICENSE_UNRESOLVED");
      }
      listed = listedResult.value;
      if (leaseResult.ok && leaseResult.value && typeof leaseResult.value === "object" && !Array.isArray(leaseResult.value)) leasePrefetch = leaseResult.value;
      else if (!leaseResult.ok && leaseResult.error?.status === 401) return reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE");
    } catch (error) {
      if (error?.status === 401) return reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE");
      return reasonResult(claim.claimId, "incomplete", "LICENSE_UNRESOLVED");
    }
    if (!Array.isArray(listed) || listed.length !== 1 || listed[0]?.id !== resolved.exactId || !sameWallet(listed[0].ownerWalletAddress, session.walletAddress)) {
      return projectEarlyMatchClaim({
        claim,
        resolution: { row: null, matchMethod: "unresolved", candidateCount: Array.isArray(listed) ? listed.length : 0, reasonCode: "LICENSE_UNRESOLVED", inventoryCoverage: resolved.inventoryCoverage },
        operatorLicenses: { state: "undetermined", count: null, scope: "tenant_wallet", binding: "unavailable" },
        lease: null,
        leaseId: null,
        allocation: null,
        observedAt,
        origin,
      });
    }
    const row = listed[0];
    const parts = visibleParts(claim.visibleIdentifier);
    if (parts && !matchesVisible(row.id, parts)) {
      return projectEarlyMatchClaim({
        claim,
        resolution: { row: null, matchMethod: "unresolved", candidateCount: 0, reasonCode: "IDENTIFIER_MISMATCH", inventoryCoverage: resolved.inventoryCoverage },
        operatorLicenses: { state: "undetermined", count: null, scope: "tenant_wallet", binding: "unavailable" },
        lease: null,
        leaseId: null,
        allocation: null,
        observedAt,
        origin,
      });
    }
    let leaseUserId = rowLessee(row) || (typeof lessees?.get(row.id) === "string" ? lessees.get(row.id) : null);
    if (!leaseUserId && Array.isArray(audience)) {
      const users = [...new Set(audience.filter(candidate => candidate?.licenseId === row.id && text(candidate.uloUserId)).map(candidate => candidate.uloUserId))];
      if (users.length === 1) leaseUserId = users[0];
    }
    const countedRows = rowsWithExact(inventory.rows, row);
    const operatorLicenses = leaseUserId
      ? countOperatorLicenses(countedRows, inventory.complete, leaseUserId, audience, identities, lessees)
      : { state: "undetermined", count: null, scope: "tenant_wallet", binding: "unavailable" };
    const identityKnown = Array.isArray(identities) && identities.some(candidate => candidate?.id === row.id);
    if (operatorLicenses.state === "determined" && !identityKnown && inventory.complete && !countedRows.some(candidate => candidate?.id === row.id)) {
      operatorLicenses.state = "undetermined";
      operatorLicenses.count = null;
    }
    const lease = leasePrefetch;
    const leaseId = resolvedLeaseId(row, lease, audience);
    let allocation = null;
    if (leaseId) {
      try {
        allocation = await readAllocations(read, session, row.id, leaseId);
      } catch (error) {
        allocation = { complete: false, reasonCode: error?.status === 401 ? "PROVIDER_SESSION_UNAVAILABLE" : "EARNINGS_UNAVAILABLE" };
      }
      if (allocation?.reasonCode === "PROVIDER_SESSION_UNAVAILABLE") return reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE");
    }
    return projectEarlyMatchClaim({
      claim,
      resolution: { row, matchMethod: resolved.matchMethod ?? "exact", candidateCount: 1, inventoryCoverage: resolved.inventoryCoverage },
      operatorLicenses,
      lease,
      leaseId,
      allocation,
      observedAt,
      origin,
    });
  }

  return Object.freeze({
    async verify({ body, authorization }) {
      const request = parseVerifyBody(body);
      await authenticate(authorization, request.accountId);
      let session;
      try {
        session = await requireTenantSession(request.accountId);
      } catch {
        return {
          status: 200,
          body: {
            version: 2,
            accountId: request.accountId,
            results: request.claims.map(claim => reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE")),
          },
        };
      }
      if (!session || session.tenantId !== request.accountId || typeof session.walletAddress !== "string") {
        return {
          status: 200,
          body: {
            version: 2,
            accountId: request.accountId,
            results: request.claims.map(claim => reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE")),
          },
        };
      }
      const observedAt = new Date(now()).toISOString();
      const published = inventoryStore ? await inventoryStore.readPublished(request.accountId).catch(() => null) : null;
      // CCV accepts freshness "observed" and the source fields from before the
      // snapshot. A newer enum or inventoryObservedAt fails its parser as
      // NODEHUB_RESPONSE_INVALID, so the snapshot stays internal.
      const cached = published && now() - published.observedAt <= SNAPSHOT_MAX_AGE_MS ? published : null;
      let inventory;
      let audience;
      let identities;
      if (cached) {
        inventory = { rows: cached.licenses, complete: true };
        audience = cached.audience;
        identities = cached.identities;
      } else {
        [identities, audience] = await Promise.all([identitiesFor(session), audienceFor(session)]);
        const rows = Array.isArray(identities) ? identities.map(row => ({ id: row.id, isLeased: row.isLeased === true })) : [];
        inventory = { rows, complete: Array.isArray(identities) };
      }
      const byId = rowsByLicense(inventory.rows);
      const leasedIds = identityLeaseSet(identities) ?? [...byId.keys()].filter(id => holdsCurrentLease(byId.get(id)));
      let lessees = new Map();
      if (!cached) {
        try {
          lessees = await attributeLessees(read, session, [...leasedIds], byId, audience, { limit: REQUEST_LESSEE_LOOKUPS, includeConversations: false });
        } catch (error) {
          if (error?.status === 401) {
            return {
              status: 200,
              body: {
                version: 2,
                accountId: request.accountId,
                results: request.claims.map(claim => reasonResult(claim.claimId, "unavailable", "PROVIDER_SESSION_UNAVAILABLE")),
              },
            };
          }
        }
      }
      const results = await Promise.all(request.claims.map(claim => verifyClaim(session, claim, inventory, audience, identities, lessees, observedAt)));
      return { status: 200, body: { version: 2, accountId: request.accountId, results } };
    },

    async scheduledRefresh() {
      if (!inventoryStore || typeof store.listActiveTenantIds !== "function") return [];
      const tenants = await store.listActiveTenantIds();
      const results = [];
      for (const tenantId of tenants) {
        let session;
        try {
          session = await requireTenantSession(tenantId);
        } catch (error) {
          results.push({ tenantId, state: "unavailable" });
          console.log(JSON.stringify({ event: "early_match_inventory_refresh", tenantId, state: "unavailable", code: typeof error?.code === "string" ? error.code : "SESSION_UNAVAILABLE" }));
          continue;
        }
        if (!session || session.tenantId !== tenantId) {
          results.push({ tenantId, state: "unavailable" });
          continue;
        }
        try {
          const outcome = await refreshTenantSnapshot({ read, inventoryStore, session, now });
          results.push(outcome);
          console.log(JSON.stringify({ event: "early_match_inventory_refresh", tenantId, state: outcome.state }));
        } catch (error) {
          results.push({ tenantId, state: "failed" });
          console.log(JSON.stringify({ event: "early_match_inventory_refresh", tenantId, state: "failed", code: typeof error?.code === "string" ? error.code : "REFRESH_FAILED" }));
        }
      }
      return results;
    },

    async list(tenantId) {
      const rows = await store.listByTenant(tenantId);
      return rows.map(row => ({ id: row.tokenId, prefix: row.tokenPrefix, label: row.label, createdAt: new Date(row.createdAt).toISOString(), revokedAt: row.revokedAt ? new Date(row.revokedAt).toISOString() : null, lastUsedAt: row.lastUsedAt ? new Date(row.lastUsedAt).toISOString() : null }));
    },

    async create(tenantId, label) {
      if (!ACCOUNT_ID.test(tenantId ?? "")) throw failure("SIGN_IN_REQUIRED", 401);
      const trimmed = normalizeLabel(label);
      const existing = await store.listByTenant(tenantId);
      if (existing.filter(row => row.revokedAt == null).length >= MAX_ACTIVE_TOKENS) throw failure("INTEGRATION_TOKEN_LIMIT", 409);
      const secret = `nhi_${random(32).toString("base64url")}`;
      if (!TOKEN_TEXT.test(secret)) throw failure("INTEGRATION_TOKEN_STORAGE_INVALID", 500);
      const record = { tokenId: random(16).toString("hex"), tokenHash: hashIntegrationToken(secret), tenantId, label: trimmed, tokenPrefix: secret.slice(0, 8), createdAt: now() };
      await store.insert(record);
      return { id: record.tokenId, token: secret, prefix: record.tokenPrefix, label: record.label, createdAt: new Date(record.createdAt).toISOString() };
    },

    async revoke(tenantId, tokenId) {
      if (!ACCOUNT_ID.test(tenantId ?? "")) throw failure("SIGN_IN_REQUIRED", 401);
      if (typeof tokenId !== "string" || !/^[0-9a-f]{32}$/.test(tokenId)) throw failure("INTEGRATION_TOKEN_NOT_FOUND", 404);
      const revoked = await store.revoke({ tenantId, tokenId, revokedAt: now() });
      if (!revoked) throw failure("INTEGRATION_TOKEN_NOT_FOUND", 404);
      return { id: tokenId, revoked: true };
    },
  });
}
