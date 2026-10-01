// Explicit extension: this module is imported directly by the Node test runner,
// which resolves value imports only when the target file is named exactly.
import { parseMicros } from "./reward-format.ts";

export type LicenseDistribution = {
  unoPercentage: number;
  uloPercentage: number;
  source: "active-lease" | "license-default";
};

function validShare(value: number) {
  return Number.isFinite(value) && value >= 0 && value <= 100;
}

export function canEstimateUlo(distribution?: LicenseDistribution | null): distribution is LicenseDistribution {
  return Boolean(distribution && validShare(distribution.unoPercentage) && validShare(distribution.uloPercentage)
    && distribution.unoPercentage > 0 && distribution.unoPercentage + distribution.uloPercentage === 100);
}

// Use the recorded decimal percentages as exact ratios, including fractional
// shares. No floating-point multiplication of money is involved.
function decimalShare(value: number) {
  const [coefficient, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = coefficient.split(".");
  const scale = fraction.length - Number(exponent);
  return { units: BigInt(whole + fraction), scale };
}

/**
 * Convert the provider-reported UNO amount into a ULO estimate using the
 * license's current split. This is deliberately opt-in: the source values are
 * required to be UNO rewards by the caller. Aggregate RPC attribution is not
 * established by this helper. Label the result as a current-split estimate.
 */
export function deriveUloMicros(unoValue: string | number | bigint | null | undefined, distribution?: LicenseDistribution | null) {
  const unoMicros = parseMicros(unoValue);
  if (unoMicros === null || !canEstimateUlo(distribution)) return null;
  const uno = decimalShare(distribution.unoPercentage);
  const ulo = decimalShare(distribution.uloPercentage);
  const scale = Math.max(uno.scale, ulo.scale);
  const numerator = unoMicros * ulo.units * 10n ** BigInt(scale - ulo.scale);
  const denominator = uno.units * 10n ** BigInt(scale - uno.scale);
  const sign = numerator < 0n ? -1n : 1n;
  const absolute = numerator < 0n ? -numerator : numerator;
  return sign * ((absolute + denominator / 2n) / denominator);
}

export function shareLabel(view: "uno" | "ulo", distribution?: LicenseDistribution | null) {
  if (view === "uno") return "UNO · provider reported";
  if (!canEstimateUlo(distribution)) return "ULO · unavailable";
  return `ULO · estimate from current ${distribution.unoPercentage}/${distribution.uloPercentage} split`;
}
