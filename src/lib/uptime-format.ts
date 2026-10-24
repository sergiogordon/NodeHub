// Unetwork's statistics_license_performance UI renders uptime7d * 100.
// Reject unknown/out-of-range values rather than mislabeling them as zero.
function ratio(value: number | string | null | undefined): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^(?:0|1|0?\.\d+)$/.test(value)) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function formatRatioPercent(value: number | string | null | undefined): string {
  const parsed = ratio(value);
  return parsed !== null && parsed >= 0 && parsed <= 1 ? (parsed * 100).toFixed(2) + "%" : "—";
}

export function formatUptime(value: number | null | undefined): string {
  return formatRatioPercent(value);
}

export function formatUptimeCompliance(reported: number | null | undefined, requiredPercentage: number | null | undefined): string {
  if (typeof reported !== "number" || !Number.isFinite(reported) || reported < 0 || reported > 1) return "Not reported";
  if (typeof requiredPercentage !== "number" || !Number.isFinite(requiredPercentage) || requiredPercentage < 0 || requiredPercentage > 100) return "Requirement not reported";
  return reported * 100 >= requiredPercentage
    ? `Meets ${requiredPercentage.toFixed(2)}% minimum`
    : `Below ${requiredPercentage.toFixed(2)}% minimum`;
}
