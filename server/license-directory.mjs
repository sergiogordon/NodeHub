import { ProviderError } from "./provider-http.mjs";

export const LICENSE_DIRECTORY_SEARCH_ROUTE = "/api/licenses/search";
export const LICENSE_DIRECTORY_GROUPS_ROUTE = "/api/licenses/groups";

const PAGE_SIZE = 100;
const PROVIDER_PAGE_SIZE = 20;
const MAX_PAGE = 100_000;
const MAX_RECORDS = 250_000;
const MAX_GROUPS = 10_000;
const MAX_CONCURRENCY = 4;
const DEFAULT_TTL_MS = 120_000;
const MAX_CACHE_ENTRIES = 32;
const QUERY_CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

function singleParam(params, key) {
  const values = params.getAll(key);
  if (values.length > 1) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return values[0];
}

function parsePage(value, fallback = 1) {
  const raw = value ?? String(fallback);
  if (!/^[1-9]\d{0,5}$/.test(raw)) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 400);
  const page = Number(raw);
  if (!Number.isSafeInteger(page) || page < 1 || page > MAX_PAGE) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 400);
  return page;
}

function parsePageSize(value) {
  const raw = value ?? String(PAGE_SIZE);
  if (!/^\d{1,3}$/.test(raw)) throw new ProviderError("LICENSE_DIRECTORY_PAGE_SIZE_INVALID", 400);
  const pageSize = Number(raw);
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > PAGE_SIZE) throw new ProviderError("LICENSE_DIRECTORY_PAGE_SIZE_INVALID", 400);
  return pageSize;
}

function parseQueryValue(value) {
  const query = (value ?? "").trim().toLocaleLowerCase();
  if (query.length > 120 || QUERY_CONTROL_CHARACTERS.test(query)) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return query;
}

function parseBoolean(value) {
  if (value === undefined) return false;
  if (value === "true" || value === "1") return true;
  if (value === "false" || value === "0") return false;
  throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
}

const DIRECTORY_STATUSES = new Set(["all", "reporting", "leased", "bound", "flagged", "transit"]);

function parseStatus(value) {
  const status = value ?? "all";
  if (!DIRECTORY_STATUSES.has(status)) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
  return status;
}

function assertAllowedKeys(params, keys) {
  for (const key of params.keys()) if (!keys.includes(key)) throw new ProviderError("LICENSE_DIRECTORY_QUERY_INVALID", 400);
}

export function parseLicenseDirectoryQuery(params = new URLSearchParams()) {
  assertAllowedKeys(params, ["q", "page", "pageSize", "leasedOnly", "status", "attestedOnly", "onlineOnly", "inTransitOnly"]);
  return Object.freeze({
    query: parseQueryValue(singleParam(params, "q")),
    page: parsePage(singleParam(params, "page")),
    pageSize: parsePageSize(singleParam(params, "pageSize")),
    leasedOnly: parseBoolean(singleParam(params, "leasedOnly")),
    status: parseStatus(singleParam(params, "status")),
    attestedOnly: parseBoolean(singleParam(params, "attestedOnly")),
    onlineOnly: parseBoolean(singleParam(params, "onlineOnly")),
    inTransitOnly: parseBoolean(singleParam(params, "inTransitOnly")),
  });
}

export function parseLicenseDirectoryGroupsQuery(params = new URLSearchParams()) {
  assertAllowedKeys(params, ["q"]);
  return Object.freeze({ query: parseQueryValue(singleParam(params, "q")) });
}

function sessionKey(session) {
  if (!session || typeof session.subjectId !== "string" || !session.subjectId || typeof session.walletAddress !== "string" || !session.walletAddress) {
    throw new ProviderError("SIGN_IN_REQUIRED", 401);
  }
  return `${session.subjectId}:${session.walletAddress.toLocaleLowerCase()}`;
}

