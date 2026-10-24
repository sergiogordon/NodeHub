export function parseMicros(value: string | number | bigint | null | undefined): bigint | null {
  if (typeof value === "bigint") return value;
  if (typeof value === "number") return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value !== "string" || !/^-?\d{1,128}$/.test(value)) return null;
  return BigInt(value);
}

function roundedCents(value: string | number | bigint | null | undefined) {
  const micros = parseMicros(value);
  if (micros === null) return null;
  const absolute = micros < 0n ? -micros : micros;
  return { micros, cents: (absolute + 5000n) / 10000n };
}

function decimalSeparator(locale: string) {
  return new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === "decimal")?.value ?? ".";
}

function formatHundredths(value: bigint, negative: boolean, locale: string, suffix = "") {
  const whole = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(value / 100n);
  const fraction = (value % 100n).toString().padStart(2, "0");
  return (negative && value !== 0n ? "−" : "") + whole + decimalSeparator(locale) + fraction + suffix;
}

export function formatRewards(value?: string | number | bigint | null, locale = "en-US"): string {
  const rounded = roundedCents(value);
  if (rounded === null) return "—";
  // Round the final display, never the source value or intermediate totals.
  // Half cents round away from zero; rounded zero has no negative sign.
  return formatHundredths(rounded.cents, rounded.micros < 0n, locale);
}

// Official 2026 ULO handbook, Withdrawal of Incentives: 1 UP = $1 USD.
// This is the documented reward denomination, not a crypto-market quote or
// the net proceeds of a withdrawal. See RewardValuationNote for provenance.
export function formatRewardsUsd(value?: string | number | bigint | null): string {
  const amount = formatRewards(value);
  return amount === "—" ? amount : amount.startsWith("−") ? "−$" + amount.slice(1) : "$" + amount;
}

// The provider's current UTC-day total stays 0 until that day's batch posts.
// A card must not present that unpublished zero as earnings.
export function formatPostedDailyTotal(value?: string | number | bigint | null): string {
  const micros = parseMicros(value);
  if (micros === null) return "—";
  if (micros === 0n) return "Not posted yet";
  return formatRewardsUsd(micros);
}

// Compact chart labels stay exact by scaling rounded cents with BigInt rather
// than converting the source amount to JavaScript Number. The suffix is a
// display unit only; the underlying value remains the original micro amount.
export function formatCompactRewardsUsd(value?: string | number | bigint | null, locale = "en-US"): string {
  const rounded = roundedCents(value);
  if (rounded === null) return "—";
  const units = [
    { cents: 100000000000000000n, suffix: "Q" },
    { cents: 100000000000000n, suffix: "T" },
    { cents: 100000000000n, suffix: "B" },
    { cents: 100000000n, suffix: "M" },
    { cents: 100000n, suffix: "K" },
  ];
  const unit = units.find(candidate => rounded.cents >= candidate.cents);
  if (!unit) return formatRewardsUsd(value);
  const scaledHundredths = (rounded.cents * 100n + unit.cents / 2n) / unit.cents;
  const amount = formatHundredths(scaledHundredths, false, locale, unit.suffix);
  return rounded.micros < 0n && scaledHundredths !== 0n ? "−$" + amount : "$" + amount;
}

/**
 * The shortest honest label for a bar: cents under $10, whole dollars under
 * $1,000, then one decimal of k/M/B/T/Q (dropped from three digits on).
 * Scaled with BigInt so a large amount never passes through a float.
 */
export function formatBarValueUsd(value?: string | number | bigint | null): string {
  const rounded = roundedCents(value);
  if (rounded === null) return "—";
  const sign = rounded.micros < 0n && rounded.cents !== 0n ? "−$" : "$";
  if (rounded.cents < 1000n) return sign + (rounded.cents / 100n).toString() + "." + (rounded.cents % 100n).toString().padStart(2, "0");
  const whole = (rounded.cents + 50n) / 100n;
  if (whole < 1000n) return sign + whole.toString();
  const units = [{ size: 1000n, suffix: "k" }, { size: 1000000n, suffix: "M" }, { size: 1000000000n, suffix: "B" }, { size: 1000000000000n, suffix: "T" }, { size: 1000000000000000n, suffix: "Q" }];
  for (const [index, unit] of units.entries()) {
    const tenths = (whole * 10n + unit.size / 2n) / unit.size;
    if (tenths >= 10000n && index < units.length - 1) continue;
    const text = tenths < 1000n ? (tenths % 10n === 0n ? (tenths / 10n).toString() : `${tenths / 10n}.${tenths % 10n}`) : ((whole + unit.size / 2n) / unit.size).toString();
    return sign + text + unit.suffix;
  }
  return sign + whole.toString();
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

/**
 * Formats provider observation times without silently converting UTC evidence
 * into the browser's local timezone. An invalid or missing timestamp is
 * unavailable rather than a fabricated date.
 */
export function formatTimestampUtc(value?: string | null, locale = "en-US"): string {
  if (!value) return "—";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";
  return new Date(timestamp).toLocaleString(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  });
}
