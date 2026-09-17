import type { LicenseRecord } from "./bff-client";

export type LicenseNavigation = {
  previous: LicenseRecord | null;
  next: LicenseRecord | null;
  position: number;
  total: number;
};

/**
 * Keep detail traversal deterministic even when the provider returns pages in
 * a different order. The inventory's default sort is alias, with the license
 * ID as a stable tie-breaker; filters remain owned by the mounted inventory.
 */
export function orderLicenseRecords(records: readonly LicenseRecord[]) {
  return records
    .slice()
    .sort((left, right) => (left.alias ?? "").localeCompare(right.alias ?? "") || left.id.localeCompare(right.id));
}

export function licenseNavigation(records: readonly LicenseRecord[], licenseId: string | null | undefined, options?: { preserveOrder?: boolean }): LicenseNavigation {
  const ordered = options?.preserveOrder ? records.slice() : orderLicenseRecords(records);
  const index = licenseId == null ? -1 : ordered.findIndex(record => record.id === licenseId);
  return {
    previous: index > 0 ? ordered[index - 1] : null,
    next: index >= 0 && index < ordered.length - 1 ? ordered[index + 1] : null,
    position: index >= 0 ? index + 1 : 0,
    total: ordered.length,
  };
}
