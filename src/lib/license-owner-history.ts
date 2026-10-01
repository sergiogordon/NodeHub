import { parseMicros, utcDay } from "./reward-format.ts";
import { deriveUloMicros, type LicenseDistribution } from "./license-share.ts";
import type { LicenseHistoryData, ReadEnvelope } from "./bff-client.ts";

export type OwnerRewardsPage = {
  source: "upstream" | "synthetic-fixture";
  licenseId: string; days: number; startDate: string; endDate: string;
  page: number; nextPage: number | null; examinedIds: string[];
  allocations: Array<{ id: string; amountMicros: string; completedAt: string | null }>;
};

function invalid(): never { throw new Error("Owner reward history is incomplete or could not be verified. Retry to load a fresh estimate."); }

function completedDay(value: string | null) {
  if (typeof value !== "string") return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return utcDay(value) === null ? null : value;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
  if (!match) return null;
  const instant = Date.parse(value);
  const offset = match[2] === "Z" ? 0 : (match[3] === "-" ? -1 : 1) * (Number(match[4]) * 60 + Number(match[5]));
  if (!Number.isFinite(instant) || new Date(instant + offset * 60000).toISOString().slice(0, 19) !== match[1]) return null;
  return new Date(instant).toISOString().slice(0, 10);
}

/** A bounded complete walk, with duplicate/cursor checks and a final head read. */
export async function readOwnerHistory(licenseId: string, days: number, readPage: (page: number) => Promise<ReadEnvelope<OwnerRewardsPage>>, signal?: AbortSignal): Promise<ReadEnvelope<LicenseHistoryData>> {
  const seen = new Set<string>();
  const daily = new Map<string, { amount: bigint; count: number }>();
  let head: OwnerRewardsPage | null = null;
  let lastEnvelope: ReadEnvelope<OwnerRewardsPage> | null = null;
  const validate = (envelope: ReadEnvelope<OwnerRewardsPage>, page: number) => {
    const data = envelope.data;
    if (envelope.state !== "ok" || envelope.sources.some(source => source.state !== "ok") || !data || data.licenseId !== licenseId || data.days !== days || data.page !== page || !["upstream", "synthetic-fixture"].includes(data.source)) invalid();
    const start = utcDay(data.startDate), end = utcDay(data.endDate);
    if (start === null || end === null || end - start !== (days - 1) * 86400000) invalid();
    if (head && (data.source !== head.source || data.startDate !== head.startDate || data.endDate !== head.endDate)) invalid();
    if (!Array.isArray(data.examinedIds) || data.examinedIds.length > 20 || data.examinedIds.some(id => typeof id !== "string" || !id) || new Set(data.examinedIds).size !== data.examinedIds.length) invalid();
    if (data.nextPage !== (data.examinedIds.length === 20 ? page + 1 : null) || page > 500 || data.nextPage === 501) invalid();
    if (!Array.isArray(data.allocations) || data.allocations.length > data.examinedIds.length) invalid();
    return data;
  };
  for (let page = 1; ; page += 1) {
    signal?.throwIfAborted();
    const envelope = await readPage(page);
    const data = validate(envelope, page);
    head ??= data;
    lastEnvelope = envelope;
    for (const id of data.examinedIds) { if (seen.has(id)) invalid(); seen.add(id); }
    const ownerIds = new Set<string>();
    for (const row of data.allocations) {
      if (!row || !data.examinedIds.includes(row.id) || ownerIds.has(row.id)) invalid();
      ownerIds.add(row.id);
      const amount = parseMicros(row.amountMicros);
      if (amount === null) invalid();
      const date = completedDay(row.completedAt);
      if (date === null) { if (amount !== 0n) invalid(); continue; }
      if (date < data.startDate || date > data.endDate) continue;
      const previous = daily.get(date) ?? { amount: 0n, count: 0 };
      daily.set(date, { amount: previous.amount + amount, count: previous.count + 1 });
    }
    if (data.nextPage === null) break;
  }
  signal?.throwIfAborted();
  const confirmation = validate(await readPage(1), 1);
  if (JSON.stringify([confirmation.examinedIds, confirmation.allocations, confirmation.nextPage]) !== JSON.stringify([head!.examinedIds, head!.allocations, head!.nextPage])) invalid();
  return { ...lastEnvelope!, data: { source: head!.source, licenseId, days, startDate: head!.startDate, endDate: head!.endDate,
    daily: [...daily].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, amountMicros: String(value.amount), allocationCount: value.count, uptime: null, buckets: [] })), fetchedAt: new Date().toISOString() } };
}

/** Keep the supplied uptime records; only confirmed owner allocations supply money. */
export function estimateOwnerHistory(owner: LicenseHistoryData, reported: LicenseHistoryData | null, distribution: LicenseDistribution): LicenseHistoryData {
  const reportedRows = reported?.licenseId === owner.licenseId && reported.days === owner.days && reported.startDate === owner.startDate && reported.endDate === owner.endDate ? reported.daily : [];
  const byDate = new Map(reportedRows.map(row => [row.date, { ...row, amountMicros: "0", allocationCount: 0, buckets: [] as string[] }]));
  for (const row of owner.daily) byDate.set(row.date, { ...row, uptime: byDate.get(row.date)?.uptime ?? null });
  return { ...owner, daily: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map(row => ({ ...row, amountMicros: deriveUloMicros(row.amountMicros, distribution)?.toString() ?? "" })) };
}
