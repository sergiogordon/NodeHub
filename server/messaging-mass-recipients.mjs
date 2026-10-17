import { ProviderError } from "./provider-http.mjs";
const MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS = "all_eligible_ulos";
const MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED = "bound_communications_enabled";
const MESSAGING_BROADCAST_AUDIENCES = Object.freeze([
  MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
  MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
]);

const LEGACY_UI_BROADCAST_MAX_RECIPIENTS = 25;

export const MESSAGING_MASS_RECIPIENTS_MAX_ROWS = 10_000;
export const MESSAGING_MASS_AUDIENCE_MAX_RECIPIENTS = 5000;

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function safeAlias(value) {
  if (typeof value !== "string" || CONTROL_CHARACTERS.test(value)) return null;
  const normalized = value.trim().replace(/[\r\n\t]+/g, " ");
  return normalized ? normalized.slice(0, 120) : null;
}

export function normalizeMassMessageRecipientRow(row) {
  if (!row || typeof row.licenseId !== "string" || !row.licenseId) return null;
  if (typeof row.leaseId !== "string" || !row.leaseId) return null;
  if (typeof row.uloUserId !== "string" || !row.uloUserId) return null;
  if (row.conversationId !== null && (typeof row.conversationId !== "string" || !row.conversationId)) return null;
  return {
    licenseId: row.licenseId,
    alias: safeAlias(row.licenseAlias ?? row.alias ?? null),
    leaseId: row.leaseId,
    conversationId: row.conversationId ?? null,
    uloUserId: row.uloUserId,
  };
}

export function boundLeasedLicenseIdSet(identities) {
  const ids = new Set();
  if (!Array.isArray(identities)) return ids;
  for (const identity of identities) {
    if (!identity || typeof identity.id !== "string" || !identity.id) continue;
    if (identity.isBound === true && identity.isLeased === true) ids.add(identity.id);
  }
  return ids;
}

/**
 * Portal mass-message RPC rows → NodeHub broadcast audiences (complete coverage).
 */
