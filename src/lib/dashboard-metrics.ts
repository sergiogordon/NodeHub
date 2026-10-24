import type { DashboardSummary, FleetPerformanceScan, LicenseInventorySnapshot, StatisticsOverview } from "./bff-client";
import type { DashboardWidget } from "./dashboard-schema.mjs";
import { formatPostedDailyTotal, formatRewardsUsd, formatTimestampUtc, parseMicros } from "./reward-format";
import { formatUptime } from "./uptime-format";

export type MetricValue = { value: string; detail: string; source: string; observedAt?: string; unavailable?: boolean; href?: string };
export type PerformanceRow = StatisticsOverview["licensePerformance"][number];
export const rewardDefinitions = [
  { type: "available", field: "balanceMicros", label: "Available rewards", source: "rewards.balance", details: ["USD reward value", "Redeemable now"] },
  { type: "pending", field: "pendingMicros", label: "Pending rewards", source: "rewards.allocations-summary", details: ["Allocations that have not completed"] },
  { type: "recorded", field: "recordedMicros", label: "Lifetime recorded rewards", source: "rewards.allocations-summary", details: ["USD · before withdrawal fees", "Recorded, not necessarily paid"] },
] as const;
export function rewardBalanceItems(data: DashboardSummary, missing: string[]) {
  return rewardDefinitions.map(def => ({
    label: def.label,
    value: formatRewardsUsd(missing.includes(def.source) ? null : data[def.field]),
    details: missing.includes(def.source) ? ["Temporarily unavailable", ...def.details.slice(1)] : [...def.details],
  }));
}
function uptimeFraction(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) return value;
  if (typeof value === "string" && /^(?:0|1|0?\.\d+)$/.test(value)) {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) return parsed;
  }
  return null;
}
export function observationLabel(value?: string | null) {
  return value && Number.isFinite(Date.parse(value)) ? formatTimestampUtc(value) + " UTC" : "Observation time unavailable";
}
export function scopeHref(widget: DashboardWidget) {
  const params = new URLSearchParams();
  if (widget.scope.kind === "license" && widget.scope.id) params.set("license", widget.scope.id);
  if (widget.scope.kind === "node" && widget.scope.id) params.set("q", widget.scope.id);
  // Nodes has no verified group deep-link contract. Keep group widgets on the
  // supported, unscoped route instead of implying that its text search matches
  // group membership.
  if (widget.status && widget.status !== "all") params.set("filter", widget.status);
  return "#/nodes" + (params.size ? "?" + params : "");
}
export function inventoryComplete(inventory?: LicenseInventorySnapshot | null) {
  return inventory?.coverage.state === "complete" && inventory.coverage.detailsComplete !== false;
}
export function scopedPerformance(widget: DashboardWidget, scan?: FleetPerformanceScan | null): { rows: PerformanceRow[] | null; reason?: string } {
  if (!scan || scan.coverage !== "complete" || scan.rows.length !== scan.totalLicenses || new Set(scan.rows.map(row => row.licenseId)).size !== scan.totalLicenses || scan.rows.some(row => !row.licenseId)) return { rows: null, reason: "Refresh fleet to load a complete analysis." };
  if (widget.scope.kind === "group" && (scan.metadataCoverage?.groups !== "complete" || scan.rows.some(row => row.groups == null))) return { rows: null, reason: "Group membership is incomplete. Refresh fleet to retry." };
  let rows = scan.rows.filter(row => widget.scope.kind === "account" || (widget.scope.kind === "license" ? row.licenseId === widget.scope.id : widget.scope.kind === "node" ? row.nodeId === widget.scope.id : row.groups?.some(group => group.id === widget.scope.id)));
  if (widget.scope.kind !== "account" && rows.length === 0) return { rows: null, reason: "This selection is no longer available. Configure the widget to choose another." };
  const filter = widget.status;
  if (filter && filter !== "all") {
    const field = filter === "earning" ? "ups7dMicros" : filter === "zero-uptime" ? "uptime7d" : filter === "unassigned" ? "nodeId" : filter;
    if (field !== "nodeId" && rows.some(row => row[field as keyof PerformanceRow] == null)) return { rows: null, reason: "The selected filter has missing observations." };
    rows = rows.filter(row => filter === "flagged" ? row.flagged === true : filter === "bound" ? row.bound === true : filter === "leased" ? row.leased === true : filter === "unassigned" ? !row.nodeId : filter === "earning" ? row.ups7dMicros > 0 : row.uptime7d === 0);
  }
  return { rows };
}
export function rewardField(range = "7D"): "ups24hMicros" | "ups7dMicros" | "ups30dMicros" | "upsAllMicros" {
  return range === "1D" || range === "24H" ? "ups24hMicros" : range === "30D" ? "ups30dMicros" : range === "All" ? "upsAllMicros" : "ups7dMicros";
}
export function metricValue(widget: DashboardWidget, data: DashboardSummary, missing: string[], scan?: FleetPerformanceScan | null): MetricValue {
  const base = { source: "Account summary", observedAt: data.fetchedAt, href: "#/rewards" };
  if (widget.type === "total-rewards") {
    const available = missing.includes("rewards.balance") ? null : parseMicros(data.balanceMicros);
    const pending = missing.includes("rewards.allocations-summary") ? null : parseMicros(data.pendingMicros);
    const unavailable = available === null || pending === null;
    return {
      ...base,
      value: formatRewardsUsd(unavailable ? null : available + pending),
      detail: unavailable ? "Temporarily unavailable" : "Available + pending rewards",
      unavailable,
    };
  }
  const reward = rewardDefinitions.find(def => def.type === widget.type);
  if (reward) {
    const unavailable = missing.includes(reward.source) || data[reward.field] == null;
    return { ...base, value: formatRewardsUsd(unavailable ? null : data[reward.field]), detail: unavailable ? "Temporarily unavailable" : reward.details.at(-1)!, unavailable };
  }
  const windowField = widget.type === "today" ? "todayMicros" : widget.type === "week" ? "thisWeekMicros" : "last7DaysMicros";
  if (["today", "week", "seven-days"].includes(widget.type)) {
    const value = missing.includes("rewards.daily-statistics") ? null : data.rewardWindows?.[windowField];
    const postedToday = widget.type === "today";
    return { ...base, value: postedToday ? formatPostedDailyTotal(value) : formatRewardsUsd(value), detail: postedToday ? "Current UTC day · 0 until the daily batch posts" : widget.type === "week" ? "Current UTC week" : "Last 7 UTC days", unavailable: value == null };
  }
  if (["licenses", "active", "bound", "leased"].includes(widget.type)) {
    const field = widget.type === "licenses" ? "totalLicensesCount" : widget.type === "active" ? "activeLicensesCount" : widget.type === "bound" ? "boundLicensesCount" : "leasedLicensesCount";
    const value = data.licenseSummary?.[field];
    return { ...base, href: "#/licenses", value: value == null ? "—" : value.toLocaleString(), detail: "Licenses on this account", unavailable: value == null };
  }
  const scoped = scopedPerformance(widget, scan);
  const fleetBase = { source: "Complete fleet analysis", observedAt: scan?.fetchedAt, href: scopeHref(widget) };
  if (!scoped.rows) return { ...fleetBase, value: "—", detail: scoped.reason!, unavailable: true };
  const rows = scoped.rows;
  const detail = rows.length.toLocaleString() + " licenses in scope";
  if (widget.type === "fleet-count") return { ...fleetBase, value: rows.length.toLocaleString(), detail };
  if (widget.type === "average-per-license") {
    const field = rewardField(widget.range);
    const valid = rows.every(row => parseMicros(row[field]) !== null);
    if (!valid) return { ...fleetBase, value: "—", detail: widget.range + " · reward observations are incomplete", unavailable: true };
    const earningRows = rows.filter(row => (parseMicros(row[field]) ?? 0n) > 0n);
    if (!earningRows.length) return { ...fleetBase, value: "—", detail: widget.range + " · no earning licenses", unavailable: true };
    const totalMicros = earningRows.reduce((sum, row) => sum + (parseMicros(row[field]) ?? 0n), 0n);
    const count = BigInt(earningRows.length);
    const averageCents = (totalMicros + count * 5000n) / (count * 10000n);
    return { ...fleetBase, value: formatRewardsUsd(averageCents * 10000n), detail: widget.range + " · " + earningRows.length.toLocaleString() + " earning licenses" };
  }
  if (widget.type === "flagged") {
    const valid = rows.every(row => typeof row.flagged === "boolean");
    return { ...fleetBase, value: valid ? rows.filter(row => row.flagged).length.toLocaleString() : "—", detail: valid ? detail : "Flag status unavailable for some licenses", unavailable: !valid };
  }
  if (widget.type.startsWith("uptime-")) {
    const values = rows.map(row => uptimeFraction(row.uptime7d)).filter((value): value is number => value !== null);
    const value = values.length ? widget.type === "uptime-average" ? values.reduce((a, v) => a + v, 0) / values.length : values.reduce((a, v) => widget.type === "uptime-lowest" ? Math.min(a, v) : Math.max(a, v)) : null;
    return { ...fleetBase, value: formatUptime(value), detail: values.length + " of " + rows.length + " licenses with uptime observations", unavailable: value === null };
  }
  const field = rewardField(widget.range);
  const amounts = rows.map(row => parseMicros(row[field]));
  const valid = amounts.every(amount => amount !== null);
  const total = valid ? amounts.reduce((sum, amount) => sum + (amount ?? 0n), 0n) : null;
  return { ...fleetBase, value: !valid ? "—" : widget.type === "earning" ? amounts.filter(amount => (amount ?? 0n) > 0n).length.toLocaleString() : formatRewardsUsd(total), detail: valid ? widget.range + " · " + detail : "Reward observations are incomplete", unavailable: !valid };
}
