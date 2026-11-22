import { useEffect, useMemo, useState } from "react";
import { getTaskAllocations, type TaskAllocationPage } from "./bff-client";
import { startResourceRead, type Resource } from "./resource-state";
import { pollTaskReady } from "./task-resources";
import { parseMicros } from "./reward-format";

const DAY_MS = 86_400_000;
// The allocation window covers seven Central Time days, so the UTC days inside
// it that are certainly whole are the five before today.
const COVERED_CLOSED_DAYS = 5;

export type LicenseDayRewards = { date: string; byLicense: ReadonlyMap<string, number> };
export type LicenseDayState = { status: "idle" | "loading" | "ready" | "unavailable"; rewards: LicenseDayRewards | null };

const utcDate = (time: number) => new Date(time).toISOString().slice(0, 10);

/**
 * Rewards per license for the last full UTC day that has any recorded rewards.
 *
 * The provider's per-license 24H value covers the current, still open UTC day
 * and reads zero through most of it. This sums the account's own allocation rows
 * by completion date instead, the same rows the Tasks page totals. A truncated
 * or incomplete export, a row without a usable amount or date, or no recorded
 * day in the covered range answers null rather than a partial figure.
 */
export function lastFullDayRewards(page: Pick<TaskAllocationPage, "state" | "allocations" | "totalCount" | "truncated"> | null | undefined, now: number): LicenseDayRewards | null {
  if (!page || page.state !== "ready" || page.truncated || page.allocations.length !== page.totalCount) return null;
  const today = Math.floor(now / DAY_MS) * DAY_MS;
  const days = new Map<string, Map<string, bigint>>();
  const seen = new Set<string>();
  for (const row of page.allocations) {
    const time = Date.parse(row.completedAt || row.createdAt);
    const micros = parseMicros(row.amountMicros);
    if (!Number.isFinite(time) || micros === null) return null;
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    if (time >= today || time < today - COVERED_CLOSED_DAYS * DAY_MS) continue;
    const date = utcDate(time);
    const day = days.get(date) ?? new Map<string, bigint>();
    if (row.licenseId) day.set(row.licenseId, (day.get(row.licenseId) ?? 0n) + micros);
    days.set(date, day);
  }
  const date = [...days].filter(([, day]) => [...day.values()].some(micros => micros > 0n)).map(([key]) => key).sort().at(-1);
  if (!date) return null;
  const byLicense = new Map<string, number>();
  for (const [license, micros] of days.get(date)!) {
    const amount = Number(micros);
    if (!Number.isSafeInteger(amount)) return null;
    byLicense.set(license, amount);
  }
  return { date, byLicense };
}

/** Replaces the 24H figure on complete performance rows; a license with no rows that day earned nothing. */
export function withDayRewards<T extends { licenseId?: string | null; ups24hMicros: number }>(rows: T[], rewards: LicenseDayRewards | null): T[] {
  if (!rewards) return rows;
  return rows.map(row => row.licenseId ? { ...row, ups24hMicros: rewards.byLicense.get(row.licenseId) ?? 0 } : row);
}

export function dayRewardsLabel(date: string) {
  return new Date(`${date}T00:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function useLicenseDayRewards(identity: string | null | undefined, revision: number, onUnauthorized?: () => void): LicenseDayState {
  const scoped = Boolean(identity) && identity !== "signed-out";
  const key = `license-day-rewards:${identity ?? "anonymous"}:${revision}`;
  const [resource, setResource] = useState<Resource<TaskAllocationPage> | null>(null);
  useEffect(() => {
    if (!scoped) return;
    return startResourceRead(key, signal => pollTaskReady(inner => getTaskAllocations({ window: "7d", exportAll: true }, undefined, inner), signal), setResource, onUnauthorized);
  }, [key, onUnauthorized, scoped]);
  const current = scoped && resource?.identity === key ? resource : null;
  const data = current?.data ?? null;
  const rewards = useMemo(() => lastFullDayRewards(data, Date.now()), [data]);
  if (!scoped) return { status: "idle", rewards: null };
  if (rewards) return { status: "ready", rewards };
  return { status: !current || (current.loading && !data) ? "loading" : "unavailable", rewards: null };
}
