export type SupportWindow = { hours: 48 | 72; startAt: string; endAt: string };
export type SupportFact<T> = { state: "available" | "unknown"; value: T | null; reason?: string; source?: string; scope?: string; readAt?: string; observedAt?: string | null };
export type SupportDailyRow = { date: string; uptime: number | null; rewardMicros: string; allocationCount: number; recordedTaskBuckets: string[] };
export type SupportWithdrawal = { amountMicros: string; requestedAt: string; completedAt: string | null; failedAt: string | null; status: "completed" | "failed" | "pending" };
export type SupportDataView = {
  version: 1; conversationWindow: SupportWindow;
  dailyLicense: SupportFact<SupportDailyRow[]> & { measurementWindow: { startDate: string; endDate: string; timezone: "UTC"; granularity: "calendar_day"; currentDayMayBePartial: true } };
  ownerAccount: { kyc: SupportFact<{ status: string | null; isVerified: boolean | null; isBlocked: boolean | null; updatedAt: string | null; verifiedAt: string | null }>; withdrawals: SupportFact<SupportWithdrawal[]> & { historyPartial: boolean } };
  ulo: { earnings: SupportFact<null>; kyc: SupportFact<null>; withdrawals: SupportFact<null>; taskInventory: SupportFact<null> };
};

const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const time = (value: unknown): value is string => typeof value === "string" && value.length <= 40 && Number.isFinite(Date.parse(value));
const amount = (value: unknown) => typeof value === "string" && /^-?\d{1,128}$/.test(value);
const code = (value: unknown) => typeof value === "string" && /^[A-Z_]{1,96}$/.test(value);
export function validSupportWindow(value: unknown): value is SupportWindow {
  return record(value) && (value.hours === 48 || value.hours === 72) && time(value.startAt) && time(value.endAt) && Date.parse(value.endAt) - Date.parse(value.startAt) === value.hours * 3600000;
}

function fact(value: unknown, scope: string, validate: (value: unknown) => boolean) {
  return record(value) && (value.state === "unknown" && value.value === null && code(value.reason)
    || value.state === "available" && value.scope === scope && typeof value.source === "string" && value.source.length <= 96 && time(value.readAt) && validate(value.value));
}

export function validSupportData(value: unknown): value is SupportDataView {
  if (!record(value) || value.version !== 1 || !validSupportWindow(value.conversationWindow) || !record(value.dailyLicense) || !record(value.ownerAccount) || !record(value.ulo)) return false;
  const window = value.conversationWindow;
  const measurement = value.dailyLicense.measurementWindow;
  if (!record(measurement) || measurement.startDate !== window.startAt.slice(0, 10) || measurement.endDate !== window.endAt.slice(0, 10) || measurement.timezone !== "UTC" || measurement.granularity !== "calendar_day" || measurement.currentDayMayBePartial !== true) return false;
  if (!fact(value.dailyLicense, "authenticated_uno_license_view", rows => Array.isArray(rows) && rows.length <= window.hours / 24 + 1 && new Set(rows.map(row => record(row) ? row.date : null)).size === rows.length && rows.every(row => record(row)
    && typeof row.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && row.date >= String(measurement.startDate) && row.date <= String(measurement.endDate)
    && (row.uptime === null || typeof row.uptime === "number" && Number.isFinite(row.uptime) && row.uptime >= 0 && row.uptime <= 1)
    && amount(row.rewardMicros) && Number.isSafeInteger(row.allocationCount) && Number(row.allocationCount) >= 0
    && Array.isArray(row.recordedTaskBuckets) && row.recordedTaskBuckets.length <= 64 && row.recordedTaskBuckets.every(bucket => typeof bucket === "string" && bucket.length <= 160)))) return false;
  if (!fact(value.ownerAccount.kyc, "uno_owner_account", kyc => kyc === null || record(kyc)
    && (kyc.status === null || typeof kyc.status === "string" && /^[a-z_]{1,32}$/.test(kyc.status))
    && [kyc.isVerified, kyc.isBlocked].every(flag => flag === null || typeof flag === "boolean")
    && [kyc.updatedAt, kyc.verifiedAt].every(stamp => stamp === null || time(stamp)))) return false;
  if (!record(value.ownerAccount.withdrawals) || typeof value.ownerAccount.withdrawals.historyPartial !== "boolean"
    || !fact(value.ownerAccount.withdrawals, "uno_owner_account", rows => Array.isArray(rows) && rows.length <= 20 && rows.every(row => record(row)
      && amount(row.amountMicros) && time(row.requestedAt) && [row.completedAt, row.failedAt].every(stamp => stamp === null || time(stamp))
      && ["completed", "failed", "pending"].includes(String(row.status))))) return false;
  const ulo = value.ulo;
  return ["earnings", "kyc", "withdrawals", "taskInventory"].every(key => fact(ulo[key], "ulo_account", () => false));
}
