const ROUTE = "/api/owner-beta/status";
export type OwnerBetaTesting = { paused: boolean; revision: string | null; expiresAt: string | null };
export type OwnerBetaLunaStatus = {
  testing: OwnerBetaTesting;
  enabled: boolean; keyConfigured: boolean; usedRuns: number; remainingRuns: number;
  terms: { maxRuns: number; maxDailyRuns: number; reservedUsdPerRun: number; totalReservationUsd: number };
  settingsRevision: string | null; canonicalKnowledgeRevision: string | null;
  privateBetaKnowledgeRevision: string | null; schedulerConnected: boolean;
};
export class OwnerBetaStatusError extends Error {
  status: number;
  constructor(status: number) { super("Owner beta status unavailable"); this.status = status; }
}
export const testingState = (value: unknown): value is OwnerBetaTesting => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.paused === 'boolean' && (v.revision === null || typeof v.revision === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v.revision))
    && (v.expiresAt === null || typeof v.expiresAt === 'string' && Number.isFinite(Date.parse(v.expiresAt)) && new Date(Date.parse(v.expiresAt)).toISOString() === v.expiresAt)
    && (v.paused || v.revision !== null && v.expiresAt !== null);
};
export async function changeOwnerBetaTesting(paused: boolean, expectedRevision: string | null, mutationId: string, fetcher: typeof fetch = fetch): Promise<OwnerBetaTesting> {
  const route = '/api/owner-beta/testing';
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  if (typeof paused !== 'boolean' || expectedRevision !== null && !uuid.test(expectedRevision) || !uuid.test(mutationId)) throw new OwnerBetaStatusError(400);
  const response = await fetcher(route, { method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ paused, expectedRevision, mutationId }) });
  if (!response.ok) throw new OwnerBetaStatusError(response.status);
  let body;
  try { body = await response.json(); } catch { throw new OwnerBetaStatusError(502); }
  if (body?.version !== 1 || body?.route !== route || body?.state !== 'ok' || !testingState(body.data)) throw new OwnerBetaStatusError(502);
  return { paused: body.data.paused, revision: body.data.revision, expiresAt: body.data.expiresAt };
}
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const count = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const revision = (value: unknown): value is string | null => value === null || typeof value === "string" && value.length > 0 && value.length <= 256 && !/[\x00-\x1f\x7f]/.test(value);

/** Read only, same origin, no credentials or unrecognized response fields retained. */
export async function readOwnerBetaLunaStatus(signal?: AbortSignal, fetcher: typeof fetch = fetch): Promise<OwnerBetaLunaStatus> {
  const requestSignal = AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]);
  requestSignal.throwIfAborted();
  const response = await fetcher(ROUTE, { method: "GET", credentials: "same-origin", cache: "no-store", redirect: "error", headers: { accept: "application/json" }, signal: requestSignal });
  if (!response.ok) throw new OwnerBetaStatusError(response.status);
  let body: unknown;
  try { body = await response.json(); } catch { throw new OwnerBetaStatusError(502); }
  if (!record(body) || body.version !== 1 || body.route !== ROUTE || body.state !== "ok" || !record(body.data)) throw new OwnerBetaStatusError(502);
  const value = body.data, terms = value.terms;
  if (!testingState(value.testing) || typeof value.enabled !== "boolean" || typeof value.keyConfigured !== "boolean" || typeof value.schedulerConnected !== "boolean"
    || !count(value.usedRuns) || !count(value.remainingRuns) || !record(terms)
    || !count(terms.maxRuns) || terms.maxRuns < 1 || !count(terms.maxDailyRuns) || terms.maxDailyRuns < 1 || terms.maxDailyRuns > terms.maxRuns
    || typeof terms.reservedUsdPerRun !== "number" || !Number.isFinite(terms.reservedUsdPerRun) || terms.reservedUsdPerRun <= 0
    || typeof terms.totalReservationUsd !== "number" || !Number.isFinite(terms.totalReservationUsd) || terms.totalReservationUsd <= 0
    || Math.abs(terms.maxRuns * terms.reservedUsdPerRun - terms.totalReservationUsd) > 0.000001
    || value.remainingRuns !== Math.max(0, terms.maxRuns - value.usedRuns)
    || !revision(value.settingsRevision) || !revision(value.canonicalKnowledgeRevision) || !revision(value.privateBetaKnowledgeRevision)) throw new OwnerBetaStatusError(502);
  return { testing: { paused: value.testing.paused, revision: value.testing.revision, expiresAt: value.testing.expiresAt }, enabled: value.enabled, keyConfigured: value.keyConfigured, usedRuns: value.usedRuns, remainingRuns: value.remainingRuns,
    schedulerConnected: value.schedulerConnected, settingsRevision: value.settingsRevision, canonicalKnowledgeRevision: value.canonicalKnowledgeRevision,
    privateBetaKnowledgeRevision: value.privateBetaKnowledgeRevision,
    terms: { maxRuns: terms.maxRuns, maxDailyRuns: terms.maxDailyRuns, reservedUsdPerRun: terms.reservedUsdPerRun, totalReservationUsd: terms.totalReservationUsd } };
}
