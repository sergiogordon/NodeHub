import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { APP_READ_ROUTES, getObservedRoute } from "./route-registry.mjs";
import { assertBridgeConfig, assertMessagingConversations, normalizeBridgeRequests, normalizeKycStatus, normalizeMessagingSummary, normalizeWalletSettings, normalizeRewardsWithdrawals, assertAppEnvelope } from "./schemas.mjs";
import { ProviderError } from "./provider-http.mjs";
import { parseReadQuery, pageMetadata } from "./read-query.mjs";
import { LICENSE_HISTORY_ROUTE, parseLicenseHistoryQuery, normalizeLicenseHistory, validateLicenseHistoryRange } from "./license-history.mjs";
import { EARNING_LICENSES_ROUTE, countEarningLicenses } from "./earning-licenses.mjs";
import { createEarningLicenseSnapshotStore, earningSnapshotSessionKey } from "./earning-license-history.mjs";
import { LICENSE_MANAGEMENT_ROUTE, parseLicenseManagementQuery, normalizeLicenseManagement, needsWalletLeaseDefaults } from "./license-management.mjs";
import { FLEET_PERFORMANCE_ROUTE, projectPerformanceGroups, scanFleetPerformance } from "./fleet-performance.mjs";
import { createFleetScanService } from "./fleet-scan-service.mjs";
import { LICENSE_PENDING_REWARDS_ROUTE, aggregatePendingRewards } from "./pending-rewards.mjs";
import { DAILY_ALLOCATIONS_ROUTE, parseDailyAllocationsQuery, readDailyAllocationBatch } from "./daily-allocations.mjs";
import { TASK_ALLOCATIONS_ROUTE, TASK_REPORT_ROUTE, advanceLiveTaskReport, parseTaskListQuery, parseTaskReportQuery, readyPage, readyWindow } from "./task-report.mjs";
import { LICENSE_INVENTORY_BATCH_ROUTE, parseLicenseInventoryBatchQuery, readLicenseInventoryBatch } from "./license-inventory-batch.mjs";
import { createLicenseDirectory, LICENSE_CATALOG_TTL_MS, LICENSE_DIRECTORY_GROUPS_ROUTE, LICENSE_DIRECTORY_SEARCH_ROUTE, LICENSE_INVENTORY_ROUTE, LICENSE_INDEX_PROGRESS_ROUTE } from "./license-directory.mjs";
import { createLicenseLookup, supportsDirectLookup } from "./license-lookup.mjs";
import { parseLicenseDirectoryQuery } from "./license-directory.mjs";
import { assertEarningHistoryStore } from "./storage/contract.mjs";
import { LICENSE_OWNER_REWARDS_ROUTE, OWNER_REWARDS_PAGE_SIZE, parseOwnerRewardsQuery, projectOwnerRewardsPage } from "./license-owner-rewards.mjs";
import { projectSupportKyc, projectSupportWithdrawals, unknownSupportFact } from "./support-data.mjs";
import { normalizedWalletAddress } from "./license-pass-policy.mjs";
import { MAX_LICENSES } from "./license-paging.mjs";

// Opt-in live mode uses only observed, schema-validated account reads. The
// research inventory's unverified mutations never become a generic proxy.
export const SESSION_READ_IDS = Object.freeze([
  "rewards.balance", "rewards.allocations", "rewards.pending-allocations", "rewards.allocations-summary", "rewards.withdrawals", "rewards.daily-statistics",
  "licenses.groups", "licenses.list", "licenses.ids", "licenses.activation-credits", "licenses.uno-summary",
  "statistics.incentives-by-hour", "statistics.withdrawals-summary", "statistics.fleet-summary", "statistics.license-performance", "statistics.license-daily", "licenses.settings", "lease.id-by-license",
  "kyc.status", "wallet.settings", "messaging.conversations", "messaging.conversation", "messaging.conversation-for-lease", "messaging.eligibility", "messaging.massMessageRecipients", "messaging.opt-in", "bridge.transit-assets", "bridge.requests",
]);

const micros = value => value === undefined || value === null ? null : String(value);
const PROVIDER_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))(?![\s\S])/;
function normalizeProviderInstant(value) {
  const match = typeof value === "string" ? PROVIDER_INSTANT.exec(value) : null;
  if (!match) throw new ProviderError("LICENSE_PASS_LEASE_TIMESTAMP_INVALID", 502);
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction = "", zone, offsetSign, offsetHourText = "0", offsetMinuteText = "0"] = match;
  const year = Number(yearText), month = Number(monthText), day = Number(dayText);
  const hour = Number(hourText), minute = Number(minuteText), second = Number(secondText);
  const offsetHour = Number(offsetHourText), offsetMinute = Number(offsetMinuteText);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth[month - 1]
    || hour > 23 || minute > 59 || second > 59 || offsetHour > 23 || offsetMinute > 59
    || zone === "-00:00") {
    throw new ProviderError("LICENSE_PASS_LEASE_TIMESTAMP_INVALID", 502);
  }
  // D1 stores fixed-width UTC milliseconds. Provider sub-millisecond precision
  // is truncated (never rounded forward) before crossing that storage boundary.
  const milliseconds = Number((fraction + "000").slice(0, 3));
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, milliseconds);
  const offset = (offsetHour * 60 + offsetMinute) * 60_000 * (offsetSign === "+" ? 1 : -1);
  const timestamp = date.getTime() - offset;
  if (!Number.isFinite(timestamp)) throw new ProviderError("LICENSE_PASS_LEASE_TIMESTAMP_INVALID", 502);
  const normalized = new Date(timestamp).toISOString();
  // The durable store deliberately accepts only four-digit ISO years.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(normalized)) {
    throw new ProviderError("LICENSE_PASS_LEASE_TIMESTAMP_INVALID", 502);
  }
  return normalized;
}
// Same identifier alphabet the inbox uses before it puts a conversation or
// license id into a PostgREST filter. A detail payload can contain any
// non-empty string; only this alphabet may be interpolated.
const MESSAGING_ID = /^[A-Za-z0-9_-]{1,128}$/;
const percentage = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
function licenseDistribution(row) {
  const activeLeaseShare = percentage(row.leaseSharePercentage);
  const defaultShare = percentage(row.settings?.leaseDefaultSharePercentage);
  const unoPercentage = activeLeaseShare ?? defaultShare;
  return unoPercentage === null ? null : { unoPercentage, uloPercentage: 100 - unoPercentage, source: activeLeaseShare !== null ? "active-lease" : "license-default" };
}
function projectLicenseRow(row, identity) {
  const { id, alias, flagged, attested, nodeId, deviceName, isOnline, uptime, chainId, inTransit, activationStartAt, activationEndAt, leaseFrom, leaseTo, validationLastSuccessAt, attestationTier, flagReason } = row;
  return { id, alias, isBound: identity?.isBound ?? row.isBound ?? null, isLeased: identity?.isLeased ?? row.isLeased ?? null, flagged, attested, nodeId, deviceName, isOnline, uptime, chainId, inTransit, activationStartAt, activationEndAt, leaseFrom, leaseTo, validationLastSuccessAt, attestationTier, flagReason, distribution: licenseDistribution(row) };
}
const payouts = data => data == null ? null : normalizeRewardsWithdrawals(data).map(r => ({ date: r.createdAt, amountMicros: micros(r.amountMicros), source: "Rewards withdrawal", status: r.completedAt ? "Completed" : r.failedAt ? "Failed" : "Pending" }));
// Opt-in local diagnostics report field TYPES only, never account values,
// wallet/license identifiers, response bodies, signatures, or credentials.
function reportShape(id, data, validationCode) {
  if (process.env.NODEHUB_SCHEMA_DIAGNOSTICS !== "1") return;
  const fields = {};
  for (const row of (Array.isArray(data) ? data : [data]).slice(0, 10000)) {
    if (!row || typeof row !== "object") continue;
    for (const [key, value] of Object.entries(row)) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key)) continue;
      const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
      (fields[key] ??= new Set()).add(type);
    }
  }
  const safeCode = typeof validationCode === "string" && /^[A-Z0-9_]{1,96}$/.test(validationCode) ? validationCode : undefined;
  console.warn(JSON.stringify({ event: "upstream-field-types", source: id, fields: Object.fromEntries(Object.entries(fields).map(([key, types]) => [key, [...types]])), ...(safeCode ? { validationCode: safeCode } : {}) }));
}
// Group membership is optional decoration on statistics rows. Keep strict
// validation for the ownership-checked fleet scan, but let a malformed group
// decoration degrade to unavailable metadata so core metrics remain readable.
function projectStatisticsGroups(groups, onDegraded) {
  if (groups === undefined || groups === null) {
    onDegraded?.("METADATA_UNAVAILABLE");
    return null;
  }
  try { return projectPerformanceGroups(groups); }
  catch (error) {
    onDegraded?.("PROVIDER_SCHEMA_INVALID");
    if (process.env.NODEHUB_SCHEMA_DIAGNOSTICS === "1") {
      const code = typeof error?.code === "string" && /^[A-Z0-9_]{1,96}$/.test(error.code) ? error.code : "PROVIDER_SCHEMA_INVALID";
      console.warn(JSON.stringify({ event: "statistics-group-projection", source: "statistics.license-performance", code }));
    }
    return null;
  }
}
function dailyTotals(rows) {
  if (rows == null) return null;
  const totals = new Map();
  for (const row of rows) {
    const previous = totals.get(row.date) ?? { amount: 0n, allocations: 0 };
    previous.amount += BigInt(row.sumMicros);
    previous.allocations += row.allocationCount;
    totals.set(row.date, previous);
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, amountMicros: String(value.amount), allocationCount: value.allocations }));
}

