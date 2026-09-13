// Unetwork's statistics_license_performance UI renders uptime7d * 100.
// Reject unknown/out-of-range values rather than mislabeling them as zero.
export function formatRatioPercent(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? (value * 100).toFixed(2) + "%"
    : "—";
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
