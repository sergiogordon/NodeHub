const DAY_MS = 86_400_000;

/**
 * Derives a display-only remaining term from the provider's current lease end.
 * It is intentionally never used to authorize or submit a lease mutation.
 */
export function formatLeaseRemaining(endAt?: string | null, now = new Date()): string {
  if (!endAt || !Number.isFinite(Date.parse(endAt)) || !Number.isFinite(now.valueOf())) return "—";
  const days = (Date.parse(endAt) - now.valueOf()) / DAY_MS;
  return days <= 0 ? "Ended" : days.toFixed(2) + " days";
}
