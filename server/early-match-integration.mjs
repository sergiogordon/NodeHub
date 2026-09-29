export const EARLY_MATCH_VERIFY_ROUTE = "/api/integrations/ccv/early-match/verify";
export const EARLY_MATCH_VERIFY_CONTRACT_VERSION = 2;
export const EARLY_MATCH_VERIFY_MAX_CLAIMS = 25;
export const EARLY_MATCH_VERIFY_MAX_BODY_BYTES = 16 * 1024;

const TENANT_ID = /^acct_[A-Za-z0-9_-]{32,64}$/;
const CLAIM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LICENSE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const VISIBLE_LICENSE_ID = /^[A-Za-z0-9_.*\u2026-]{1,128}$/;
const SERVICE_TOKEN = /^[A-Za-z0-9._~-]{32,512}$/;
const ALLOWED_ERRORS = new Set([
  "LICENSE_NOT_AVAILABLE",
  "LICENSE_OWNER_UNVERIFIED",
  "LICENSE_SETTINGS_UNAVAILABLE",
  "LICENSE_LEASE_UNAVAILABLE",
  "PERFORMANCE_ROW_UNAVAILABLE",
  "LICENSE_IDENTIFIER_AMBIGUOUS",
  "LICENSE_IDENTIFIER_MISMATCH",
  "LICENSE_CANDIDATE_NOT_FOUND",
  "LICENSE_INVENTORY_INCOMPLETE",
]);

function failure(code, status = 400) {
  return Object.assign(new Error(code), { code, status });
}

function hasOnlyKeys(value, allowed) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.has(key));
}

export function parseAllowedEarlyMatchTenants(raw = "") {
  if (raw === undefined || raw === null || raw === "") return new Set();
  if (typeof raw !== "string") throw failure("CCV_EARLY_MATCH_CONFIG_INVALID", 500);
  const values = raw.split(",").map(value => value.trim());
  if (values.length > 25 || values.some(value => !TENANT_ID.test(value)) || new Set(values).size !== values.length) {
    throw failure("CCV_EARLY_MATCH_CONFIG_INVALID", 500);
  }
  return new Set(values);
}

export function parseVisibleLicenseIdentifier(value) {
  if (typeof value !== "string" || !VISIBLE_LICENSE_ID.test(value)) return null;
  const compact = value.replace(/\s+/g, "").toUpperCase();
  const segments = compact.split(/…|\.{2,}|\*{2,}/g);
  if (segments.length < 2 || segments[0].length < 3 || segments.at(-1).length < 4
    || segments.some(segment => segment && !/^[A-Z0-9_-]+$/.test(segment))) return null;
  return segments;
}

export function matchesVisibleLicenseIdentifier(candidate, value) {
  if (typeof candidate !== "string" || typeof value !== "string") return false;
  const licenseId = candidate.replace(/\s+/g, "").toUpperCase();
  const compact = value.replace(/\s+/g, "").toUpperCase();
  if (!/^[A-Z0-9_-]{1,128}$/.test(licenseId)) return false;
  const segments = parseVisibleLicenseIdentifier(value);
  if (!segments) return /^[A-Z0-9_-]{1,128}$/.test(compact) && compact === licenseId;
  let cursor = 0;
  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];
    if (!segment) continue;
    let position;
    if (index === 0) {
      if (!licenseId.startsWith(segment)) return false;
      position = 0;
    } else if (index === segments.length - 1) {
      position = licenseId.length - segment.length;
      if (position < cursor || licenseId.slice(position) !== segment) return false;
    } else {
      position = licenseId.indexOf(segment, cursor);
      if (position < cursor) return false;
    }
    cursor = position + segment.length;
  }
  return true;
}

