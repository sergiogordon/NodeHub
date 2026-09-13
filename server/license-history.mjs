import { ProviderError } from "./provider-http.mjs";

const DAY = 86400000;
export const LICENSE_HISTORY_ROUTE = "/api/licenses/history";

export function parseLicenseHistoryQuery(params = new URLSearchParams(), now = Date.now()) {
  for (const key of params.keys()) {
    if (!["licenseId", "days"].includes(key) || params.getAll(key).length !== 1) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
  }
  const licenseId = params.get("licenseId");
  if (!licenseId || !/^[A-Za-z0-9_-]{1,128}$/.test(licenseId)) throw new ProviderError("LICENSE_SELECTOR_INVALID", 400);
  const days = params.get("days") ?? "30";
  if (!["1", "7", "30", "90", "365"].includes(days)) throw new ProviderError("HISTORY_RANGE_INVALID", 400);
  const end = Math.floor(now / DAY) * DAY;
  return Object.freeze({ licenseId, days: Number(days), startDate: new Date(end - (Number(days) - 1) * DAY).toISOString().slice(0, 10), endDate: new Date(end).toISOString().slice(0, 10) });
}

export function normalizeLicenseHistory(rows, range) {
  const seen = new Set();
  if (rows.length > range.days) throw new ProviderError("PROVIDER_HISTORY_INVALID", 502);
  return rows.map(row => {
    const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(row.date) ? Date.parse(row.date + "T00:00:00.000Z") : NaN;
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== row.date || row.date < range.startDate || row.date > range.endDate || seen.has(row.date)) throw new ProviderError("PROVIDER_HISTORY_INVALID", 502);
    seen.add(row.date);
    if (row.buckets.length > 64 || row.buckets.some(bucket => bucket.length > 160)) throw new ProviderError("PROVIDER_HISTORY_INVALID", 502);
    const buckets = [...new Set(row.buckets)].sort((a, b) => a.localeCompare(b));
    // Task buckets are descriptive provider categories, not an inferred
    // per-task count.
    return { date: row.date, uptime: row.uptime, amountMicros: String(row.sumMicros), allocationCount: row.allocationCount, buckets };
  }).sort((a, b) => a.date.localeCompare(b.date));
}
