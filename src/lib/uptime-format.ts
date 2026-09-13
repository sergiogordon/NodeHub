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