export function parseEarlyMatchVerifyBody(value, allowedTenantIds = new Set()) {
  if (!hasOnlyKeys(value, new Set(["version", "accountId", "claims"]))
    || value.version !== EARLY_MATCH_VERIFY_CONTRACT_VERSION
    || typeof value.accountId !== "string" || !TENANT_ID.test(value.accountId)
    || !allowedTenantIds.has(value.accountId)
    || !Array.isArray(value.claims) || value.claims.length < 1 || value.claims.length > EARLY_MATCH_VERIFY_MAX_CLAIMS) {
    if (value && typeof value === "object" && typeof value.accountId === "string" && TENANT_ID.test(value.accountId) && !allowedTenantIds.has(value.accountId)) {
      throw failure("CCV_EARLY_MATCH_TENANT_NOT_ALLOWED", 403);
    }
    throw failure("CCV_EARLY_MATCH_REQUEST_INVALID", 400);
  }

  const seen = new Set();
  const claims = value.claims.map(claim => {
    const visibleIsFull = typeof claim?.visibleIdentifier === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(claim.visibleIdentifier);
    const visibleIsTruncated = typeof claim?.visibleIdentifier === "string" && parseVisibleLicenseIdentifier(claim.visibleIdentifier) !== null;
    if (!hasOnlyKeys(claim, new Set(["claimId", "licenseId", "visibleIdentifier"]))
      || typeof claim.claimId !== "string" || !CLAIM_ID.test(claim.claimId)
      || (claim.licenseId !== undefined && (typeof claim.licenseId !== "string" || !LICENSE_ID.test(claim.licenseId)))
      || (claim.visibleIdentifier !== undefined && (typeof claim.visibleIdentifier !== "string" || !VISIBLE_LICENSE_ID.test(claim.visibleIdentifier)))
      || (claim.visibleIdentifier !== undefined && !visibleIsFull && !visibleIsTruncated)
      || (claim.licenseId === undefined && claim.visibleIdentifier === undefined)) {
      throw failure("CCV_EARLY_MATCH_REQUEST_INVALID", 400);
    }
    const claimId = claim.claimId.toLowerCase();
    if (seen.has(claimId)) throw failure("CCV_EARLY_MATCH_REQUEST_INVALID", 400);
    seen.add(claimId);
    return Object.freeze({
      claimId,
      ...(claim.licenseId === undefined ? {} : { licenseId: claim.licenseId }),
      ...(claim.visibleIdentifier === undefined ? {} : { visibleIdentifier: claim.visibleIdentifier }),
    });
  });

  return Object.freeze({ version: EARLY_MATCH_VERIFY_CONTRACT_VERSION, accountId: value.accountId, claims: Object.freeze(claims) });
}

/**
 * Compare fixed-size hashes so the integration token is never compared using a
 * length-dependent string equality operation. The token itself stays in the
 * server process and is not part of any response or audit metadata.
 */
export async function verifyEarlyMatchServiceAuthorization(header, configuredToken) {
  if (typeof configuredToken !== "string" || !SERVICE_TOKEN.test(configuredToken)
    || typeof header !== "string" || header.length > 520) return false;
  const match = /^Bearer ([A-Za-z0-9._~-]{32,512})$/.exec(header);
  if (!match || !globalThis.crypto?.subtle) return false;
  const encoder = new TextEncoder();
  const [provided, expected] = await Promise.all([
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(match[1])),
    globalThis.crypto.subtle.digest("SHA-256", encoder.encode(configuredToken)),
  ]);
  const left = new Uint8Array(provided);
  const right = new Uint8Array(expected);
  let different = 0;
  for (let index = 0; index < left.length; index += 1) different |= left[index] ^ right[index];
  return different === 0;
}

function percentageToBasisPoints(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) return null;
  const scaled = value * 100;
  const rounded = Math.round(scaled);
  return Math.abs(scaled - rounded) < 1e-7 ? rounded : null;
}

function splitEvidence(distribution) {
  if (!distribution || typeof distribution !== "object") return {
    unoShareBps: null,
    uloShareBps: null,
    source: "unknown",
    historicalApplicability: "unknown",
    allocationSemantics: "unknown",
  };
  const unoShareBps = percentageToBasisPoints(distribution.unoPercentage);
  const uloShareBps = percentageToBasisPoints(distribution.uloPercentage);
  const valid = unoShareBps !== null && uloShareBps !== null && unoShareBps + uloShareBps === 10_000;
  return {
    unoShareBps: valid ? unoShareBps : null,
    uloShareBps: valid ? uloShareBps : null,
    source: valid && ["active-lease", "license-default"].includes(distribution.source) ? distribution.source : "unknown",
    historicalApplicability: "unknown",
    allocationSemantics: "unknown",
  };
}

function safeReason(code) {
  return ALLOWED_ERRORS.has(code) ? code : "LICENSE_EVIDENCE_UNAVAILABLE";
}

/**
 * Project NodeHub's captured lifetime UPS metric into a CCV-safe contract.
 * This endpoint intentionally does not derive ULO earnings or decide the
 * threshold: neither provider perspective nor historical attribution has been
 * validated for this source.
 */
