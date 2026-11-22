/** Where a review's facts come from, and the one call that ends a lease. */
import { ProviderError } from "../provider-http.mjs";

export const LEASE_SURVEY_PATHS = Object.freeze(["/api/statistics/fleet-performance", "/api/licenses/inventory"]);
const fail = (code, status) => new ProviderError(code, status);

async function surveyFrom(readRoute, principal) {
  const [performance, inventory] = await Promise.all(LEASE_SURVEY_PATHS.map(path => readRoute(path, principal.context, principal.waitUntil)));
  for (const { status, body } of [performance, inventory]) if (status !== 200 || !body?.data) throw fail(typeof body?.error?.code === "string" ? body.error.code : "AGENT_READ_UNAVAILABLE", status >= 400 ? status : 503);
  if (performance.body.data.coverage !== "complete" || !Array.isArray(performance.body.data.rows)) throw fail("FLEET_COVERAGE_UNAVAILABLE", 503);
  const { licenses, coverage, indexedAt } = inventory.body.data;
  // A list still being built has no check-ins yet. Absent must not read as "never".
  if (!Array.isArray(licenses) || coverage?.state !== "complete" || coverage?.detailsComplete === false) throw fail("LICENSE_INVENTORY_BUILDING", 503);
  return { groupsComplete: performance.body.data.metadataCoverage?.groups === "complete", performance: performance.body.data.rows, inventory: { rows: licenses, asOf: indexedAt ?? coverage?.indexedAt ?? null } };
}

export function createLeaseProvider({ readRoute, liveData, request, claimStatuses, claimAccountId, licensePassIds, sessionProof, writable }) {
  // A lease that could not be read must never look like a lease that is gone.
  const strict = { requireJsonBody: true, requireStatus200: true };
  return Object.freeze({
    writable: () => writable === true,
    sessionProof: ({ accountId, session }) => sessionProof(accountId, session),
    survey: principal => surveyFrom(readRoute, principal),
    async identities({ session }, options) {
      const rows = await liveData.readAuthenticatedSource(session, "licenses.ids", undefined, undefined, options);
      if (!Array.isArray(rows)) throw fail("PROVIDER_SCHEMA_INVALID", 502);
      return rows;
    },
    history: ({ session }, { licenseId, since, until, membership }, options) => liveData.readLicenseDailyHistory(session, { licenseId, startDate: since, endDate: until, verifiedMembership: membership }, options),
    async lease({ session }, licenseId, options) {
      const lease = await liveData.readAuthenticatedSource(session, "lease.id-by-license", undefined, { licenseId }, { ...options, ...strict });
      if (lease !== null && (typeof lease !== "object" || Array.isArray(lease))) throw fail("PROVIDER_SCHEMA_INVALID", 502);
      return lease;
    },
    async row({ session }, licenseId, options) {
      const rows = await liveData.readAuthenticatedSource(session, "licenses.list", undefined, { licenseId }, options);
      return Array.isArray(rows) && rows.length === 1 && rows[0]?.id === licenseId ? rows[0] : null;
    },
    /** Early Match claims belong to one account's program. For any other account they are unknown, which holds. */
    claims: async ({ accountId }, licenseIds) => accountId === claimAccountId ? claimStatuses.read({ tenantId: accountId, licenseIds }) : new Map(),
    licensePassIds: async ({ accountId }, licenseIds) => licensePassIds({ tenantId: accountId, licenseIds }),
    end: ({ session }, command, licenseId) => request(command.path, { method: command.method, accessToken: session.accessToken, timeoutMs: 8_000, captureRetryAfter: true, classifyClientError: true, requireStatus200: true, body: { licenseId } }),
    readback: ({ session }, licenseId) => liveData.readLicensePassLease(session, licenseId, { timeoutMs: 8_000, captureRetryAfter: true, requireJsonBody: true, requireLiteralNull: true }),
  });
}

/** Fixture runs only: the demo fleet with a synthetic inactive share. Ends nothing outside this process. */
export function createFixtureLeaseProvider({ readRoute, now = () => Date.now() }) {
  const ended = new Set();
  const DAY = 86_400_000;
  const index = id => [...id].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 9973, 7);
  const silent = id => index(id) % 12 === 0, sparse = id => index(id) % 24 === 0;
  const survey = async principal => {
    const { performance, inventory, groupsComplete } = await surveyFrom(readRoute, principal);
    return {
      groupsComplete,
      performance: performance.map(row => silent(row.licenseId) ? { ...row, leased: !ended.has(row.licenseId), uptime7d: 0, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 4_200_000 } : { ...row, upsAllMicros: Number(row.ups30dMicros) * 4 }),
      inventory: { ...inventory, rows: inventory.rows.map(row => silent(row.id) ? { ...row, validationLastSuccessAt: new Date(now() - (92 + index(row.id) % 70) * DAY).toISOString() } : row) },
    };
  };
  return Object.freeze({
    writable: () => true, survey, sessionProof: () => null,
    identities: async principal => (await survey(principal)).performance.map(row => ({ id: row.licenseId, isLeased: row.leased })),
    async history(_principal, { licenseId, since, until }) {
      const rows = [];
      for (let at = Date.parse(`${since}T00:00:00Z`); at <= Date.parse(`${until}T00:00:00Z`); at += DAY) {
        if (silent(licenseId) && sparse(licenseId)) continue;
        rows.push({ date: new Date(at).toISOString().slice(0, 10), uptime: silent(licenseId) ? 0 : 0.95, amountMicros: silent(licenseId) ? "0" : "40000", allocationCount: 0, buckets: [] });
      }
      return rows;
    },
    lease: async (_principal, licenseId) => ended.has(licenseId) ? null : { leaseCode: `lease-${licenseId}`, startAt: new Date(now() - 200 * DAY).toISOString(), endAt: new Date(now() + 300 * DAY).toISOString() },
    row: async (principal, licenseId) => (await survey(principal)).inventory.rows.find(row => row.id === licenseId) ?? null,
    claims: async (_principal, licenseIds) => new Map(licenseIds.map(id => [id, index(id) % 5 === 0 ? "open" : "none"])),
    licensePassIds: async () => new Set(),
    end: async (_principal, _command, licenseId) => { ended.add(licenseId); },
    readback: async (_principal, licenseId) => ended.has(licenseId) ? null : { leaseCode: `lease-${licenseId}` },
  });
}