function totalCountFromRows(rows) {
  const counts = rows.map(row => row?.totalCount).filter(value => Number.isSafeInteger(value) && value >= 0);
  if (!counts.length || !counts.every(value => value === counts[0])) return null;
  return counts[0];
}

function normalized(value) {
  return typeof value === "string" ? value.trim().toLocaleLowerCase() : "";
}

function compactId(value) {
  return normalized(value).replace(/[^a-z0-9]/g, "");
}

function grams(value) {
  if (value.length < 3) return [];
  const result = new Set();
  for (let index = 0; index <= value.length - 3; index += 1) result.add(value.slice(index, index + 3));
  return [...result];
}

function searchText(row) {
  return [row.alias, row.id, row.nodeId, row.deviceName, row.flagReason].map(normalized).filter(Boolean).join(" ");
}

function isReporting(row) {
  return row.isOnline === true || row.validationLastSuccessAt != null;
}

function summarize(records) {
  const counts = { all: records.length, reporting: 0, leased: 0, bound: 0, flagged: 0, transit: 0 };
  for (const record of records) {
    if (isReporting(record)) counts.reporting += 1;
    if (record.isLeased === true) counts.leased += 1;
    if (record.isBound === true) counts.bound += 1;
    if (record.flagged === true) counts.flagged += 1;
    if (record.inTransit === true) counts.transit += 1;
  }
  return counts;
}

function matchesFilters(record, selection) {
  if (selection.status === "reporting" && !isReporting(record)) return false;
  if (selection.status === "leased" && record.isLeased !== true) return false;
  if (selection.status === "bound" && record.isBound !== true) return false;
  if (selection.status === "flagged" && record.flagged !== true) return false;
  if (selection.status === "transit" && record.inTransit !== true) return false;
  if (selection.attestedOnly && record.attested !== true) return false;
  if (selection.onlineOnly && record.isOnline !== true) return false;
  if (selection.inTransitOnly && record.inTransit !== true) return false;
  return true;
}

function intersect(left, right) {
  const result = new Set();
  for (const value of left) if (right.has(value)) result.add(value);
  return result;
}

function unionInto(target, values) {
  if (!values) return;
  for (const value of values) target.add(value);
}

function pageInfo(page, pageSize, returnedCount, totalCount) {
  const nextPage = page * pageSize < totalCount ? page + 1 : null;
  return { page, pageSize, returnedCount, totalCount, nextPage, unavailable: false };
}

function chunk(values, size) {
  const chunks = [];
  for (let index = 0; index < values.length; index += size) chunks.push(values.slice(index, index + size));
  return chunks;
}

function projectGroup(group) {
  if (!group || typeof group !== "object" || typeof group.id !== "string" || typeof group.name !== "string" || !Number.isSafeInteger(group.licenseCount) || group.licenseCount < 0) {
    throw new ProviderError("LICENSE_DIRECTORY_GROUP_SCHEMA_INVALID", 502);
  }
  return { id: group.id, name: group.name, licenseCount: group.licenseCount };
}

