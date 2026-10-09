const ROUTE = "/api/owner-beta/status";
export type OwnerBetaTesting = { paused: boolean; revision: string | null; expiresAt: string | null };
export type OwnerBetaContextConsent = { available:boolean; accepted:boolean; decision:"accepted"|"revoked"|null; revision:string|null; acceptedAt:string|null;
  disclosure:{version:string;hash:string;contextHours:72;purposes:string[];text:string} };
export type OwnerBetaLunaStatus = {
  contextConsent:OwnerBetaContextConsent|null;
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
  const contextConsent = value.contextConsent === undefined ? null : parseContextConsent(value.contextConsent);
  if (!testingState(value.testing) || typeof value.enabled !== "boolean" || typeof value.keyConfigured !== "boolean" || typeof value.schedulerConnected !== "boolean"
    || !count(value.usedRuns) || !count(value.remainingRuns) || !record(terms)
    || !count(terms.maxRuns) || terms.maxRuns < 1 || !count(terms.maxDailyRuns) || terms.maxDailyRuns < 1 || terms.maxDailyRuns > terms.maxRuns
    || typeof terms.reservedUsdPerRun !== "number" || !Number.isFinite(terms.reservedUsdPerRun) || terms.reservedUsdPerRun <= 0
    || typeof terms.totalReservationUsd !== "number" || !Number.isFinite(terms.totalReservationUsd) || terms.totalReservationUsd <= 0
    || Math.abs(terms.maxRuns * terms.reservedUsdPerRun - terms.totalReservationUsd) > 0.000001
    || value.remainingRuns !== Math.max(0, terms.maxRuns - value.usedRuns)
    || !revision(value.settingsRevision) || !revision(value.canonicalKnowledgeRevision) || !revision(value.privateBetaKnowledgeRevision)) throw new OwnerBetaStatusError(502);
  return { contextConsent, testing: { paused: value.testing.paused, revision: value.testing.revision, expiresAt: value.testing.expiresAt }, enabled: value.enabled, keyConfigured: value.keyConfigured, usedRuns: value.usedRuns, remainingRuns: value.remainingRuns,
    schedulerConnected: value.schedulerConnected, settingsRevision: value.settingsRevision, canonicalKnowledgeRevision: value.canonicalKnowledgeRevision,
    privateBetaKnowledgeRevision: value.privateBetaKnowledgeRevision,
    terms: { maxRuns: terms.maxRuns, maxDailyRuns: terms.maxDailyRuns, reservedUsdPerRun: terms.reservedUsdPerRun, totalReservationUsd: terms.totalReservationUsd } };
}

export function parseContextConsent(value:unknown):OwnerBetaContextConsent {
 if(!record(value)||typeof value.available!=='boolean'||typeof value.accepted!=='boolean'||!['accepted','revoked',null].includes(value.decision as never)||!revision(value.revision)||value.revision!==null&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value.revision)||value.acceptedAt!==null&&(typeof value.acceptedAt!=='string'||!Number.isFinite(Date.parse(value.acceptedAt)))||!record(value.disclosure))throw new OwnerBetaStatusError(502);
 const d=value.disclosure;
 if(typeof d.version!=='string'||!/^nodehub-beta-conversation-72h-[A-Za-z0-9-]{1,64}$/.test(d.version)||typeof d.hash!=='string'||!/^[a-f0-9]{64}$/.test(d.hash)||d.contextHours!==72||!Array.isArray(d.purposes)||d.purposes.join(',')!=='support_reply,community_generation'||typeof d.text!=='string'||!d.text||d.text.length>6000||value.accepted&&(!value.available||value.decision!=='accepted'||value.revision===null||value.acceptedAt===null))throw new OwnerBetaStatusError(502);
 return {available:value.available,accepted:value.accepted,decision:value.decision as OwnerBetaContextConsent['decision'],revision:value.revision,acceptedAt:value.acceptedAt as string|null,disclosure:{version:d.version,hash:d.hash,contextHours:72,purposes:['support_reply','community_generation'],text:d.text}};
}
export async function changeOwnerBetaContextConsent(decision:'accept'|'revoke',consent:OwnerBetaContextConsent,mutationId:string,fetcher:typeof fetch=fetch):Promise<OwnerBetaContextConsent>{
 const route='/api/owner-beta/context-consent';
 if(!['accept','revoke'].includes(decision)||!consent.available||!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(mutationId))throw new OwnerBetaStatusError(400);
 const response=await fetcher(route,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(15000),headers:{accept:'application/json','content-type':'application/json'},body:JSON.stringify({decision,expectedRevision:consent.revision,mutationId,disclosureVersion:consent.disclosure.version,disclosureHash:consent.disclosure.hash})});
 if(!response.ok)throw new OwnerBetaStatusError(response.status);
 let body;try{body=await response.json();}catch{throw new OwnerBetaStatusError(502);}
 if(body?.version!==1||body?.route!==route||body?.state!=='ok')throw new OwnerBetaStatusError(502);
 return parseContextConsent(body.data);
}
