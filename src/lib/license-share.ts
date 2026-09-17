// Explicit extension: this module is imported directly by the Node test runner,
// which resolves value imports only when the target file is named exactly.
import { parseMicros } from "./reward-format.ts";

export type LicenseDistribution = {
  unoPercentage: number;
  uloPercentage: number;
  source: "active-lease" | "license-default";
};

function validShare(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 100;
}

/**
 * Convert the provider-reported UNO amount into a ULO estimate using the
 * license's current split. This is deliberately opt-in: the source values are
 * already UNO rewards, so callers must label the returned ULO value as an
 * estimate and must not use it for accounting or filtering without that label.
 */
export function deriveUloMicros(unoValue: string | number | bigint | null | undefined, distribution?: LicenseDistribution | null) {
  const unoMicros = parseMicros(unoValue);
  if (unoMicros === null || !distribution || !validShare(distribution.unoPercentage) || !validShare(distribution.uloPercentage) || distribution.unoPercentage <= 0) return null;
  const numerator = unoMicros * BigInt(distribution.uloPercentage);
  const denominator = BigInt(distribution.unoPercentage);
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  return sign * ((absolute + denominator / 2n) / denominator);
}

export function shareLabel(view: "uno" | "ulo", distribution?: LicenseDistribution | null) {
  if (view === "uno") return "UNO · provider reported";
  if (!distribution || !validShare(distribution.unoPercentage) || !validShare(distribution.uloPercentage)) return "ULO · unavailable";
  return `ULO · estimate from ${distribution.unoPercentage}/${distribution.uloPercentage} split`;
}
