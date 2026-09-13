export function parseMicros(value: string | number | bigint | null | undefined): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value !== "string" || !/^-?\d{1,128}$/.test(value)) return null;
  return BigInt(value);
}

export function formatRewards(value?: string | number | bigint | null, locale = "en-US"): string {
  const micros = parseMicros(value);
  if (micros === null) return "—";
  // Round the final display, never the source value or intermediate totals.
  // Half cents round away from zero; rounded zero has no negative sign.
  const cents = ((micros < 0n ? -micros : micros) + 5000n) / 10000n;
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(cents / 100n);
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
  const fraction = (cents % 100n).toString().padStart(2, "0");
  return (micros < 0n && cents !== 0n ? "−" : "") + whole + decimal + fraction;
}

// Official 2026 ULO handbook, Withdrawal of Incentives: 1 UP = $1 USD.
// This is the documented reward denomination, not a crypto-market quote or
// the net proceeds of a withdrawal. See RewardValuationNote for provenance.
export function formatRewardsUsd(value?: string | number | bigint | null): string {
  const amount = formatRewards(value);
  return amount === "—" ? amount : amount.startsWith("−") ? "−$" + amount.slice(1) : "$" + amount;
}

// Date-only records are calendar days, not midnight in the user's time zone.
export function utcDay(value: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const timestamp = Date.parse(value + "T00:00:00.000Z");
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value ? timestamp : null;
}

export function formatDate(value?: string | null, locale = "en-US"): string {
  if (!value) return "—";
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (utcDay(value.slice(0, 10)) === null) return "—";
  const date = new Date(dateOnly ? value + "T00:00:00.000Z" : value);
  if (!Number.isFinite(date.valueOf())) return "—";
  return date.toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric", ...(dateOnly ? { timeZone: "UTC" } : {}) });
}