export function createLicenseDirectory({ readPage, readMembership, readGroups, projectLicense, now = Date.now, ttlMs = DEFAULT_TTL_MS } = {}) {
  if (typeof readPage !== "function" || typeof readMembership !== "function" || typeof readGroups !== "function" || typeof projectLicense !== "function") throw new Error("LICENSE_DIRECTORY_DEPENDENCY_INVALID");
  if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000 || ttlMs > 900_000) throw new Error("LICENSE_DIRECTORY_TTL_INVALID");
  const cache = new Map();
  const groupCache = new Map();
  const touch = (store, key, value) => { store.delete(key); store.set(key, value); return value; };

  async function build(session) {
    const key = sessionKey(session);
    const first = await readPage(session, { offset: 0, pageSize: PAGE_SIZE });
    if (!Array.isArray(first) || first.length > PAGE_SIZE) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
    const rows = [];
    const addPage = (pageRows, offset) => {
      if (!Array.isArray(pageRows) || pageRows.length > PAGE_SIZE) throw new ProviderError("LICENSE_DIRECTORY_PAGE_INVALID", 502);
      pageRows.forEach((row, index) => rows.push({ row, offset: offset + index }));
    };
    addPage(first, 0);
    const reportedTotal = totalCountFromRows(first);
    if (reportedTotal !== null && reportedTotal > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
    // Some provider responses keep the observed 20-row page size even when a
    // larger take is requested. Infer that effective boundary so the index
    // never skip ranges and fail closed only when the provider truly drifts.
    const effectivePageSize = first.length > 0 && first.length < PAGE_SIZE ? first.length : PAGE_SIZE;

    if (reportedTotal !== null) {
      const offsets = [];
      for (let offset = effectivePageSize; offset < reportedTotal; offset += effectivePageSize) offsets.push(offset);
      for (const batch of chunk(offsets, MAX_CONCURRENCY)) {
        const pages = await Promise.all(batch.map(offset => readPage(session, { offset, pageSize: effectivePageSize })));
        pages.forEach((pageRows, index) => addPage(pageRows, batch[index]));
      }
    } else {
      let offset = first.length;
      let pageRows;
      while (first.length === PAGE_SIZE || (rows.length > 0 && rows.at(-1)?.row)) {
        if (offset > MAX_RECORDS) throw new ProviderError("LICENSE_DIRECTORY_TOO_LARGE", 503);
        pageRows = await readPage(session, { offset, pageSize: effectivePageSize });
        addPage(pageRows, offset);
        if (pageRows.length < effectivePageSize) break;
        offset += pageRows.length;
      }
    }

    const seen = new Set();
    const orderedRows = rows.sort((left, right) => left.offset - right.offset).map(({ row, offset }) => {
      if (!row || typeof row.id !== "string" || !row.id || seen.has(row.id)) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);
      seen.add(row.id);
      return { row, offset };
    });
    if (reportedTotal !== null && seen.size !== reportedTotal) throw new ProviderError("LICENSE_DIRECTORY_INCOMPLETE", 503);

    const membership = await readMembership(session);
    if (!Array.isArray(membership)) throw new ProviderError("LICENSE_DIRECTORY_SOURCE_INVALID", 502);
    const identityById = new Map(membership.filter(row => row && typeof row.id === "string").map(row => [row.id, row]));
    const records = orderedRows.map(({ row, offset }) => {
      const projected = projectLicense(row, identityById.get(row.id));
      if (!projected || projected.id !== row.id) throw new ProviderError("LICENSE_DIRECTORY_PROJECTION_INVALID", 502);
      return Object.freeze({ ...projected, sourcePage: Math.floor(offset / PROVIDER_PAGE_SIZE) + 1 });
    });
    const suffixIndex = new Map();
    const trigramIndex = new Map();
    const recordsById = new Map();
    for (const record of records) {
      recordsById.set(record.id, record);
      const suffix = compactId(record.id).slice(-4);
      if (suffix.length === 4) {
        if (!suffixIndex.has(suffix)) suffixIndex.set(suffix, new Set());
        suffixIndex.get(suffix).add(record.id);
      }
      for (const gram of grams(searchText(record))) {
        if (!trigramIndex.has(gram)) trigramIndex.set(gram, new Set());
        trigramIndex.get(gram).add(record.id);
      }
    }

    return Object.freeze({
      key,
      indexedAt: new Date(now()).toISOString(),
      records,
      recordsById,
      totalCount: reportedTotal ?? records.length,
      suffixIndex,
      trigramIndex,
    });
  }

  async function getGroups(session) {
    const key = sessionKey(session);
    const cached = groupCache.get(key);
    if (cached?.groups && cached.expires > now()) return touch(groupCache, key, cached);
    if (cached?.pending) return cached.pending;
    if (groupCache.size >= MAX_CACHE_ENTRIES) groupCache.delete(groupCache.keys().next().value);
    const pending = Promise.resolve().then(async () => {
      const rawGroups = await readGroups(session);
      if (!Array.isArray(rawGroups) || rawGroups.length > MAX_GROUPS) throw new ProviderError("LICENSE_DIRECTORY_SOURCE_INVALID", 502);
      return { key, groups: rawGroups.map(projectGroup).sort((left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id)), indexedAt: new Date(now()).toISOString() };
    });
    groupCache.set(key, { pending });
    pending.then(value => {
      if (groupCache.get(key)?.pending !== pending) return;
      groupCache.set(key, { ...value, expires: now() + ttlMs });
    }, () => {
      if (groupCache.get(key)?.pending === pending) groupCache.delete(key);
    });
    return pending;
  }

  async function get(session) {
    const key = sessionKey(session);
    const cached = cache.get(key);
    if (cached?.index && cached.expires > now()) return touch(cache, key, cached).index;
    if (cached?.pending) return cached.pending;
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value);
    const pending = build(session);
    cache.set(key, { pending });
    pending.then(index => {
      if (cache.get(key)?.pending !== pending) return;
      cache.set(key, { index, expires: now() + ttlMs });
    }, () => {
      if (cache.get(key)?.pending === pending) cache.delete(key);
    });
    return pending;
  }

  async function search(session, params = new URLSearchParams()) {
    const selection = parseLicenseDirectoryQuery(params);
    const index = await get(session);
    let candidateIds;
    if (!selection.query) {
      candidateIds = new Set(index.records.map(record => record.id));
    } else {
      candidateIds = new Set();
      if (/^[a-z0-9]{4}$/.test(selection.query)) unionInto(candidateIds, index.suffixIndex.get(selection.query));
      const queryGrams = grams(selection.query);
      if (queryGrams.length) {
        const gramSets = queryGrams.map(gram => index.trigramIndex.get(gram) ?? new Set()).sort((left, right) => left.size - right.size);
        let trigramMatches = gramSets[0] ?? new Set();
        for (const gramSet of gramSets.slice(1)) trigramMatches = intersect(trigramMatches, gramSet);
        unionInto(candidateIds, trigramMatches);
      } else {
        unionInto(candidateIds, index.records.map(record => record.id));
      }
    }
    const queryMatches = [...candidateIds].map(id => index.recordsById.get(id)).filter(Boolean).filter(record => {
      if (selection.leasedOnly && record.isLeased !== true) return false;
      return !selection.query || searchText(record).includes(selection.query);
    });
    const matches = queryMatches.filter(record => matchesFilters(record, selection)).sort((left, right) => (left.alias ?? "").localeCompare(right.alias ?? "") || left.id.localeCompare(right.id));
    const start = (selection.page - 1) * selection.pageSize;
    return {
      query: selection.query,
      licenses: matches.slice(start, start + selection.pageSize),
      pagination: pageInfo(selection.page, selection.pageSize, Math.max(0, Math.min(selection.pageSize, matches.length - start)), matches.length),
      counts: summarize(queryMatches),
      coverage: { state: "complete", indexedCount: index.records.length, providerTotal: index.totalCount, indexedAt: index.indexedAt },
    };
  }

  async function groups(session, params = new URLSearchParams()) {
    const selection = parseLicenseDirectoryGroupsQuery(params);
    const index = await getGroups(session);
    const filtered = selection.query ? index.groups.filter(group => `${group.name} ${group.id}`.toLocaleLowerCase().includes(selection.query)) : index.groups;
    return {
      query: selection.query,
      groups: filtered,
      coverage: { state: "complete", indexedCount: null, providerTotal: null, indexedAt: index.indexedAt },
    };
  }

  function invalidate(session) {
    const key = sessionKey(session);
    cache.delete(key);
    groupCache.delete(key);
  }

  return Object.freeze({ get, search, groups, invalidate });
}