export function buildEarlyMatchVerificationResponse({ request, snapshot, evidenceByClaim }) {
  const claims = request.claims.map(claim => {
    const evidence = evidenceByClaim.get(claim.claimId) ?? null;
    const ownershipVerified = evidence?.ownershipCheck === "verified";
    const notOwned = evidence?.errorCode === "LICENSE_NOT_AVAILABLE";
    const upsAllMicros = Number.isSafeInteger(evidence?.upsAllMicros) ? String(evidence.upsAllMicros) : null;
    const hasPerformance = ownershipVerified && snapshot?.coverage === "complete" && upsAllMicros !== null;
    const resolvedToManualReview = ["LICENSE_IDENTIFIER_AMBIGUOUS", "LICENSE_IDENTIFIER_MISMATCH", "LICENSE_CANDIDATE_NOT_FOUND", "LICENSE_OWNER_UNVERIFIED"].includes(evidence?.errorCode);
    const reasonCodes = [];

    if (!ownershipVerified) reasonCodes.push(safeReason(evidence?.errorCode));
    if (ownershipVerified && !hasPerformance) reasonCodes.push("PERFORMANCE_ROW_UNAVAILABLE");
    if (ownershipVerified && evidence?.settingsError === "LICENSE_SETTINGS_UNAVAILABLE") reasonCodes.push("LICENSE_SETTINGS_UNAVAILABLE");
    if (ownershipVerified && evidence?.leaseError === "LICENSE_LEASE_UNAVAILABLE") reasonCodes.push("LICENSE_LEASE_UNAVAILABLE");
    reasonCodes.push("SOURCE_PERSPECTIVE_UNVERIFIED", "CLAIMANT_LEASE_BINDING_UNAVAILABLE", "HISTORICAL_SPLIT_UNVERIFIED", "EARNINGS_COVERAGE_UNKNOWN", "EARNINGS_THROUGH_TIME_UNAVAILABLE");

    return {
      correlationId: claim.claimId,
      outcome: hasPerformance || resolvedToManualReview ? "review_required" : "unavailable",
      license: {
        canonicalId: ownershipVerified ? evidence.canonicalLicenseId : null,
        nodeId: ownershipVerified ? evidence.nodeId ?? null : null,
        ownershipCheck: ownershipVerified ? "verified" : notOwned ? "not_owned" : "unknown",
        matchMethod: evidence?.matchMethod ?? "unresolved",
        candidateCount: Number.isSafeInteger(evidence?.candidateCount) ? evidence.candidateCount : 0,
        inventoryCoverage: evidence?.inventoryCoverage ?? "not_used",
        inventoryIndexedAt: evidence?.inventoryIndexedAt ?? null,
      },
      assignment: {
        startAt: ownershipVerified ? evidence.lease?.startAt ?? null : null,
        endAt: ownershipVerified ? evidence.lease?.endAt ?? null : null,
        claimantBinding: "unknown",
        attribution: "unknown",
      },
      eligibleRewardCategories: "unknown",
      amount: hasPerformance ? {
        valueMicros: upsAllMicros,
        unit: "UP",
        perspective: "unknown",
        sourceMethod: "statistics.license-performance.upsAllMicros",
        evidenceBasis: "unverified_lifetime_metric",
      } : null,
      split: ownershipVerified ? splitEvidence(evidence.distribution) : {
        unoShareBps: null,
        uloShareBps: null,
        source: "unknown",
        historicalApplicability: "unknown",
        allocationSemantics: "unknown",
      },
      source: {
        snapshotId: snapshot?.snapshotId ?? null,
        observedAt: snapshot?.fetchedAt ?? null,
        providerCapturedAt: null,
        earningsThroughAt: null,
        freshness: "unknown",
        // The fleet scan proves membership/performance-row coverage only. It
        // does not prove lifetime earnings or eligible-assignment coverage.
        coverage: "unknown",
      },
      thresholdComparison: "unknown",
      derivedUloMicros: null,
      reasonCodes: [...new Set(reasonCodes)],
    };
  });

  return {
    contractVersion: EARLY_MATCH_VERIFY_CONTRACT_VERSION,
    sourceSnapshotId: snapshot?.snapshotId ?? null,
    sourceSnapshot: {
      source: "statistics.license-performance",
      coverage: snapshot?.coverage === "complete" ? "complete" : "unavailable",
      totalLicenses: Number.isSafeInteger(snapshot?.totalLicenses) ? snapshot.totalLicenses : null,
      startedAt: snapshot?.startedAt ?? null,
      observedAt: snapshot?.fetchedAt ?? null,
    },
    claims,
  };
}
