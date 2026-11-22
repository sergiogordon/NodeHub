// Small display helpers shared by the lease cards.
export const POLL_MS = 2500;

export function formatDay(value: string | null | undefined): string {
  if (!value) return "—";
  // A plain date names a UTC day; shown in local time it would slip to the day before.
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric", ...(value.length === 10 ? { timeZone: "UTC" } : {}) }) : "—";
}
export const shortId = (id: string) => (id.length > 12 ? `${id.slice(0, 8)}…${id.slice(-3)}` : id);
export const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
export const percent = (done: number, total: number) => (total > 0 ? Math.max(0, Math.min(100, Math.round((done / total) * 100))) : 0);
