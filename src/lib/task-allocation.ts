/**
 * The provider uses `availableAt` as the only observable unlock signal for a
 * reward allocation. A future, parseable timestamp means the amount is earned
 * but is not available to withdraw yet. `completedAt` alone must not override
 * that signal (Extended Telemetry allocations can carry both timestamps).
 */
export type AllocationAvailability =
  | { state: "future"; at: string }
  | { state: "past"; at: string }
  | { state: "missing" | "null" | "invalid"; at: null };

export function allocationAvailability(value: string | null | undefined, now = Date.now()): AllocationAvailability {
  if (value === undefined) return { state: "missing", at: null };
  if (value === null) return { state: "null", at: null };
  if (value.trim() === "") return { state: "invalid", at: null };
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return { state: "invalid", at: null };
  const at = new Date(timestamp).toISOString();
  return timestamp > now ? { state: "future", at } : { state: "past", at };
}

export function isPendingUnlock(value: string | null | undefined, now = Date.now()): boolean {
  return allocationAvailability(value, now).state === "future";
}

export type TaskAllocationStatus = "Pending unlock" | "Completed" | "Available" | "Pending";

export function taskAllocationStatus(row: { completedAt?: string | null; availableAt?: string | null }, now = Date.now()): TaskAllocationStatus {
  // A future availability timestamp is authoritative even when the provider
  // has also stamped the allocation as completed.
  if (isPendingUnlock(row.availableAt, now)) return "Pending unlock";
  if (row.completedAt) return "Completed";
  if (allocationAvailability(row.availableAt, now).state === "past") return "Available";
  return "Pending";
}

/** The Tasks list uses two statuses. A future `availableAt` is pending; every other row is completed. */
export function allocationUnlockStatus(row: { availableAt?: string | null }, now = Date.now()): "Pending unlock" | "Completed" {
  return isPendingUnlock(row.availableAt, now) ? "Pending unlock" : "Completed";
}

export function unlockLabel(row: { availableAt?: string | null }, now = Date.now()): string | null {
  const availability = allocationAvailability(row.availableAt, now);
  return availability.state === "future" ? availability.at : null;
}

export function unlockDayLabel(value: string, locale = "en-US"): string | null {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  return new Date(timestamp).toLocaleDateString(locale, { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}
