const ROUTE = "/api/owner-beta/schedule";
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export type OwnerBetaSchedule = {
  enabled: boolean; revision: string | null; executionContext: "owner-beta-native";
  nextMessageRun: string | null; scheduleTimezone: "America/Chicago";
  executionAvailable: boolean; executionGateCode: string | null; cutoverRevision?: string;
};
export class OwnerBetaScheduleError extends Error {
  status: number;
  constructor(status: number) { super("Owner beta schedule could not be verified"); this.status = status; }
}
async function request(body: { enabled: boolean; expectedRevision: string | null; mutationId: string } | undefined, signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<OwnerBetaSchedule> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  requestSignal.throwIfAborted();
  const response = await fetcher(ROUTE, { method: body ? "POST" : "GET", credentials: "same-origin", cache: "no-store", redirect: "error", signal: requestSignal,
    headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new OwnerBetaScheduleError(response.status);
  let result;
  try { result = await response.json(); } catch { throw new OwnerBetaScheduleError(502); }
  const value = result?.data;
  if (result?.version !== 1 || result?.route !== ROUTE || result?.state !== "ok" || !value || typeof value.enabled !== "boolean"
    || !(value.revision === null || typeof value.revision === "string" && UUID.test(value.revision))
    || value.executionContext !== "owner-beta-native" || value.scheduleTimezone !== "America/Chicago" || typeof value.executionAvailable !== "boolean"
    || !(value.executionGateCode === null || typeof value.executionGateCode === "string" && /^[A-Z0-9_]{1,96}$/.test(value.executionGateCode))
    || !(value.nextMessageRun === null || typeof value.nextMessageRun === "string" && /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value.nextMessageRun) && Number.isFinite(Date.parse(value.nextMessageRun)))
    || value.cutoverRevision !== undefined && (typeof value.cutoverRevision !== "string" || !UUID.test(value.cutoverRevision))) throw new OwnerBetaScheduleError(502);
  return { enabled: value.enabled, revision: value.revision, executionContext: value.executionContext, nextMessageRun: value.nextMessageRun,
    scheduleTimezone: value.scheduleTimezone, executionAvailable: value.executionAvailable, executionGateCode: value.executionGateCode,
    ...(value.cutoverRevision !== undefined ? { cutoverRevision: value.cutoverRevision } : {}) };
}
export const readOwnerBetaSchedule = (signal?: AbortSignal, fetcher?: typeof fetch) => request(undefined, signal, fetcher);
export async function changeOwnerBetaSchedule(enabled: boolean, expectedRevision: string | null, signal?: AbortSignal, fetcher?: typeof fetch): Promise<OwnerBetaSchedule> {
  if (typeof enabled !== "boolean" || !(expectedRevision === null || typeof expectedRevision === "string" && UUID.test(expectedRevision))) throw new OwnerBetaScheduleError(400);
  await request({ enabled, expectedRevision, mutationId: crypto.randomUUID() }, signal, fetcher);
  return readOwnerBetaSchedule(signal, fetcher);
}