export function createLiveData({ request, sessions, earningLicenseSnapshots = createEarningLicenseSnapshotStore(), fleetScans = createFleetScanService(), licenseIndexStore = null, licenseDirectorySubrequestBudget } = {}) {
  assertEarningHistoryStore(earningLicenseSnapshots);
  const fleetCounts = new Map();
  const fleetPerformance = new Map();
  async function readAccountMessagingRows(session) {
    // A complete count requires an empty terminal page. Even a short page may
    // be provider-clamped; keyset ordering proves progress without large bodies.
    const output = [];
    let afterId = null;
    let unreadTotal = 0;
    for (let page = 0; page < 25; page++) {
      const path = "/rest/v1/rpc/messaging_conversations_list?select=id,unoUserId,unreadCount,lastMessageAt&order=id.asc&limit=1000"
        + (afterId ? `&id=gt.${afterId}` : "");
      const rows = await request(path, { method: "POST", accessToken: session.accessToken, body: {} });
      try { assertMessagingConversations(rows); } catch { throw new ProviderError("MESSAGING_COUNTS_INVALID", 502); }
      if (rows.length > 1000) throw new ProviderError("MESSAGING_COUNTS_PAGINATION_UNSUPPORTED", 502);
      if (!rows.length) return output;
      for (const row of rows) {
        if (typeof row.unoUserId !== "string" || row.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
        if (!MESSAGING_ID.test(row.id ?? "") || !Number.isSafeInteger(row.unreadCount) || row.unreadCount < 0
          || afterId !== null && row.id <= afterId) throw new ProviderError("MESSAGING_COUNTS_INVALID", 502);
        unreadTotal += row.unreadCount;
        if (!Number.isSafeInteger(unreadTotal)) throw new ProviderError("MESSAGING_COUNTS_INVALID", 502);
        output.push(row);
        afterId = row.id;
      }
    }
    throw new ProviderError("MESSAGING_COUNTS_CAPACITY", 503);
  }
  async function readSource(id, session, pagination, history, requestOptions = {}) {
    if (id === "bridge.config") {
      const data = await request("/bridge/config", { bridge: true });
      assertBridgeConfig(data);
      return data;
    }
    if (!SESSION_READ_IDS.includes(id)) throw new ProviderError("LIVE_READ_NOT_ALLOWLISTED", 400);
    const contract = AUTHENTICATED_READ_CONTRACTS[id];
    const route = getObservedRoute(id);
    // A thread opener asks the allowlisted conversation summary for one id.
    // The filter is not a client-supplied license: the provider must publish
    // the license, and the row is accepted only when its subject matches.
    let bindingConversationId = null;
    const bindingLookup = history?.bindingLookup === true;
    if (id === "messaging.conversations" && history && Object.hasOwn(history, "bindingConversationId")) {
      bindingConversationId = history.bindingConversationId;
      if (typeof bindingConversationId !== "string" || !MESSAGING_ID.test(bindingConversationId)) throw new ProviderError("MESSAGING_LICENSE_UNVERIFIED", 503);
    }
    const path = route.path.replace("{walletAddress}", encodeURIComponent(session.walletAddress))
      + (bindingConversationId ? `?select=id,licenseId,unoUserId&limit=2&id=eq.${bindingConversationId}` : "");
    const selectedPage = pagination?.source === id ? { skip: pagination.offset, take: pagination.pageSize } : {};
    if (id === "statistics.license-daily" && !history) throw new ProviderError("LICENSE_SELECTOR_REQUIRED", 400);
    const built = contract.buildRequest?.({ owner: session.walletAddress, ...selectedPage, ...(history ?? {}), query: history ?? { endDate: new Date().toISOString().slice(0, 10) } });
    const timeoutMs = Number.isFinite(requestOptions?.timeoutMs) && requestOptions.timeoutMs > 0
      ? requestOptions.timeoutMs
      : contract.timeoutMs;
    const maxBytes = Number.isInteger(requestOptions?.maxBytes) && requestOptions.maxBytes > 0
      ? requestOptions.maxBytes
      : contract.maxBytes;
    let data = await request(path, {
      method: contract.method, readOnly: true, signal: requestOptions.signal, deadlineAt: requestOptions.deadlineAt, bridge: route.origin === "bridge",
      accessToken: route.origin === "api" ? session.accessToken : undefined,
      body: built?.body === undefined ? undefined : JSON.parse(built.body),
      ...(timeoutMs ? { timeoutMs } : {}),
      ...(id === "lease.id-by-license" && requestOptions?.requireJsonBody === true ? { requireJsonBody: true } : {}),
      ...(requestOptions?.captureRetryAfter === true ? { captureRetryAfter: true } : {}),
      ...(id === "lease.id-by-license" && (requestOptions?.requireStatus200 === true || requestOptions?.requireLiteralNull === true) ? { requireStatus200: true } : {}),
      ...(Number.isInteger(maxBytes) && maxBytes > 0 ? { maxBytes } : {}),
    });
    // The live zero-license RPC returns JSON null (an empty SQL aggregate).
    // Only this captured source normalizes null to an empty membership list.
    if (id === "licenses.ids" && data === null) data = [];
    // PostgREST returns arrays; the official client applies maybeSingle here.
    if (id === "kyc.status" && Array.isArray(data)) {
      if (data.length > 1) throw new ProviderError("PROVIDER_SCHEMA_INVALID");
      data = data[0] ?? null;
    }
    try {
      const validated = id === "lease.id-by-license" && requestOptions?.quarantineRaw === true ? data : contract.validate(data);
      if (id === "messaging.conversation-for-lease") data = validated;
    } catch (error) { reportShape(id, data, error?.message); throw new ProviderError("PROVIDER_SCHEMA_INVALID"); }
    if (id === "messaging.massMessageRecipients" && Array.isArray(data) && data.length > (contract.maxRows ?? 10_000)) {
      throw new ProviderError("PROVIDER_RESPONSE_TOO_LARGE", 502);
    }
    if (pagination?.source === id && data.length > pagination.pageSize) throw new ProviderError("PROVIDER_PAGE_SIZE_INVALID");
    // Defense in depth for payloads with explicit owner columns. Missing owner
    // fields fail closed — a row without the binding is not treated as a match.
    // Only row-shaped reward sources carry userId; aggregates (daily/summary) do not.
    if ((id === "rewards.allocations" || id === "rewards.pending-allocations" || id === "rewards.withdrawals") && data.some(row => typeof row.userId !== "string" || !row.userId || row.userId !== session.subjectId)) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    if (id === "wallet.settings" && data.some(row => typeof row.walletAddress !== "string" || row.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase())) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    if (id === "licenses.list" && data.some(row => typeof row.ownerWalletAddress !== "string" || row.ownerWalletAddress.toLowerCase() !== session.walletAddress.toLowerCase())) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    if (bindingConversationId) {
      // Zero or two rows cannot prove a unique license. A row that omits the
      // subject or the license is not a match. A different conversation id is
      // a provider mismatch, not an unverified license.
      // A read-only lookup caller (`bindingLookup`) gets a plain 404 for a
      // conversation the provider does not return; ambiguous or malformed
      // data still fails closed as unverified.
      if (bindingLookup && Array.isArray(data) && data.length === 0) throw new ProviderError("ULO_REPLY_CONVERSATION_NOT_FOUND", 404);
      if (!Array.isArray(data) || data.length !== 1) throw new ProviderError("MESSAGING_LICENSE_UNVERIFIED", 503);
      const row = data[0];
      if (row?.id !== bindingConversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
      if (typeof row.unoUserId !== "string" || !row.unoUserId || row.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      if (bindingLookup && (row.licenseId === undefined || row.licenseId === null || row.licenseId === "")) throw new ProviderError("GROK_LICENSE_METRICS_LICENSE_UNRESOLVED", 404);
      if (typeof row.licenseId !== "string" || !MESSAGING_ID.test(row.licenseId)) throw new ProviderError("MESSAGING_LICENSE_UNVERIFIED", 503);
    }
    return data;
  }

  // The provider's license list is a verified paged read. Build one bounded,
  // account-keyed server index from those pages so search is O(query matches)
  // after the first refresh rather than O(provider pages) on every keystroke.
  const licenseDirectory = createLicenseDirectory({
    readPage: (session, { offset, pageSize }) => readSource("licenses.list", session, { source: "licenses.list", offset, pageSize }),
    readMembership: session => readSource("licenses.ids", session),
    readGroups: session => readSource("licenses.groups", session),
    projectLicense: projectLicenseRow,
    // Durable only when the deployment has a store: without one the directory
    // keeps building the index in process, exactly as it always has.
    store: licenseIndexStore,
    ...(licenseDirectorySubrequestBudget === undefined ? {} : { subrequestBudget: licenseDirectorySubrequestBudget }),
  });

  const licenseLookup = createLicenseLookup({
    readPage: (session, { offset, pageSize, ...filters }) => readSource("licenses.list", session, { source: "licenses.list", offset, pageSize }, filters),
    readIdentities: session => readSource("licenses.ids", session),
    projectLicense: projectLicenseRow,
  });

  // `background` is the request boundary's handle on a replacement index that is
  // built behind an answer and therefore outlives the response. The directory
  // hands it the work; the boundary owns keeping it alive on the runtime and
  // flushing the durable writes it makes afterwards.
  async function load(pathname, context, params, { background = null } = {}) {
    const session = await sessions.requireSession(context);
    if (pathname === LICENSE_INDEX_PROGRESS_ROUTE) {
      const data = await licenseDirectory.progress(session, params, { background });
      const currentSession = await sessions.requireSession(context);
      if (currentSession.subjectId !== session.subjectId || currentSession.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase()) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      const ready = data.phase === "ready";
      return assertAppEnvelope(pathname, {
        version: 1, route: pathname, state: ready ? "ok" : "partial",
        data: { source: "upstream", ...data, fetchedAt: new Date().toISOString() },
        sources: [
          { id: "licenses.ids", state: "ok" },
          { id: "licenses.list", state: data.detailsComplete ? "ok" : "unavailable", ...(data.detailsComplete ? {} : { code: "LICENSE_INVENTORY_BUILDING" }) },
        ],
      });
    }
    if (pathname === LICENSE_DIRECTORY_SEARCH_ROUTE) {
      const selection = parseLicenseDirectoryQuery(params);
      const direct = supportsDirectLookup(selection);
      const indexed = direct ? await licenseDirectory.searchIfReady(session, params) : null;
      const data = indexed ?? await (direct ? licenseLookup : licenseDirectory).search(session, params, { background });
      const currentSession = await sessions.requireSession(context);
      if (currentSession.subjectId !== session.subjectId || currentSession.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase()) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data: { source: "upstream", ...data, fetchedAt: new Date().toISOString() }, sources: ["licenses.ids", "licenses.list"].map(id => ({ id, state: "ok" })) });
    }
    if (pathname === LICENSE_DIRECTORY_GROUPS_ROUTE) {
      const data = await licenseDirectory.groups(session, params);
      const currentSession = await sessions.requireSession(context);
      if (currentSession.subjectId !== session.subjectId || currentSession.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase()) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data: { source: "upstream", ...data, fetchedAt: new Date().toISOString() }, sources: [{ id: "licenses.groups", state: "ok" }] });
    }
    if (pathname === LICENSE_INVENTORY_ROUTE) {
      // The complete inventory. The rows come from the account's own index, so
      // this answer is the whole fleet rather than one provider page, and a
      // client that holds it never has to re-walk the provider to filter or sort.
      // `refresh=1` is the explicit rebuild the operator asks for; the directory
      // parses the query before it reads anything, so an unknown parameter cannot
      // reach the provider.
      const snapshot = await licenseDirectory.snapshot(session, params, { background });
      // The provider-reported summary and activation-credit balance are account
      // reads beside the index rather than part of it, so each one fails on its
      // own without discarding a complete row set the client can still use. A
      // read that lost the session is not that: it is rethrown below.
      const readOptional = async (id) => {
        try { return { state: "ok", data: await readSource(id, session) }; }
        catch (error) {
          if (error.status === 401) throw error;
          return { state: "error", code: error.code ?? "PROVIDER_READ_FAILED" };
        }
      };
      // While the durable index is still building (or a membership seed/detail
      // replacement is running behind the visible rows), do not spend a provider
      // read on the small side totals on every progress poll. The client carries
      // the previous complete summary/credit values along with the previous rows
      // and will receive fresh side reads once the detailed catalog is complete.
      const detailsPending = snapshot.coverage.detailsComplete === false;
      const sideReadsNeeded = snapshot.coverage.state === "complete" && !snapshot.coverage.indexing && !detailsPending;
      const pendingCode = snapshot.coverage.state === "building" ? "LICENSE_INVENTORY_BUILDING" : "LICENSE_INVENTORY_REFRESHING";
      const [summary, activationCredits] = sideReadsNeeded
        ? await Promise.all([readOptional("licenses.uno-summary"), readOptional("licenses.activation-credits")])
        : [{ state: "unavailable", code: pendingCode }, { state: "unavailable", code: pendingCode }];
      // The account-wide read can outlive the session that authorized it, so the
      // session is resolved again before anything from it is answered.
      const currentSession = await sessions.requireSession(context);
      if (currentSession.subjectId !== session.subjectId || currentSession.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase()) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      const building = snapshot.coverage.state === "building";
      const refreshing = snapshot.coverage.state === "complete" && snapshot.coverage.indexing !== undefined;
      const groupSource = snapshot.groupsError
        ? { state: "error", code: snapshot.groupsError }
        : building
          ? { state: "unavailable", code: "LICENSE_INVENTORY_BUILDING" }
          : { state: "ok" };
      const sources = [
        { id: "licenses.activation-credits", state: activationCredits.state, ...(activationCredits.code ? { code: activationCredits.code } : {}) },
        { id: "licenses.groups", ...groupSource },
        { id: "licenses.ids", state: building ? "unavailable" : "ok", ...(building ? { code: "LICENSE_INVENTORY_BUILDING" } : {}) },
        { id: "licenses.list", state: building || detailsPending ? "unavailable" : "ok", ...((building || detailsPending) ? { code: pendingCode } : {}) },
        { id: "licenses.uno-summary", state: summary.state, ...(summary.code ? { code: summary.code } : {}) },
      ];
      const complete = !building && !refreshing && !detailsPending && groupSource.state === "ok" && summary.state === "ok" && activationCredits.state === "ok";
      // `coverage.state` describes the row index itself. Keep companion-read
      // freshness explicit too, so a complete row set with a missing summary,
      // credit, or group read cannot be mistaken for a fully fresh catalog.
      const coverage = { ...snapshot.coverage, metadataComplete: complete };
      const data = {
        source: "upstream",
        licenses: snapshot.licenses,
        summary: summary.state === "ok" ? summary.data?.[0] ?? null : null,
        groups: snapshot.groups,
        groupsError: snapshot.groupsError ?? null,
        activationCredits: activationCredits.state === "ok" ? activationCredits.data : null,
        // The index's own totals, repeated at the top level because they are what
        // the client's progress copy and refresh affordance read.
        providerTotal: snapshot.coverage.providerTotal,
        indexedAt: snapshot.coverage.indexedAt,
        coverage,
        counts: snapshot.counts,
        ...(snapshot.delivery ? { delivery: snapshot.delivery } : {}),
        fetchedAt: new Date().toISOString(),
      };
      const reason = complete ? undefined : building ? "license_inventory_building" : refreshing ? "inventory_refreshing" : "some_sources_unavailable";
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: complete ? "ok" : "partial", reason, data, sources });
    }
    if (pathname === EARNING_LICENSES_ROUTE) {
      if (params && [...params.keys()].length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
      const key = earningSnapshotSessionKey(session);
      let cached = fleetCounts.get(key);
      if (!cached || cached.expires < Date.now()) {
        if (fleetCounts.size >= 32) fleetCounts.delete(fleetCounts.keys().next().value);
        const pending = countEarningLicenses({
          readMembership: () => readSource("licenses.ids", session),
          readPage: (offset, pageSize) => readSource("statistics.license-performance", session, { source: "statistics.license-performance", offset, pageSize }),
        });
        cached = { pending, expires: Date.now() + 120000 };
        fleetCounts.set(key, cached);
        pending.catch(() => { if (fleetCounts.get(key) === cached) fleetCounts.delete(key); });
      }
      const data = await cached.pending;
      // A long scan must not revive a session that ended while it ran.
      const currentSession = await sessions.requireSession(context);
      if (earningSnapshotSessionKey(currentSession) !== key) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      earningLicenseSnapshots.record(currentSession, data);
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data: { ...data, history: earningLicenseSnapshots.read(currentSession, 30) }, sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }] });
    }
    if (pathname === FLEET_PERFORMANCE_ROUTE) {
      if (params && [...params.keys()].length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
      const key = earningSnapshotSessionKey(session);
      let cached = fleetPerformance.get(key);
      if (!cached || cached.expires < Date.now()) {
        if (fleetPerformance.size >= 32) fleetPerformance.delete(fleetPerformance.keys().next().value);
        // The scan runs as a job scoped to this account, so the job id, the
        // executor and a bounded outcome are recorded server-side instead of the
        // whole scan existing only as this request's side effect. The answer,
        // the cache window and every error code stay exactly as they were.
        //
        // `auditAccountId` is the tenant this session resolved to, which is the
        // scope the audit trail names; the job's own `accountId` is the scan's
        // scope key and is deliberately not promoted into an account column. A
        // session that has no tenant (the fixture session) passes `null` rather
        // than a stand-in.
        const job = fleetScans.start({
          accountId: key,
          auditAccountId: session.tenantId ?? null,
          scan: () => scanFleetPerformance({
            readMembership: () => readSource("licenses.ids", session),
            readPage: (offset, pageSize) => readSource("statistics.license-performance", session, { source: "statistics.license-performance", offset, pageSize }),
          }),
        });
        cached = { jobId: job.jobId, pending: job.result, expires: Date.now() + 120000 };
        fleetPerformance.set(key, cached);
        cached.pending.catch(() => { if (fleetPerformance.get(key) === cached) fleetPerformance.delete(key); });
      }
      const data = await cached.pending;
      const currentSession = await sessions.requireSession(context);
      if (earningSnapshotSessionKey(currentSession) !== key) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data, sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-performance", state: "ok" }] });
    }
    if (pathname === LICENSE_PENDING_REWARDS_ROUTE) {
      if (params && [...params.keys()].length) throw new ProviderError("READ_QUERY_NOT_ALLOWED", 400);
      const data = await aggregatePendingRewards({
        readMembership: () => readSource("licenses.ids", session),
        readPage: (offset, pageSize) => readSource("rewards.pending-allocations", session, { source: "rewards.pending-allocations", offset, pageSize }),
      });
      const currentSession = await sessions.requireSession(context);
      if (currentSession.walletAddress.toLowerCase() !== session.walletAddress.toLowerCase() || currentSession.subjectId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      // Access-token health only. Never include token material.
      const providerSession = typeof sessions.providerSessionForSession === "function"
        ? await sessions.providerSessionForSession(currentSession)
        : {
          status: "connected",
          accessExpiresAt: Number.isFinite(currentSession.accessExpires) ? new Date(currentSession.accessExpires).toISOString() : null,
          lastRefreshAt: null,
          lastRefreshOutcome: null,
          reconnectReason: null,
        };
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data: { ...data, providerSession }, sources: [{ id: "licenses.ids", state: "ok" }, { id: "rewards.pending-allocations", state: "ok" }] });
    }
    if (pathname === TASK_REPORT_ROUTE || pathname === TASK_ALLOCATIONS_ROUTE) {
      const windowId = pathname === TASK_REPORT_ROUTE ? parseTaskReportQuery(params) : null;
      const listQuery = pathname === TASK_ALLOCATIONS_ROUTE ? parseTaskListQuery(params) : null;
      const key = earningSnapshotSessionKey(session);
      const readPage = (offset, pageSize) => readSource("rewards.allocations", session, { source: "rewards.allocations", offset, pageSize });
      await advanceLiveTaskReport({ key, readPage, schedule: typeof background === "function" ? background : null });
      const currentSession = await sessions.requireSession(context);
      if (earningSnapshotSessionKey(currentSession) !== key) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      const data = pathname === TASK_REPORT_ROUTE
        ? readyWindow(key, windowId, Date.now(), "upstream")
        : readyPage(key, listQuery, Date.now(), "upstream");
      const ready = data.state === "ready";
      return assertAppEnvelope(pathname, {
        version: 1,
        route: pathname,
        state: ready ? "ok" : "partial",
        ...(ready ? {} : { reason: "task_report_building" }),
        data,
        sources: [{ id: "rewards.allocations", state: ready ? "ok" : "unavailable", ...(ready ? {} : { code: "TASK_REPORT_BUILDING" }) }],
      });
    }
    if (pathname === DAILY_ALLOCATIONS_ROUTE) {
      // The scan is answered one bounded batch at a time, because a lifetime
      // account is more provider reads than one invocation may make. The cursor
      // is the whole state: nothing is cached between batches, so one account
      // can never be handed another's window. The query parser refuses anything
      // but the four cursor fields before a single provider read happens.
      const cursor = parseDailyAllocationsQuery(params);
      // The subject and wallet scope is what the anchor binds the walk to, so a
      // cursor minted for one account cannot be replayed against another.
      const key = earningSnapshotSessionKey(session);
      const { data } = await readDailyAllocationBatch({
        readPage: (offset, pageSize) => readSource("rewards.allocations", session, { source: "rewards.allocations", offset, pageSize }),
        subjectScope: key,
        cursor,
      });
      // The batch can outlive the session that authorized it, so the session is
      // resolved again before anything derived from it is answered.
      const currentSession = await sessions.requireSession(context);
      if (earningSnapshotSessionKey(currentSession) !== key) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data, sources: [{ id: "rewards.allocations", state: "ok" }] });
    }
    if (pathname === LICENSE_INVENTORY_BATCH_ROUTE) {
      // The complete account inventory is walked from the client, one bounded
      // provider page per request, because the whole 5,005-license catalog is
      // more reads than one Worker invocation may make. The cursor is the whole
      // state, so a batch minted for one account cannot be replayed against
      // another, and the query parser refuses anything but the cursor fields
      // before a single provider read happens.
      const cursor = parseLicenseInventoryBatchQuery(params);
      const key = earningSnapshotSessionKey(session);
      const { data } = await readLicenseInventoryBatch({
        readPage: (offset, pageSize) => readSource("licenses.list", session, { source: "licenses.list", offset, pageSize }),
        projectLicense: projectLicenseRow,
        readIdentities: () => readSource("licenses.ids", session),
        subjectScope: key,
        cursor,
      });
      // A batch can outlive the session that authorized it, so the session is
      // resolved again before anything derived from it is answered.
      const currentSession = await sessions.requireSession(context);
      if (earningSnapshotSessionKey(currentSession) !== key) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data, sources: [{ id: "licenses.list", state: "ok" }, { id: "licenses.ids", state: "ok" }] });
    }
    if (pathname === LICENSE_HISTORY_ROUTE) {
      const range = parseLicenseHistoryQuery(params);
      // Membership is fetched afresh with this session's token before the
      // selected-license RPC is ever called. No client owner or cached list
      // is trusted as authorization, and a failed list cannot authorize.
      const licenses = await readSource("licenses.ids", session);
      if (!licenses.some(row => row.id === range.licenseId)) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
      const rows = await readSource("statistics.license-daily", session, undefined, range);
      return assertAppEnvelope(pathname, {
        version: 1, route: pathname, state: "ok",
        data: { source: "upstream", licenseId: range.licenseId, startDate: range.startDate, endDate: range.endDate, days: range.days, daily: normalizeLicenseHistory(rows, range), fetchedAt: new Date().toISOString() },
        sources: [{ id: "licenses.ids", state: "ok" }, { id: "statistics.license-daily", state: "ok" }],
      });
    }
    if (pathname === LICENSE_OWNER_REWARDS_ROUTE) {
      const selection = parseOwnerRewardsQuery(params);
      await readOwnedLicenseRow(session, selection.licenseId);
      const offset = (selection.page - 1) * OWNER_REWARDS_PAGE_SIZE;
      const rows = await readSource("rewards.allocations", session, { source: "rewards.allocations", offset, pageSize: OWNER_REWARDS_PAGE_SIZE }, { licenseId: selection.licenseId });
      const projection = projectOwnerRewardsPage(rows, selection);
      // Do not mistake a provider-clamped short page for the end of history.
      if (rows.length > 0 && rows.length < OWNER_REWARDS_PAGE_SIZE) {
        const tail = await readSource("rewards.allocations", session, { source: "rewards.allocations", offset: offset + rows.length, pageSize: OWNER_REWARDS_PAGE_SIZE }, { licenseId: selection.licenseId });
        if (tail.length) throw new ProviderError("OWNER_REWARDS_PAGINATION_UNAVAILABLE", 502);
      }
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "ok", data: projection, sources: APP_READ_ROUTES[pathname].sources.map(id => ({ id, state: "ok" })) });
    }
    if (pathname === LICENSE_MANAGEMENT_ROUTE) {
      const selection = parseLicenseManagementQuery(params);
      const { row, identity } = await readOwnedLicenseRow(session, selection.licenseId);
      const readOptional = async (id) => {
        try { return { state: "ok", data: await readSource(id, session, undefined, { licenseId: selection.licenseId }) }; }
        catch (error) {
          if (error.status === 401) throw error;
          return { state: "error", code: error.code ?? "PROVIDER_READ_FAILED" };
        }
      };
      const [settings, lease] = await Promise.all([readOptional("licenses.settings"), readOptional("lease.id-by-license")]);
      const settingsPayload = settings.state === "ok" ? settings.data : undefined;
      // Wallet defaults are the portal's own fallback when this license has no
      // per-license settings row. Skip the extra read when the license row or
      // the settings RPC already carries them.
      const wallet = needsWalletLeaseDefaults(selection.licenseId, settingsPayload, row) ? await readOptional("wallet.settings") : null;
      const sources = [
        { id: "licenses.ids", state: "ok" },
        { id: "licenses.list", state: "ok" },
        { id: "licenses.settings", state: settings.state, ...(settings.code ? { code: settings.code } : {}) },
        { id: "lease.id-by-license", state: lease.state, ...(lease.code ? { code: lease.code } : {}) },
      ];
      const data = normalizeLicenseManagement({
        licenseId: selection.licenseId,
        row,
        identity,
        settings: settingsPayload,
        lease: lease.state === "ok" ? lease.data : undefined,
        walletSettings: wallet?.state === "ok" ? wallet.data : undefined,
        observedAt: new Date().toISOString(),
      });
      const settingsUnresolved = data.settings == null && (settings.state !== "ok" || wallet?.state === "error");
      const leaseUnresolved = data.lease == null && lease.state !== "ok";
      const incomplete = settingsUnresolved || leaseUnresolved;
      return assertAppEnvelope(pathname, { version: 1, route: pathname, state: incomplete ? "partial" : "ok", reason: incomplete ? "some_sources_unavailable" : undefined, data, sources });
    }
    const pagination = parseReadQuery(pathname, params);
    const definition = APP_READ_ROUTES[pathname];
    if (!definition) throw new ProviderError("APP_ROUTE_NOT_FOUND", 404);
    const entries = await Promise.all(definition.sources.map(async id => {
      try { return { id, state: "ok", data: await (pathname === "/api/account/status" && id === "messaging.conversations" ? readAccountMessagingRows(session) : readSource(id, session, pagination)) }; }
      catch (error) {
        if (process.env.NODEHUB_SCHEMA_DIAGNOSTICS === "1") console.warn(JSON.stringify({ event: "upstream-read-error", source: id, code: /^[A-Z0-9_]{1,80}$/.test(error.code ?? "") ? error.code : "PROVIDER_READ_FAILED" }));
        if (error.status === 401) throw error;
        return { id, state: "error", code: error.code ?? "PROVIDER_READ_FAILED" };
      }
    }));
    const sources = entries.map(({ id, state, code }) => ({ id, state, ...(code ? { code } : {}) }));
    const dataById = Object.fromEntries(entries.filter(e => e.state === "ok").map(e => [e.id, e.data]));
    const d = id => dataById[id];
    const successes = entries.filter(e => e.state === "ok" && e.id !== "bridge.config").length;
    if (!successes) return assertAppEnvelope(pathname, { version: 1, route: pathname, state: "unavailable", reason: "account_sources_unavailable", data: null, sources });
    let data;
    let statisticsGroupsDegraded = false;
    let statisticsGroupsError = null;
    if (pathname === "/api/dashboard/summary") {
      const allocations = d("rewards.allocations-summary")?.[0];
      data = {
        token: { symbol: null, decimals: 6 },
        balanceMicros: micros(d("rewards.balance")), pendingMicros: micros(allocations?.pendingAmountMicros), recordedMicros: micros(allocations?.totalAmountMicros),
        rewardWindows: { todayMicros: micros(allocations?.todayAmountMicros), thisWeekMicros: micros(allocations?.thisWeekAmountMicros), last7DaysMicros: micros(allocations?.last7DaysAmountMicros) },
        daily: dailyTotals(d("rewards.daily-statistics")) ?? [], withdrawals: payouts(d("rewards.withdrawals")) ?? [],
        licenseSummary: d("licenses.uno-summary")?.[0] ?? null,
        bridge: { configuredChainCount: d("bridge.config")?.chains.length ?? null, transitAssetCount: d("bridge.transit-assets")?.length ?? null, requestCount: d("bridge.requests")?.length ?? null },
      };
    } else if (pathname === "/api/licenses") {
      const identities = new Map((d("licenses.ids") ?? []).map(row => [row.id, row]));
      data = {
        summary: d("licenses.uno-summary")?.[0] ?? null,
        groups: (d("licenses.groups") ?? []).map(({ id, name, licenseCount }) => ({ id, name, licenseCount })),
        licenses: (d("licenses.list") ?? []).map(row => projectLicenseRow(row, identities.get(row.id))),
        activationCredits: d("licenses.activation-credits") ?? null,
      };
    } else if (pathname === "/api/statistics") {
      data = {
        incentivesByHour: d("statistics.incentives-by-hour") ?? [], withdrawalsSummary: d("statistics.withdrawals-summary") ?? [], fleetSummary: d("statistics.fleet-summary") ?? [],
        licenseDaily: [], daily: dailyTotals(d("rewards.daily-statistics")) ?? [],
        licensePerformance: (d("statistics.license-performance") ?? []).map(({ licenseId, alias, nodeId, groups, leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros }) => ({ licenseId, alias, nodeId, groups: projectStatisticsGroups(groups, code => { statisticsGroupsDegraded = true; statisticsGroupsError ??= code; }), leased, bound, flagged, uptime7d, ups24hMicros, ups7dMicros, ups30dMicros, upsAllMicros })),
      };
    } else if (pathname === "/api/account/status") {
      data = { kyc: d("kyc.status") === undefined ? null : normalizeKycStatus(d("kyc.status")), wallet: d("wallet.settings") === undefined ? null : normalizeWalletSettings(d("wallet.settings")), messaging: d("messaging.conversations") === undefined ? null : normalizeMessagingSummary(d("messaging.conversations")), optedIn: d("messaging.opt-in") ?? null };
    } else if (pathname === "/api/bridge") {
      data = { configuredChainCount: d("bridge.config")?.chains.length ?? null, chains: d("bridge.config")?.chains ?? [], transitAssetCount: d("bridge.transit-assets")?.length ?? null, requestCount: d("bridge.requests")?.length ?? null, quote: null, requests: d("bridge.requests") === undefined ? [] : normalizeBridgeRequests(d("bridge.requests")) };
    } else if (pathname === "/api/rewards/withdrawals") {
      data = { withdrawals: payouts(d("rewards.withdrawals")) ?? [] };
    } else if (pathname === "/api/rewards/allocations") {
      // Task fields are provider-reported allocation metadata. Keep only the
      // bounded labels needed for a task view; IDs, wallet subjects, and raw
      // taskMetadata stay inside the server-side read projection.
      data = { allocations: (d("rewards.allocations") ?? []).map(({ id, type, description, taskKey, licenseId, createdAt, amountMicros, completedAt, availableAt }) => ({ id, type, description, taskKey, licenseId: typeof licenseId === "string" ? licenseId : null, createdAt, amountMicros: micros(amountMicros), completedAt, availableAt })) };
    } else throw new ProviderError("APP_ROUTE_NOT_FOUND", 404);
    const outputSources = sources;
    const outputData = { ...data, ...(pagination ? { pagination: pageMetadata(pagination, d(pagination.source)) } : {}), source: "upstream", fetchedAt: new Date().toISOString(), ...(statisticsGroupsDegraded ? { licensePerformanceGroupsError: statisticsGroupsError ?? "METADATA_UNAVAILABLE" } : {}) };
    const partial = statisticsGroupsDegraded || outputSources.some(source => source.state !== "ok");
    return assertAppEnvelope(pathname, { version: 1, route: pathname, state: partial ? "partial" : "ok", reason: partial ? (statisticsGroupsDegraded ? "some_statistics_metadata_unavailable" : "some_sources_unavailable") : undefined, data: outputData, sources: outputSources });
  }
  function assertOwnedLicenseRow(session, licenseId, rows) {
    // A provider ignoring the selector must never expose or mutate a different
    // license, even when that different row belongs to the same account.
    if (rows.length !== 1 || rows[0].id !== licenseId) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
    const row = rows[0];
    if (typeof row.ownerWalletAddress !== "string" || row.ownerWalletAddress.toLowerCase() !== session.walletAddress.toLowerCase()) throw new ProviderError("LICENSE_OWNER_UNVERIFIED", 403);
    return row;
  }

  function projectLicensePassTarget(row, identity = null) {
    return {
      id: row.id,
      alias: row.alias ?? identity?.alias ?? null,
      isBound: identity?.isBound === true || row.isBound === true ? true : identity?.isBound ?? row.isBound ?? null,
      isLeased: identity?.isLeased === true || row.isLeased === true ? true : identity?.isLeased ?? row.isLeased ?? null,
      leaseId: row.leaseId ?? null,
      leaseUserId: typeof row.leaseUserId === "string" && row.leaseUserId.length > 0 ? row.leaseUserId : null,
      leaseFrom: row.leaseFrom ?? null,
      leaseTo: typeof row.leaseTo === "string" && row.leaseTo.length > 0 ? row.leaseTo : null,
      deviceId: row.deviceId ?? null,
      activationStartAt: row.activationStartAt ?? null,
      activationEndAt: row.activationEndAt ?? null,
      leaseSettings: row.settings ? {
        sharePercentage:row.settings.leaseDefaultSharePercentage,
        durationMonths:row.settings.leaseDefaultDurationMonths,
        minUptimePercentage:row.settings.leaseDefaultMinUptimePercentage,
        marketplaceOn:row.settings.marketplaceOn,
      } : null,
      nodeId: typeof row.nodeId === "string" && row.nodeId.length > 0 ? row.nodeId : null,
      revoked: row.revoked === true || row.leaseRevoked === true,
      ownerWalletAddress: row.ownerWalletAddress ?? null,
      flagged: identity?.flagged === true || row.flagged === true ? true : row.flagged ?? identity?.flagged ?? null,
      flagReason: row.flagReason ?? null,
      inTransit: identity?.inTransit === true || row.inTransit === true ? true : row.inTransit ?? identity?.inTransit ?? null,
      leaseState: row.leaseState ?? null,
    };
  }

  function pointRowReportsEligibility(row) {
    // Captured license rows always carry these three. `inTransit` is optional
    // on that contract and is treated as not-in-transit only when the row
    // already reports the other flags, so a missing transit bit does not
    // force an account-wide membership download.
    return ["isBound", "isLeased", "flagged"].every((field) => row?.[field] === true || row?.[field] === false);
  }

  async function readOwnedLicenseRow(session, licenseId, requestOptions = {}) {
    const identities = await readSource("licenses.ids", session, undefined, undefined, requestOptions);
    const identity = identities.find(candidate => candidate.id === licenseId);
    if (!identity) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
    const rows = await readSource("licenses.list", session, undefined, { licenseId }, requestOptions);
    return { row: assertOwnedLicenseRow(session, licenseId, rows), identity };
  }

  async function readOwnedLicense(session, { licenseId }) {
    const { row } = await readOwnedLicenseRow(session, licenseId);
    return { id: row.id, alias: row.alias ?? "" };
  }

  async function readOwnedSupportData(session, target, window) {
    // Repeat the exact ownership check immediately before these authorized
    // reads; caller-provided IDs never grant access to another account.
    await readOwnedLicenseRow(session, target.licenseId);
    const startDate = window.startAt.slice(0, 10), endDate = window.endAt.slice(0, 10);
    const read = async (source, scope, action) => {
      try {
        const value = await action();
        return { state: "available", value, source, scope, readAt: new Date().toISOString(), observedAt: null };
      } catch (error) {
        if ([401, 403, 404].includes(error?.status)) throw error;
        return { ...unknownSupportFact("PROVIDER_READ_UNAVAILABLE"), source, scope, readAt: new Date().toISOString(), observedAt: null };
      }
    };
    const [dailyLicense, ownerKyc, ownerWithdrawals] = await Promise.all([
      read("statistics.license-daily", "authenticated_uno_license_view", async () => {
        const range = validateLicenseHistoryRange({ licenseId: target.licenseId, startDate, endDate });
        const raw = await readSource("statistics.license-daily", session, undefined, range);
        if (raw.some(row => row.licenseId !== undefined && row.licenseId !== target.licenseId || row.userId !== undefined && row.userId !== session.subjectId)) throw new ProviderError("UPSTREAM_LICENSE_MISMATCH", 403);
        const rows = normalizeLicenseHistory(raw, range);
        return rows.map(row => ({ date: row.date, uptime: row.uptime, rewardMicros: row.amountMicros, allocationCount: row.allocationCount, recordedTaskBuckets: row.buckets }));
      }),
      read("kyc.status", "uno_owner_account", async () => {
        const raw = await readSource("kyc.status", session);
        if (raw?.userId !== undefined && raw.userId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
        return projectSupportKyc(raw);
      }),
      read("rewards.withdrawals", "uno_owner_account", async () => projectSupportWithdrawals(await readSource("rewards.withdrawals", session, { source: "rewards.withdrawals", offset: 0, pageSize: 20 }))),
    ]);
    dailyLicense.measurementWindow = { startDate, endDate, timezone: "UTC", granularity: "calendar_day", currentDayMayBePartial: true };
    ownerWithdrawals.historyPartial = ownerWithdrawals.state === "available" && ownerWithdrawals.value.length === 20;
    return { version: 1, conversationWindow: window, dailyLicense, ownerAccount: { kyc: ownerKyc, withdrawals: ownerWithdrawals }, ulo: {
      earnings: unknownSupportFact(), kyc: unknownSupportFact(), withdrawals: unknownSupportFact(), taskInventory: unknownSupportFact("NO_VERIFIED_TASK_INVENTORY_READ"),
    } };
  }

  /**
   * Verified 7-day uptime and 7-day reward micros for one owned license.
   * Source: statistics.license-performance (uptime7d, ups7dMicros, ups24hMicros).
   * readAt is when NodeHub finished the provider read, not device last-seen.
   */
  async function readOwnedLicenseUloMetrics(session, { licenseId }) {
    const { row } = await readOwnedLicenseRow(session, licenseId);
    if (row.id !== licenseId) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
    const readAt = new Date().toISOString();
    const identities = await readSource("licenses.ids", session);
    const ownedCount = identities.length;
    if (ownedCount > MAX_LICENSES) throw new ProviderError("FLEET_COVERAGE_UNAVAILABLE", 502);

    let performanceRow = null;
    for (let offset = 0; offset < ownedCount; offset += 25) {
      const page = await readSource("statistics.license-performance", session, { skip: offset, take: 25 });
      if (!Array.isArray(page)) break;
      performanceRow = page.find(candidate => candidate.licenseId === licenseId) ?? performanceRow;
      if (performanceRow || page.length < 25) break;
    }

    return {
      licenseId,
      readAt,
      performanceFound: performanceRow != null,
      uptime7d: typeof performanceRow?.uptime7d === "number" && Number.isFinite(performanceRow.uptime7d) ? performanceRow.uptime7d : null,
      ups24hMicros: Number.isSafeInteger(performanceRow?.ups24hMicros) ? performanceRow.ups24hMicros : null,
      ups7dMicros: Number.isSafeInteger(performanceRow?.ups7dMicros) ? performanceRow.ups7dMicros : null,
    };
  }

  /**
   * The bound/leased facts a license action is gated on live on the validated
   * identity row, not on the list row, so they are joined by exact license ID
   * here. A null means the provider did not report the fact, which a caller
   * must treat as ineligible rather than as false.
   */
  async function readOwnedLicenseActionFacts(session, { licenseId }) {
    const { row, identity } = await readOwnedLicenseRow(session, licenseId);
    return { id: row.id, alias: row.alias ?? "", isLeased: identity?.isLeased ?? row.isLeased ?? null, isBound: identity?.isBound ?? row.isBound ?? null };
  }

  async function readOwnedMessagingTarget(session, { licenseId, conversationId }) {
    if (conversationId) {
      // Historical threads remain readable after a lease changes. Bind the
      // actual conversation to this UNO subject before projecting any content.
      const record = await readSource("messaging.conversation", session, undefined, { conversationId, take: 100 });
      if (record.conversation.id !== conversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
      if (record.conversation.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
      if (record.conversation.licenseId && record.conversation.licenseId !== licenseId) throw new ProviderError("MESSAGING_LICENSE_MISMATCH", 502);
      if (!record.conversation.licenseId) {
        // Live messaging_conversation_get omits licenseId. Bind it through the
        // allowlisted conversation summary, which the inbox already requires
        // to carry this session's unoUserId. Do not trust the caller-supplied
        // license, and do not accept a summary row that cannot prove subject
        // and license. A real miss still fails closed.
        const [bound] = await readSource("messaging.conversations", session, undefined, { bindingConversationId: conversationId });
        if (bound.licenseId !== licenseId) throw new ProviderError("MESSAGING_LICENSE_MISMATCH", 502);
      }
      const eligibilityRows = await readSource("messaging.eligibility", session, undefined, { licenseId, role: "uno" });
      const active = eligibilityRows.find(row => row.conversationId === conversationId && row.activeLeaseId === record.conversation.leaseId && row.unoUserId === session.subjectId);
      if (active?.isEligible === true) {
        // Selected active threads need the same verified inventory/lease facts
        // as the license entry point, including provider flags. Revalidate the
        // binding so a lease change during these reads cannot mix recipients.
        const current = await readOwnedMessagingTarget(session, { licenseId });
        if (current.conversationId !== conversationId || current.leaseId !== record.conversation.leaseId
          || current.eligibility.uloUserId !== record.conversation.uloUserId) {
          throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
        }
        return { ...current, conversation: record.conversation, conversationRecord: record };
      }
      return {
        licenseId, alias: record.conversation.licenseAlias ?? null, leaseId: record.conversation.leaseId,
        conversationId, conversation: record.conversation, conversationRecord: record,
        eligibility: active ?? { isEligible: false, reason: "HISTORICAL_CONVERSATION", unoOptedIn: record.myOptIn === true, uloOptedIn: record.theirOptIn === true },
      };
    }
    const { row, identity } = await readOwnedLicenseRow(session, licenseId);
    // Captured `licenses.list` rows do not carry the bound/leased flags; they are
    // joined from the validated identity list by exact license ID. Gating on the
    // list row alone would reject every real lease. The lease read below is still
    // the authoritative check.
    if (identity.isLeased !== true && row.isLeased !== true) throw new ProviderError("MESSAGING_NO_ACTIVE_LEASE", 409);

    // Ownership is verified; fresh eligibility and lease resolution can overlap.
    // Settle early errors so a failed lease leaves no unhandled promise, then
    // propagate them at the join before constructing a fully bound target.
    const eligibilityRead = readSource("messaging.eligibility", session, undefined, { licenseId, role: "uno" })
      .then(value => ({ ok: true, value }), error => ({ ok: false, error }));
    const lease = await readSource("lease.id-by-license", session, undefined, { licenseId });
    if (!lease) throw new ProviderError("MESSAGING_NO_ACTIVE_LEASE", 409);
    // Bind the ownership-checked license row to the lease payload when the
    // provider publishes a comparable lease identity. The live portal's
    // license rows derive the leased state from `nodeId` + `leaseUserId` and
    // resolve the lease code separately through `get_lease_id_by_license`, so
    // requiring a `leaseId` column here rejects every real lease. A present,
    // conflicting value still fails closed; an absent value is bound by the
    // eligibility record below, which is the provider's authoritative
    // statement of which lease this license is currently under.
    if (typeof row.leaseId === "string" && row.leaseId && row.leaseId !== lease.leaseCode) throw new ProviderError("MESSAGING_LEASE_MISMATCH", 502);

    const [conversation, eligibilityResult] = await Promise.all([
      readSource("messaging.conversation-for-lease", session, undefined, { leaseId: lease.leaseCode }),
      eligibilityRead,
    ]);
    if (!eligibilityResult.ok) throw eligibilityResult.error;
    const eligibilityRows = eligibilityResult.value;
    const eligibility = eligibilityRows.find((candidate) => candidate.activeLeaseId === lease.leaseCode);
    if (!eligibility) {
      // An explicit conflicting lease is a cross-tenant mismatch; an absent or
      // identity-less eligibility row cannot be bound to this lease at all.
      if (eligibilityRows.some((candidate) => typeof candidate.activeLeaseId === "string" && candidate.activeLeaseId && candidate.activeLeaseId !== lease.leaseCode)) throw new ProviderError("MESSAGING_LEASE_MISMATCH", 502);
      throw new ProviderError("MESSAGING_ELIGIBILITY_UNAVAILABLE", 502);
    }
    if (typeof eligibility.unoUserId !== "string" || !eligibility.unoUserId || eligibility.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    // If both provider surfaces publish the ULO identity, they must agree.
    // This keeps an ownership-checked row from being messaged through a lease
    // belonging to a different ULO while accepting the live row shape above.
    if (typeof row.leaseUserId === "string" && row.leaseUserId && typeof eligibility.uloUserId === "string" && eligibility.uloUserId && row.leaseUserId !== eligibility.uloUserId) throw new ProviderError("MESSAGING_LEASE_MISMATCH", 502);
    if (conversation && conversation.leaseId !== lease.leaseCode) throw new ProviderError("MESSAGING_LEASE_MISMATCH", 502);
    if (conversation && conversation.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    if (conversation && eligibility.conversationId && conversation.id !== eligibility.conversationId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);

    return {
      licenseId,
      alias: row.alias ?? null,
      leaseId: lease.leaseCode,
      leaseStartAt: lease.startAt,
      leaseEndAt: lease.endAt,
      // This is the completion time of these uncached provider reads, not
      // a device measurement or provider-side last-update timestamp.
      readObservedAt: new Date().toISOString(),
      conversationId: conversation?.id ?? eligibility.conversationId ?? null,
      conversation,
      eligibility,
      // This is a deliberately small, read-only context projection for the
      // message assistant. Provider identifiers stay server-side and the
      // client only receives the already-safe generated result.
      status: {
        isBound: identity.isBound ?? row.isBound ?? null,
        isLeased: identity.isLeased ?? row.isLeased ?? null,
        flagged: typeof row.flagged === "boolean" ? row.flagged : null,
        attested: typeof row.attested === "boolean" ? row.attested : null,
        isOnline: typeof row.isOnline === "boolean" ? row.isOnline : null,
        uptime: typeof row.uptime === "number" ? row.uptime : null,
        deviceName: typeof row.deviceName === "string" ? row.deviceName : null,
      },
    };
  }

  async function readOwnedMessagingPage(session, page) {
    const pagination = parseReadQuery("/api/licenses", new URLSearchParams({ page: String(page) }));
    const [identities, rows] = await Promise.all([
      readSource("licenses.ids", session),
      readSource("licenses.list", session, pagination),
    ]);
    const identityById = new Map(identities.map((row) => [row.id, row]));
    return {
      licenses: rows.map((row) => {
        const identity = identityById.get(row.id);
        return {
          id: row.id,
          alias: row.alias ?? null,
          isBound: identity?.isBound ?? row.isBound ?? null,
          isLeased: identity?.isLeased ?? row.isLeased ?? null,
          flagged: typeof row.flagged === "boolean" ? row.flagged : null,
          deviceName: typeof row.deviceName === "string" ? row.deviceName : null,
        };
      }),
      pagination: pageMetadata(pagination, rows),
    };
  }

  /**
   * Account-wide conversation summaries are only exposed when the provider's
   * messaging summary contract is enabled and schema-validated. The caller
   * decides how to represent an unavailable route; this adapter never falls
   * back to walking every license implicitly.
   */
  async function readMessagingConversationDirectory(session) {
    const path = "/rest/v1/rpc/messaging_conversations_list?select=id,licenseId,licenseAlias,unoUserId,lastMessageAt,unreadCount,isArchived"
      + "&order=lastMessageAt.desc&limit=100";
    const rows = await request(path, { method: "POST", accessToken: session.accessToken, body: {} });
    try { assertMessagingConversations(rows); } catch { throw new ProviderError("MESSAGING_CONVERSATIONS_INVALID", 502); }
    if (rows.length > 100) throw new ProviderError("MESSAGING_CONVERSATIONS_INVALID", 502);
    return rows;
  }

  async function readMessagingConversationSummaries(session) {
    const rows = await readSource("messaging.conversations", session);
    if (!Array.isArray(rows)) throw new ProviderError("MESSAGING_CONVERSATIONS_INVALID", 502);
    if (rows.some(row => row.unreadCount !== undefined && (!Number.isSafeInteger(row.unreadCount) || row.unreadCount < 0))) throw new ProviderError("MESSAGING_CONVERSATIONS_INVALID", 502);
    return rows.map(row => ({
      conversationId: typeof row.id === "string" ? row.id : null,
      licenseId: typeof row.licenseId === "string" ? row.licenseId : null,
      alias: typeof row.licenseAlias === "string" ? row.licenseAlias : null,
      leaseId: typeof row.leaseId === "string" ? row.leaseId : null,
      providerMessageId: typeof row.lastMessageId === "string" ? row.lastMessageId : null,
      latestActivityAt: typeof row.lastMessageAt === "string" ? row.lastMessageAt : null,
      unreadCount: Number.isSafeInteger(row.unreadCount) ? row.unreadCount : 0,
      isArchived: row.isArchived === true,
    }));
  }

  async function readUnreadMessagingConversationPage(session) {
    // Newest unread threads first; one snapshot per poll tick (no id cursor).
    const limit = 25;
    const path = "/rest/v1/rpc/messaging_conversations_list?select=id,licenseId,licenseAlias,lastMessageAt,unreadCount,isArchived"
      + `&unreadCount=gt.0&order=lastMessageAt.desc&limit=${limit}`;
    const rows = await request(path, { method: "POST", accessToken: session.accessToken, body: {} });
    try { assertMessagingConversations(rows); } catch { throw new ProviderError("MESSAGE_SCAN_PAGE_INVALID", 502); }
    if (rows.length > limit) throw new ProviderError("MESSAGE_SCAN_PAGINATION_UNSUPPORTED", 502);
    let previousAt = null;
    for (const row of rows) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(row.id ?? "") || !/^[A-Za-z0-9_-]{1,128}$/.test(row.licenseId ?? "")
        || !Number.isSafeInteger(row.unreadCount) || row.unreadCount < 1) {
        throw new ProviderError("MESSAGE_SCAN_PAGE_INVALID", 502);
      }
      const lastMessageAt = typeof row.lastMessageAt === "string" ? row.lastMessageAt : null;
      if (lastMessageAt !== null && previousAt !== null && lastMessageAt > previousAt) {
        throw new ProviderError("MESSAGE_SCAN_PAGE_INVALID", 502);
      }
      previousAt = lastMessageAt ?? previousAt;
    }
    return {
      candidates: rows.filter(row => row.isArchived !== true).map(row => ({
        conversationId: row.id, licenseId: row.licenseId,
        alias: typeof row.licenseAlias === "string" ? row.licenseAlias : null,
        latestActivityAt: typeof row.lastMessageAt === "string" ? row.lastMessageAt : null,
        unreadCount: row.unreadCount,
      })),
    };
  }

  async function readMessagingConversation(session, target) {
    if (!target?.conversationId) return null;
    const body = target.conversationRecord ?? await readSource("messaging.conversation", session, undefined, { conversationId: target.conversationId, take: 100 });
    if (body.conversation.id !== target.conversationId || body.conversation.leaseId !== target.leaseId) throw new ProviderError("MESSAGING_CONVERSATION_MISMATCH", 502);
    if (body.conversation.unoUserId !== session.subjectId) throw new ProviderError("UPSTREAM_SUBJECT_MISMATCH", 401);
    if (body.conversation.licenseId && body.conversation.licenseId !== target.licenseId) throw new ProviderError("MESSAGING_LICENSE_MISMATCH", 502);
    // The live RPC omits licenseId. Ownership/current-lease or selected-thread
    // summary reads already bind this target; retain every conflict check above
    // and pass that verified identity to consumers with strict binding checks.
    return { ...body, conversation: { ...body.conversation, licenseId: target.licenseId } };
  }

  // The broadcast audience is assembled from three account reads that already
  // exist and are already schema-validated: the account-wide messaging opt-in,
  // the complete license identity list (the only source that carries the
  // bound/leased flags), and the per-license messaging eligibility record. The
  // selection policy lives in the broadcast adapter; these stay reads.
  async function readLicenseIdentities(session, requestOptions) {
    const identities = await readSource("licenses.ids", session, undefined, undefined, requestOptions);
    return identities.map(({ id, alias, isBound, isLeased }) => ({ id, alias: alias ?? null, isBound, isLeased }));
  }

  async function readLicenseDailyHistory(session, { licenseId, startDate, endDate, verifiedMembership } = {}, requestOptions) {
    const range = validateLicenseHistoryRange({ licenseId, startDate, endDate });
    if (!Array.isArray(verifiedMembership) || !verifiedMembership.some(row => row?.id === licenseId)) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
    const rows = await readSource("statistics.license-daily", session, undefined, { licenseId, startDate, endDate }, requestOptions);
    return normalizeLicenseHistory(rows, range);
  }

  /**
   * Account-scoped rows for License Pass pool admission and post-write
   * readback. The identity read supplies the bound/leased booleans; the
   * selected list row supplies the provider's lease id and owner binding. A
   * pass must never use the paged dashboard projection as a readback because
   * that projection intentionally omits lease credentials and ownership facts.
   */
  async function readLicensePassTargets(session, licenseIds, requestOptions = {}) {
    if (!Array.isArray(licenseIds) || licenseIds.length === 0 || licenseIds.length > 25) throw new ProviderError("LICENSE_PASS_TARGET_INVALID", 400);
    const targets = [];
    for (const licenseId of [...new Set(licenseIds)]) {
      // Membership and the exact account-scoped row are independent reads.
      // Join only after both fresh results arrive; every pre-write validation
      // repeats both reads, without caching status or ownership across phases.
      const [identities, rows] = await Promise.all([
        readSource("licenses.ids", session, undefined, undefined, requestOptions),
        readSource("licenses.list", session, undefined, { licenseId }, requestOptions),
      ]);
      const freshIdentity = identities.find(candidate => candidate.id === licenseId);
      if (!freshIdentity) continue;
      const row = assertOwnedLicenseRow(session, licenseId, rows);
      const target = projectLicensePassTarget(row, requestOptions.requireRawRevokeFields ? null : freshIdentity);
      if (requestOptions.requireListAlias) {
        if (!Object.hasOwn(row, "alias")) throw new ProviderError("LICENSE_ALIAS_READ_UNAVAILABLE", 503);
        target.alias = row.alias;
      }
      if (requestOptions.requireRawRevokeFields) {
        if (!Object.hasOwn(row, "leaseState")) delete target.leaseState;
        if (typeof row.isBound !== "boolean" && typeof freshIdentity.isBound === "boolean") target.isBound = freshIdentity.isBound;
        if (typeof row.isLeased !== "boolean" && typeof freshIdentity.isLeased === "boolean") target.isLeased = freshIdentity.isLeased;
      }
      targets.push(target);
    }
    return targets;
  }

  /**
   * One selected license for public issuance. `licenses_get_licenses` with
   * `licenseId` is the portal's getLicense call and already carries owner,
   * lease state, and the eligibility booleans. The account-wide id list and
   * group catalog are not consulted when that row reports every boolean:
   * repeating those reads before settings, create, and readback was the
   * multi-second wait on a 5,005-license account. A row that omits a boolean
   * still merges one fresh membership record, and never guesses the flag.
   */
  // Bulk target resolution is strictly point-scoped: incomplete list facts
  // remain unknown and are rejected by the caller, with no catalog fallback.
  async function readLicensePassBulkTarget(session, licenseId, requestOptions = {}) {
    const rows = await readSource("licenses.list", session, undefined, { licenseId }, requestOptions);
    return projectLicensePassTarget(assertOwnedLicenseRow(session, licenseId, rows), null);
  }

  async function readSelectedLicensePassTarget(session, licenseId, requestOptions) {
    const rows = await readSource("licenses.list", session, undefined, { licenseId }, requestOptions);
    const row = assertOwnedLicenseRow(session, licenseId, rows);
    if (pointRowReportsEligibility(row)) {
      const reported = row.inTransit === true || row.inTransit === false ? row : { ...row, inTransit: false };
      return projectLicensePassTarget(reported, null);
    }
    const identities = await readSource("licenses.ids", session, undefined, undefined, requestOptions);
    const identity = identities.find(candidate => candidate.id === licenseId);
    if (!identity) throw new ProviderError("LICENSE_NOT_AVAILABLE", 404);
    return projectLicensePassTarget(row, identity);
  }

  /**
   * The provider's code-bearing lease read used by the issuing adapter. It is
   * intentionally separate from `readLicensePassTargets`: the latter is a
   * pre-write eligibility read and must never be answered from a cached row or
   * expose a bearer code to the caller that only needs inventory facts.
   */
  // Keep literal JSON null distinct from every other provider response.
  async function readQuarantineLease(session, licenseId) {
    return readSource("lease.id-by-license", session, undefined, { licenseId }, { requireJsonBody: true, requireStatus200: true, captureRetryAfter: true, quarantineRaw: true });
  }

  async function readQuarantineListRow(session, licenseId) {
    const rows = await readSource("licenses.list", session, undefined, { licenseId }, { captureRetryAfter: true });
    return assertOwnedLicenseRow(session, licenseId, rows);
  }

  async function readLicensePassLease(session, licenseId, requestOptions = {}) {
    // Ownership and the code are independent. Neither read is the account
    // catalog: the code RPC is one license, and the row read is the same
    // selected-license call used before the write.
    const [row, lease] = await Promise.all([
      readSource("licenses.list", session, undefined, { licenseId }, requestOptions).then(rows => assertOwnedLicenseRow(session, licenseId, rows)),
      readSource("lease.id-by-license", session, undefined, { licenseId }, requestOptions),
    ]);
    if (requestOptions?.requireLiteralNull === true && lease !== null && (!lease || typeof lease !== "object" || Array.isArray(lease))) {
      throw new ProviderError("LICENSE_PASS_LEASE_INVALID", 502);
    }
    if (!lease || typeof lease !== "object" || Array.isArray(lease)) return null;
    return {
      licenseId: row.id,
      leaseCode: lease.leaseCode,
      startAt: normalizeProviderInstant(lease.startAt),
      endAt: normalizeProviderInstant(lease.endAt),
      sharePercentage: lease.sharePercentage,
      minUptimePercentage: lease.minUptimePercentage,
    };
  }

  async function readMessagingOptIn(session) {
    return readSource("messaging.opt-in", session);
  }

  async function readWalletSettings(session) {
    return normalizeWalletSettings(await readSource("wallet.settings", session));
  }

  async function readLicensePassWalletOptions(session, { assertSession = null } = {}) {
    const walletAddress = normalizedWalletAddress(session?.walletAddress);
    if (!walletAddress || typeof session?.subjectId !== "string" || !session.subjectId) throw new ProviderError("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503);
    const [groups, walletSettings] = await Promise.all([
      readSource("licenses.groups", session),
      readWalletSettings(session),
    ]);
    if (typeof assertSession === "function") await assertSession(session);
    if (!Array.isArray(groups)) throw new ProviderError("LICENSE_PASS_GROUP_MEMBERSHIP_UNAVAILABLE", 503);
    return {
      groups,
      walletSettings,
      owner: { subjectId: session.subjectId, walletAddress },
    };
  }

  function freshReplacement(directory, nowMs) {
    const indexedAt = Date.parse(directory?.coverage?.indexedAt ?? "");
    return directory?.state === "ready"
      && directory.coverage?.state === "complete"
      && !directory.coverage?.indexing
      && directory.coverage?.detailsComplete !== false
      && Number.isFinite(indexedAt)
      && nowMs >= indexedAt
      && nowMs - indexedAt <= 30_000;
  }

  // A complete detailed catalog that is not already being rebuilt can answer a
  // forced pass read for the whole catalog TTL. Claim time still rechecks the
  // one license that is dispensed. A catalog outside that window, or one whose
  // replacement is already in progress, advances a single durable segment and
  // reports indexing so the next request resumes it.
  function completeNonRebuildingCatalog(directory, nowMs) {
    const coverage = directory?.coverage ?? {};
    const indexedAt = Date.parse(coverage.indexedAt ?? "");
    const licenses = directory?.licenses;
    return directory?.state === "ready"
      && coverage.state === "complete"
      && !coverage.indexing
      && coverage.detailsComplete !== false
      && Array.isArray(licenses)
      && Number.isSafeInteger(coverage.providerTotal)
      && coverage.indexedCount === coverage.providerTotal
      && licenses.length === coverage.providerTotal
      && Number.isFinite(indexedAt)
      && nowMs >= indexedAt
      && nowMs - indexedAt <= LICENSE_CATALOG_TTL_MS;
  }

  async function readLicensePassInventory(session, { background = null, assertSession = null, forceRefresh = false } = {}) {
    const walletAddress = normalizedWalletAddress(session?.walletAddress);
    if (!walletAddress || typeof session?.subjectId !== "string" || !session.subjectId) throw new ProviderError("LICENSE_PASS_OWNER_IDENTITY_UNAVAILABLE", 503);
    let directory = await licenseDirectory.snapshot(session, new URLSearchParams(), { background });
    const nowMs = Date.now();
    const acceptedCatalog = forceRefresh && completeNonRebuildingCatalog(directory, nowMs);
    if (!acceptedCatalog && (forceRefresh || !freshReplacement(directory, nowMs))) {
      directory = await licenseDirectory.snapshot(session, new URLSearchParams("refresh=1"), { background, waitForRefresh: true });
      if (!freshReplacement(directory, Date.now())) throw new ProviderError("LICENSE_PASS_INVENTORY_INDEXING", 503);
    }
    const [groups, walletSettings] = await Promise.all([
      readSource("licenses.groups", session),
      readWalletSettings(session),
    ]);
    if (typeof assertSession === "function") await assertSession(session);
    const coverage = acceptedCatalog
      ? { ...directory.coverage, passSnapshotMaxAgeMs: LICENSE_CATALOG_TTL_MS }
      : directory.coverage;
    return {
      snapshot: {
        state: "ready",
        // The underlying complete licenses.list walk rejects any row whose
        // ownerWalletAddress does not match this authenticated session. Keep
        // that identity private to the pass adapter; the general inventory API
        // projection never receives or emits the wallet field.
        licenses: directory.licenses.map(row => ({ ...row, ownerWalletAddress: walletAddress })),
        coverage,
      },
      groups,
      walletSettings,
      owner: { subjectId: session.subjectId, walletAddress },
    };
  }

  async function validateLicensePassSelection(session, { licenseId, groupId = null, ownerWalletAddress, assertSession = null, includeGroups = false, includeWalletSettings = true, onRead = null, pointOnly = false, signal, deadlineAt } = {}) {
    const sessionWallet = normalizedWalletAddress(session?.walletAddress);
    if (!sessionWallet || sessionWallet !== normalizedWalletAddress(ownerWalletAddress)) throw new ProviderError("LICENSE_PASS_OWNER_REQUIRED", 403);
    // Group payloads include every member license. Fetch them only when this
    // pass has an override or a selected group to revalidate. Wallet settings
    // are a parallel read and are not a terms source once the pass has its own
    // terms, so issuance can skip them. The selected-license edge function is
    // the eligibility read; there is no cheaper allowlisted single-license
    // route that reports isBound, isLeased, flagged, and inTransit.
    const needsGroups = includeGroups === true || groupId !== null;
    const readTimed = async (phase, promise) => {
      const started = performance.now();
      try {
        return await promise;
      } finally {
        if (typeof onRead === "function") {
          const ms = Math.round(performance.now() - started);
          if (Number.isFinite(ms) && ms >= 0 && ms <= 120_000) {
            try { onRead(phase, ms); } catch { /* an observer cannot change eligibility */ }
          }
        }
      }
    };
    const [target, groups, walletSettings] = await Promise.all([
      readTimed("target", pointOnly ? readLicensePassBulkTarget(session, licenseId, { signal, deadlineAt }) : readSelectedLicensePassTarget(session, licenseId, { signal, deadlineAt })),
      needsGroups ? readTimed("groups", readSource("licenses.groups", session, undefined, undefined, { signal, deadlineAt })) : Promise.resolve([]),
      includeWalletSettings === false ? Promise.resolve(null) : readTimed("wallet", readWalletSettings(session)),
      // The session refresh does not need the license row. Running it beside
      // the eligibility read keeps that round trip inside the same wait.
      typeof assertSession === "function" ? assertSession(session) : Promise.resolve(null),
    ]);
    if (!target || target.id !== licenseId || normalizedWalletAddress(target.ownerWalletAddress) !== sessionWallet) throw new ProviderError("LICENSE_PASS_TARGET_NOT_OWNED", 403);
    if (groupId !== null && !groups.some(group => group.id === groupId && group.licenseIds.includes(licenseId))) throw new ProviderError("LICENSE_PASS_GROUP_MEMBERSHIP_CHANGED", 409);
    return { target, groups, walletSettings, owner: { subjectId: session.subjectId, walletAddress: sessionWallet } };
  }

  async function readMessagingEligibility(session, licenseId) {
    return readSource("messaging.eligibility", session, undefined, { licenseId, role: "uno" });
  }

  async function readMassMessageRecipients(session) {
    return readSource("messaging.massMessageRecipients", session);
  }

  return { load, readWalletSettings, readLicensePassWalletOptions, readLicensePassInventory, validateLicensePassSelection, readOwnedLicense, readOwnedSupportData, readOwnedLicenseUloMetrics, readOwnedLicenseActionFacts, readOwnedMessagingTarget, readOwnedMessagingPage, readMessagingConversationSummaries, readMessagingConversationDirectory, readUnreadMessagingConversationPage, readMessagingConversation, readLicenseIdentities, readLicenseDailyHistory, readLicensePassTargets, readLicensePassBulkTarget, readLicensePassLease, readQuarantineLease, readQuarantineListRow, readMessagingOptIn, readMessagingEligibility, readMassMessageRecipients, readAuthenticatedSource: (session, source, pagination, extra, requestOptions) => readSource(source, session, pagination, extra, requestOptions), invalidateLicenseDirectory: session => { licenseLookup.invalidate(session); return licenseDirectory.invalidate(session); } };
}