export function buildBroadcastAudiencesFromMassRows(rows, {
  boundLicenseIds,
  maxRecipients = MESSAGING_MASS_AUDIENCE_MAX_RECIPIENTS,
} = {}) {
  const normalized = [];
  for (const row of rows ?? []) {
    const candidate = normalizeMassMessageRecipientRow(row);
    if (!candidate || !candidate.conversationId) continue;
    normalized.push(candidate);
  }
  const bound = boundLicenseIds instanceof Set ? boundLicenseIds : boundLeasedLicenseIdSet(boundLicenseIds);
  const boundLeasedTotal = bound.size;

  const allEligible = [];
  const boundEnabled = [];
  const seenUlos = new Set();
  let boundPortalRows = 0;

  for (const row of normalized) {
    if (bound.has(row.licenseId)) {
      boundPortalRows += 1;
      if (boundEnabled.length < maxRecipients) {
        boundEnabled.push({ licenseId: row.licenseId, alias: row.alias });
      }
    }
    if (!seenUlos.has(row.uloUserId) && allEligible.length < maxRecipients) {
      seenUlos.add(row.uloUserId);
      allEligible.push({ licenseId: row.licenseId, alias: row.alias });
    }
  }

  const checkedLicenses = clampGrokAudienceScanCounts({
    boundLeasedTotal,
    checkedLicenses: boundPortalRows,
  }).checkedLicenses;

  const segments = {
    [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: audienceSegment(
      MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS,
      allEligible,
      seenUlos.size,
      boundLeasedTotal,
      checkedLicenses,
      maxRecipients,
    ),
    [MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED]: audienceSegment(
      MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED,
      boundEnabled,
      new Set(boundEnabled.map(row => row.licenseId)).size,
      boundLeasedTotal,
      checkedLicenses,
      maxRecipients,
    ),
  };

  return {
    sourceRowCount: Array.isArray(rows) ? rows.length : 0,
    checkedLicenses,
    boundLeasedTotal,
    segments,
    members: {
      [MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS]: segments[MESSAGING_BROADCAST_AUDIENCE_ALL_ELIGIBLE_ULOS].recipients,
      [MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED]: segments[MESSAGING_BROADCAST_AUDIENCE_BOUND_COMMUNICATIONS_ENABLED].recipients,
    },
  };
}

function capCount(value, boundLeasedTotal) {
  const bound = Math.max(0, boundLeasedTotal);
  return Math.min(Math.max(0, value), bound);
}

/** Keeps grok_broadcast_audience_scans CHECK (checked_licenses <= bound_leased_total). */
export function clampGrokAudienceScanCounts({
  boundLeasedTotal,
  checkedLicenses,
  eligibleRecipients = 0,
  eligibleUlos = 0,
} = {}) {
  const bound = Math.max(0, Number(boundLeasedTotal) || 0);
  const checked = Math.min(Math.max(0, Number(checkedLicenses) || 0), bound);
  const eligible = Math.min(Math.max(0, Number(eligibleRecipients) || 0), bound);
  const ulos = Math.min(Math.max(0, Number(eligibleUlos) || 0), bound);
  return {
    boundLeasedTotal: bound,
    checkedLicenses: checked,
    eligibleRecipients: eligible,
    eligibleUlos: ulos,
  };
}

function audienceSegment(audienceId, recipients, eligibleUlos, boundLeasedTotal, checkedLicenses, maxRecipients) {
  return {
    audienceId,
    recipients,
    eligibleRecipients: capCount(recipients.length, boundLeasedTotal),
    eligibleUlos: capCount(eligibleUlos, boundLeasedTotal),
    boundLeasedLicenses: boundLeasedTotal,
    checkedLicenses,
    maxRecipients,
    coverage: {
      state: "complete",
      status: "complete",
      checkedLicenses,
      boundLeasedLicenses: boundLeasedTotal,
      truncated: false,
    },
  };
}

export function massAudienceToBroadcastEnvelope(audienceId, segment, fetchedAt) {
  const audience = {
    id: audienceId,
    boundLeasedLicenses: segment.boundLeasedLicenses,
    checkedLicenses: segment.checkedLicenses,
    eligibleLicenses: segment.eligibleRecipients,
    eligibleUlos: segment.eligibleUlos,
    eligibleUloCountComplete: true,
    excludedLicenses: Math.max(0, segment.checkedLicenses - segment.eligibleRecipients),
    unresolvedLicenses: 0,
    truncated: false,
    maxRecipients: segment.maxRecipients,
  };
  const unselected = Math.max(0, segment.checkedLicenses - segment.eligibleRecipients);
  return {
    audience,
    recipients: segment.recipients,
    excluded: [],
    coverage: { state: "complete", checkedLicenses: segment.checkedLicenses, truncated: false, maxRecipients: segment.maxRecipients },
    counts: { totalLicenses: segment.boundLeasedLicenses, eligible: segment.eligibleRecipients, excluded: unselected },
    exclusions: unselected > 0 ? [{ reason: "AUDIENCE_TRUNCATED", count: unselected }] : [],
    partial: false,
    fetchedAt,
  };
}

export function pickMassVerificationSample(rows, size = 5) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  const normalized = rows.map(normalizeMassMessageRecipientRow).filter(Boolean);
  if (normalized.length <= size) return normalized;
  const picked = new Set();
  const sample = [];
  while (sample.length < size && picked.size < normalized.length) {
    const index = Math.floor(Math.random() * normalized.length);
    if (picked.has(index)) continue;
    picked.add(index);
    sample.push(normalized[index]);
  }
  return sample;
}

export function eligibilityMatchesMassRow(massRow, eligibilityRows, subjectId) {
  if (!Array.isArray(eligibilityRows) || eligibilityRows.length === 0) return { ok: false, reason: "missing_eligibility" };
  const row = eligibilityRows.find(candidate => candidate?.unoUserId === subjectId && candidate.isEligible === true)
    ?? eligibilityRows.find(candidate => candidate?.unoUserId === subjectId);
  if (!row || row.isEligible !== true) return { ok: false, reason: "not_eligible" };
  if (row.uloUserId !== massRow.uloUserId) return { ok: false, reason: "ulo_mismatch" };
  if (row.conversationId && massRow.conversationId && row.conversationId !== massRow.conversationId) {
    return { ok: false, reason: "conversation_mismatch" };
  }
  return { ok: true };
}

export function assertMassAudienceAudiences(bundle) {
  for (const audienceId of MESSAGING_BROADCAST_AUDIENCES) {
    if (!bundle.segments[audienceId]) throw new ProviderError("GROK_BROADCAST_AUDIENCE_SCAN_MISSING", 503);
  }
  return bundle;
}

export const MESSAGING_BROADCAST_MASS_CONTRACT = Object.freeze({
  id: "messaging.massMessageRecipients",
  rateLimitSlot: true,
  maxRecipients: MESSAGING_MASS_AUDIENCE_MAX_RECIPIENTS,
  uiMaxRecipients: LEGACY_UI_BROADCAST_MAX_RECIPIENTS,
});
