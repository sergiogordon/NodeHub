// License Pass eligibility, handoff revalidation, and provider-term display.
//
// A pass hands one license to a new device, so a row is only offered on the
// provider's own `not_leased` state with no device attached. A lease that is
// already open - claimed or not - is unavailable to pass on, and an unreported
// lease or device state is never treated as readiness.
//
// Explicit extension: this module is imported directly by the Node test runner,
// which resolves value imports only when the target file is named exactly.
import { formatDate } from "./reward-format.ts";
import type { LicenseRecord } from "./bff-client";

export type LicensePassTone = "success" | "warning" | "info" | "muted";
export type LicensePassState = "ready" | "ineligible" | "unverified" | "missing";

export type LicensePassEligibility = {
  ready: boolean;
  state: LicensePassState;
  tone: LicensePassTone;
  label: string;
  detail: string;
};

/**
 * The selection Licenses hands to License Pass. It carries the identity that
 * prepared it so a stale or foreign selection can never be resolved against
 * another account's catalog.
 */
export type LicensePassHandoff = { identity: string; licenseIds: string[] };

export type LicensePassSelection = {
  id: string;
  /** The current snapshot row, or null when the handoff names a license this account no longer holds. */
  license: LicenseRecord | null;
  eligibility: LicensePassEligibility;
};

/**
 * Coverage of the catalog a handoff was resolved against. A handoff can only be
 * re-checked when the detailed snapshot is on screen; a durable membership seed
 * may already contain every ID while list metadata is still being built, and
 * treating that seed as complete would turn unknown health state into readiness.
 */
export function isCompleteLicenseSnapshot(coverage: { state?: string | null; detailsComplete?: boolean; metadataComplete?: boolean } | null | undefined) {
  return coverage?.state !== "building" && coverage?.detailsComplete !== false;
}

export type LicensePassResolution = {
  /** False when the handoff was prepared in a different account and was therefore dropped. */
  accountScoped: boolean;
  selections: LicensePassSelection[];
  readyCount: number;
  ineligibleCount: number;
  missingCount: number;
};

const MISSING: LicensePassEligibility = Object.freeze({
  ready: false,
  state: "missing",
  tone: "warning",
  label: "Not in snapshot",
  detail: "This license is not in the current complete account snapshot, so NodeHub cannot confirm you still hold it. Remove it from this handoff before configuring the pool.",
});

export function licensePassEligibility(license: LicenseRecord): LicensePassEligibility {
  if (license.flagged === true) {
    return { ready: false, state: "ineligible", tone: "warning", label: "Flagged", detail: license.flagReason ? `Flagged by the provider - ${license.flagReason}` : "Flagged by the provider; review it before offering it to anyone." };
  }
  if (license.inTransit === true) return { ready: false, state: "ineligible", tone: "warning", label: "In transit", detail: "Already moving to another device." };
  if (license.isBound === true) return { ready: false, state: "ineligible", tone: "info", label: "Assigned", detail: `Already assigned to ${license.deviceName || "another device"}.` };
  if (license.isLeased === true) return { ready: false, state: "ineligible", tone: "info", label: "Awaiting device", detail: license.leaseTo ? `A lease is already open with no device attached, ending ${formatDate(license.leaseTo)}. An open lease is not available to pass on.` : "A lease is already open. An open lease is not available to pass on." };
  if (license.isLeased === false && license.isBound === false) return { ready: true, state: "ready", tone: "success", label: "Pass-ready", detail: "No lease and no device. A pass would open a lease for the new device." };
  if (license.isLeased === false) return { ready: false, state: "unverified", tone: "muted", label: "Not verified", detail: "The license is unleased, but the provider did not report whether a device is assigned." };
  return { ready: false, state: "unverified", tone: "muted", label: "Not verified", detail: "The provider did not report a lease state for this license." };
}

/**
 * Resolve the handed-off IDs against the catalog that is on screen right now.
 *
 * Every ID is revalidated individually so a license that was leased, bound,
 * flagged, transferred away, or dropped from the snapshot after the handoff is
 * named rather than silently passed on. IDs are de-duplicated in the order the
 * handoff recorded them, which is what makes "selected first" deterministic.
 */
export function resolveLicensePassHandoff({ handoff, identity, licenses }: { handoff: LicensePassHandoff | null | undefined; identity?: string | null; licenses: readonly LicenseRecord[] }): LicensePassResolution {
  if (!handoff) return { accountScoped: true, selections: [], readyCount: 0, ineligibleCount: 0, missingCount: 0 };
  // A handoff is only meaningful inside the account that prepared it. Resolving
  // it against a different account's catalog would present another operator's
  // license IDs as this session's selection.
  if (handoff.identity !== (identity ?? "signed-out")) return { accountScoped: false, selections: [], readyCount: 0, ineligibleCount: 0, missingCount: 0 };
  const byId = new Map(licenses.map(row => [row.id, row]));
  const seen = new Set<string>();
  const selections: LicensePassSelection[] = [];
  for (const id of handoff.licenseIds) {
    if (typeof id !== "string" || !id || seen.has(id)) continue;
    seen.add(id);
    const license = byId.get(id) ?? null;
    selections.push({ id, license, eligibility: license ? licensePassEligibility(license) : MISSING });
  }
  return {
    accountScoped: true,
    selections,
    readyCount: selections.filter(selection => selection.eligibility.ready).length,
    ineligibleCount: selections.filter(selection => selection.license !== null && !selection.eligibility.ready).length,
    missingCount: selections.filter(selection => selection.license === null).length,
  };
}

/** Provider-reported account defaults that a pass would inherit. Read-only. */
export type LicensePassProviderTerms = {
  licenseLeaseDefaultSharePercentage?: number | null;
  licenseLeaseDefaultDurationMonths?: number | null;
  licenseLeaseDefaultMinUptimePercentage?: number | null;
  licenseMarketplaceOn?: boolean | null;
} | null | undefined;

export type LicensePassTermRow = { key: string; label: string; value: string };

const NOT_REPORTED = "Not reported";

function percent(value: number | null | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? `${value}%` : NOT_REPORTED;
}

/**
 * Present the provider's own lease defaults beside the durable dispenser
 * settings. A missing value stays visibly "Not reported" instead of being
 * filled with a NodeHub guess.
 */
export function describeLicensePassTerms(terms: LicensePassProviderTerms): LicensePassTermRow[] {
  const duration = terms?.licenseLeaseDefaultDurationMonths;
  return [
    { key: "share", label: "Default ULO share", value: percent(terms?.licenseLeaseDefaultSharePercentage) },
    { key: "duration", label: "Default duration", value: typeof duration === "number" && Number.isFinite(duration) ? `${duration} ${duration === 1 ? "month" : "months"}` : NOT_REPORTED },
    { key: "uptime", label: "Default minimum uptime", value: percent(terms?.licenseLeaseDefaultMinUptimePercentage) },
    { key: "marketplace", label: "Marketplace listing", value: typeof terms?.licenseMarketplaceOn === "boolean" ? (terms.licenseMarketplaceOn ? "Visible" : "Hidden") : NOT_REPORTED },
  ];
}
