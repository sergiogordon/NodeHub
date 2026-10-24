import { ProviderError } from "./provider-http.mjs";

/**
 * Tasks timeframe report.
 *
 * `rewards_get_allocations` and `rewards_get_allocations_summary` have no
 * date parameters (see docs/unetwork-api-map.md). Every number on the Tasks
 * page is therefore aggregated here from the allocation rows, on Central Time
 * boundaries, and reused for the strip, the chart, the By task table, and
 * the paged list. The summary RPC is not mixed in, so a window cannot show
 * a lifetime total beside a filtered list.
 *
 * 1D is the current America/Chicago calendar day, bucketed by hour. 7D and
 * 30D are that many CT calendar days ending today, bucketed by day. All-Time
 * is the whole walk, bucketed by CT week (Monday start). The row instant is
 * `completedAt`, or `createdAt` when the provider has not completed the row,
 * so a pending unlock still lands on a day.
 */
export const TASK_REPORT_ROUTE = "/api/rewards/task-report";
export const TASK_ALLOCATIONS_ROUTE = "/api/rewards/task-allocations";
export const TASK_TIME_ZONE = "America/Chicago";
export const TASK_WINDOWS = Object.freeze(["1d", "7d", "30d", "all"]);
export const TASK_PAGE_SIZE = 20;
export const TASK_REPORT_PAGE_READS = 4;
const TINY_SHARE_HUNDREDTHS = 200n;
const MAX_NAMED_STACKS = 4;
const MAX_WEEKS = 104;
const FRESH_MS = 120_000;
const STALE_MS = 5 * 60_000;
const MAX_CACHE = 8;
const MAX_EXPORT = 20_000;
const MICROS = /^-?\d{1,128}$/;

const KNOWN_LABELS = Object.freeze({
  __telemetry__: "Extended Telemetry",
  cli_task: "Caller ID Testing",
});

function fail(code, status = 502) {
  throw new ProviderError(code, status);
}

function familyKey(taskKey) {
  const trimmed = typeof taskKey === "string" ? taskKey.trim() : "";
  return trimmed || "__telemetry__";
}

export function taskFamilyLabel(key) {
  if (KNOWN_LABELS[key]) return KNOWN_LABELS[key];
  const spaced = key.replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim();
  if (!spaced) return key;
  return spaced.split(/\s+/).map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ").replace(/\bsnr\b/gi, "S&R");
}

const ctFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: TASK_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

function localParts(instant) {
  return Object.fromEntries(ctFormat.formatToParts(new Date(instant)).filter(part => part.type !== "literal").map(part => [part.type, part.value]));
}

function stampCentralTime(row) {
  const parts = localParts(row.at);
  row.day = dateLabel(parts);
  row.hour = parts.hour;
  row.week = mondayLabel(row.day);
  return row;
}

function dateLabel(parts) {
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDays(label, days) {
  const [year, month, day] = label.split("-").map(Number);
  const probe = new Date(Date.UTC(year, month - 1, day));
  probe.setUTCDate(probe.getUTCDate() + days);
  return probe.toISOString().slice(0, 10);
}

function utcFromLocal(label, hour = 0) {
  const [year, month, day] = label.split("-").map(Number);
  let guess = Date.UTC(year, month - 1, day, hour, 0, 0);
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const observed = localParts(guess);
    const observedUtc = Date.UTC(Number(observed.year), Number(observed.month) - 1, Number(observed.day), Number(observed.hour), 0, 0);
    const targetUtc = Date.UTC(year, month - 1, day, hour, 0, 0);
    const delta = targetUtc - observedUtc;
    if (delta === 0) return guess;
    guess += delta;
  }
  fail("TASK_REPORT_TIMEZONE_INVALID", 500);
}

export function ctDayBounds(now) {
  const label = dateLabel(localParts(now));
  return { label, start: utcFromLocal(label, 0), end: utcFromLocal(addDays(label, 1), 0) };
}

function windowBounds(windowId, now) {
  const today = ctDayBounds(now);
  if (windowId === "1d") return { start: today.start, end: today.end, bucket: "hour" };
  if (windowId === "7d") return { start: utcFromLocal(addDays(today.label, -6), 0), end: today.end, bucket: "day" };
  if (windowId === "30d") return { start: utcFromLocal(addDays(today.label, -29), 0), end: today.end, bucket: "day" };
  return { start: null, end: null, bucket: "week" };
}

function mondayLabel(dayLabel) {
  const utc = Date.parse(`${dayLabel}T00:00:00.000Z`);
  const day = new Date(utc).getUTCDay();
  const delta = day === 0 ? 6 : day - 1;
  return new Date(utc - delta * 86_400_000).toISOString().slice(0, 10);
}

function rowMicros(value) {
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === "string" && MICROS.test(value)) return BigInt(value);
  return null;
}

function rowInstant(row) {
  const raw = row.completedAt || row.createdAt;
  if (typeof raw !== "string") return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

export function compactAllocation(row) {
  if (!row || typeof row.id !== "string" || row.id.length === 0) fail("TASK_REPORT_IDENTITY_UNAVAILABLE");
  const micros = rowMicros(row.amountMicros);
  if (micros === null) fail("TASK_REPORT_AMOUNT_INVALID");
  const at = rowInstant(row);
  if (at === null) fail("TASK_REPORT_DATE_UNAVAILABLE");
  const created = typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt)) ? Date.parse(row.createdAt) : at;
  const completed = typeof row.completedAt === "string" && Number.isFinite(Date.parse(row.completedAt)) ? Date.parse(row.completedAt) : null;
  let unlock = null;
  if (row.availableAt !== undefined && row.availableAt !== null && row.availableAt !== "") {
    const unlockMs = Date.parse(row.availableAt);
    if (!Number.isFinite(unlockMs)) fail("TASK_REPORT_UNLOCK_UNAVAILABLE");
    unlock = unlockMs;
  }
  const license = typeof row.licenseId === "string" ? row.licenseId : "";
  const text = [row.description, row.type].filter(value => typeof value === "string").join(" ").slice(0, 80);
  return { id: row.id, at, created, completed, key: familyKey(row.taskKey), micros: micros.toString(), unlock, license, text };
}

function fingerprint(row) {
  return [row.micros, row.at, row.unlock ?? "", row.license, row.key].join("\u0001");
}

export function indexAllocations(rows) {
  const indexed = [];
  const seen = new Map();
  for (const row of rows) {
    const compact = compactAllocation(row);
    const previous = seen.get(compact.id);
    const next = fingerprint(compact);
    if (previous !== undefined && previous !== next) fail("TASK_REPORT_CONFLICT");
    if (previous !== undefined) continue;
    seen.set(compact.id, next);
    indexed.push(stampCentralTime(compact));
  }
  indexed.sort((left, right) => right.at - left.at || right.id.localeCompare(left.id));
  return indexed;
}

function hourLabel(hour) {
  const value = Number(hour);
  const suffix = value < 12 ? "AM" : "PM";
  const shown = value % 12 === 0 ? 12 : value % 12;
  return `${shown} ${suffix}`;
}

function dayText(label) {
  const [year, month, day] = label.split("-").map(Number);
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, day)));
}

function bucketPlan(windowId, bounds, now) {
  if (windowId === "1d") {
    const currentHour = Number(localParts(Math.min(now, bounds.end - 1)).hour);
    const keys = [];
    for (let hour = 0; hour <= currentHour; hour += 1) keys.push(String(hour).padStart(2, "0"));
    return { keys, label: key => hourLabel(key), bucketOf: row => row.hour };
  }
  if (windowId === "7d" || windowId === "30d") {
    const days = windowId === "7d" ? 7 : 30;
    const endLabel = dateLabel(localParts(bounds.end - 1));
    const keys = [];
    for (let offset = days - 1; offset >= 0; offset -= 1) keys.push(addDays(endLabel, -offset));
    return { keys, label: dayText, bucketOf: row => row.day };
  }
  return { keys: null, label: key => `Week of ${dayText(key)}`, bucketOf: row => row.week };
}

function stackRank(key) {
  if (key === "cli_task") return 0;
  if (key === "__other__") return 1;
  if (key === "__telemetry__") return 2;
  return 3;
}

function stackKeys(familyTotals) {
  const total = [...familyTotals.values()].reduce((sum, bucket) => sum + bucket.total, 0n);
  const named = [];
  const forced = ["__telemetry__", "cli_task"];
  for (const key of forced) if (familyTotals.has(key)) named.push(key);
  const extras = [...familyTotals.keys()]
    .filter(key => !forced.includes(key))
    .map(key => ({ key, total: familyTotals.get(key).total }))
    .filter(entry => total === 0n || entry.total * 10000n / (total < 0n ? -total : total) >= TINY_SHARE_HUNDREDTHS)
    .sort((left, right) => (right.total > left.total ? 1 : right.total < left.total ? -1 : left.key.localeCompare(right.key)));
  for (const entry of extras) {
    if (named.length >= MAX_NAMED_STACKS) break;
    named.push(entry.key);
  }
  return named;
}

function emptyFamily(key) {
  return { key, total: 0n, pending: 0n, count: 0, licenses: new Set() };
}

export function buildWindow(indexed, windowId, now) {
  const bounds = windowBounds(windowId, now);
  const selected = indexed.filter(row => (bounds.start === null || row.at >= bounds.start) && (bounds.end === null || row.at < bounds.end));
  const families = new Map();
  let nextUnlock = null;
  for (const row of selected) {
    const amount = BigInt(row.micros);
    const bucket = families.get(row.key) ?? emptyFamily(row.key);
    bucket.total += amount;
    bucket.count += 1;
    if (row.unlock !== null && row.unlock > now) {
      bucket.pending += amount;
      if (nextUnlock === null || row.unlock < nextUnlock) nextUnlock = row.unlock;
    }
    if (amount > 0n && row.license) bucket.licenses.add(row.license);
    families.set(row.key, bucket);
  }
  const named = new Set(stackKeys(families));
  const plan = bucketPlan(windowId, bounds, now);
  const buckets = new Map();
  const ensure = key => {
    if (!buckets.has(key)) buckets.set(key, new Map());
    return buckets.get(key);
  };
  if (plan.keys) for (const key of plan.keys) ensure(key);
  for (const row of selected) {
    const key = plan.bucketOf(row);
    const stack = named.has(row.key) ? row.key : "__other__";
    const series = ensure(key);
    series.set(stack, (series.get(stack) ?? 0n) + BigInt(row.micros));
  }
  let keys = plan.keys ? [...plan.keys] : [...buckets.keys()].sort();
  let truncated = false;
  if (!plan.keys && keys.length > MAX_WEEKS) {
    keys = keys.slice(-MAX_WEEKS);
    truncated = true;
  }
  const series = keys.map(key => ({
    key,
    label: plan.label(key),
    stacks: [...(buckets.get(key) ?? new Map()).entries()]
      .map(([stack, micros]) => ({ key: stack, label: stack === "__other__" ? "Other" : taskFamilyLabel(stack), micros: micros.toString() }))
      .filter(stack => stack.micros !== "0")
      .sort((left, right) => stackRank(left.key) - stackRank(right.key) || left.label.localeCompare(right.label)),
  }));
  const familyRows = [...families.values()].map(bucket => ({
    key: bucket.key,
    label: taskFamilyLabel(bucket.key),
    allocationCount: bucket.count,
    totalMicros: bucket.total.toString(),
    pendingMicros: bucket.pending.toString(),
    earnedMicros: (bucket.total - bucket.pending).toString(),
    licenseCount: bucket.licenses.size,
  })).sort((left, right) => {
    const rank = (key) => key === "cli_task" ? 0 : key === "__telemetry__" ? 1 : 2;
    return rank(left.key) - rank(right.key) || left.label.localeCompare(right.label);
  });
  const total = familyRows.reduce((sum, row) => sum + BigInt(row.totalMicros), 0n);
  const pending = familyRows.reduce((sum, row) => sum + BigInt(row.pendingMicros), 0n);
  return {
    window: windowId,
    bucket: bounds.bucket,
    basis: "America/Chicago",
    oneD: "Current Central Time day",
    chartNote: truncated ? "Weekly bars show the latest 104 Central Time weeks. Totals include the full window." : bounds.bucket === "hour" ? "Hours of the current Central Time day" : bounds.bucket === "day" ? "Central Time days" : "Central Time weeks, Monday start",
    summary: {
      earnedMicros: (total - pending).toString(),
      pendingMicros: pending.toString(),
      totalMicros: total.toString(),
      allocationCount: selected.length,
      nextUnlockAt: nextUnlock === null ? null : new Date(nextUnlock).toISOString(),
    },
    families: familyRows,
    series,
  };
}

export function buildTaskReport(rows, now = Date.now()) {
  const indexed = indexAllocations(rows);
  const windows = Object.fromEntries(TASK_WINDOWS.map(windowId => [windowId, buildWindow(indexed, windowId, now)]));
  return { indexed, windows, builtAt: new Date(now).toISOString() };
}

function matches(row, { task, status, query, now }) {
  if (task && task !== "all" && row.key !== task) return false;
  const pending = row.unlock !== null && row.unlock > now;
  if (status === "pending" && !pending) return false;
  if (status === "completed" && pending) return false;
  if (!query) return true;
  const needle = query.toLocaleLowerCase();
  return [taskFamilyLabel(row.key), row.key, row.license, row.id, row.text].some(value => value.toLocaleLowerCase().includes(needle));
}

export function pageTaskIndex(indexed, { window: windowId = "all", task = "all", status = "all", query = "", page = 1, now = Date.now(), exportAll = false } = {}) {
  if (!TASK_WINDOWS.includes(windowId)) fail("TASK_REPORT_WINDOW_INVALID", 400);
  const bounds = windowBounds(windowId, now);
  const filtered = indexed.filter(row => (bounds.start === null || row.at >= bounds.start) && (bounds.end === null || row.at < bounds.end) && matches(row, { task, status, query, now }));
  const pageCount = Math.max(1, Math.ceil(filtered.length / TASK_PAGE_SIZE));
  const safePage = Math.min(Math.max(1, page), pageCount);
  const slice = exportAll ? filtered.slice(0, MAX_EXPORT) : filtered.slice((safePage - 1) * TASK_PAGE_SIZE, safePage * TASK_PAGE_SIZE);
  return {
    allocations: slice.map(row => ({
      id: row.id,
      taskKey: row.key === "__telemetry__" ? null : row.key,
      licenseId: row.license || null,
      createdAt: new Date(row.created).toISOString(),
      amountMicros: row.micros,
      availableAt: row.unlock === null ? null : new Date(row.unlock).toISOString(),
      completedAt: row.completed === null ? null : new Date(row.completed).toISOString(),
    })),
    page: safePage,
    pageCount,
    totalCount: filtered.length,
    truncated: exportAll && filtered.length > MAX_EXPORT,
    nextPage: safePage < pageCount ? safePage + 1 : null,
  };
}

const cache = new Map();

function remember(key, value) {
  if (cache.size >= MAX_CACHE) cache.delete(cache.keys().next().value);
  cache.set(key, value);
}

export function clearTaskReportCache() {
  cache.clear();
}

export function cacheTaskReport(key, rows, now = Date.now()) {
  const report = buildTaskReport(rows, now);
  const entry = { report, freshUntil: now + FRESH_MS, staleUntil: now + STALE_MS, ready: true };
  remember(key, entry);
  return entry;
}

export function readCachedTaskReport(key, now = Date.now()) {
  const entry = cache.get(key);
  if (!entry?.ready) return null;
  if (now <= entry.freshUntil) return { entry, cache: "hit" };
  if (now <= entry.staleUntil) return { entry, cache: "stale" };
  return null;
}

function publish(entry, cacheState, windowId) {
  const report = entry.report.windows[windowId];
  return {
    state: "ready",
    cache: cacheState,
    source: "upstream",
    fetchedAt: entry.report.builtAt,
    timeZone: TASK_TIME_ZONE,
    ...report,
  };
}

/**
 * One bounded continuation of a live walk. The free-plan Worker allows 50
 * subrequests, so a lifetime account is never read inside one invocation.
 * The accumulator stays in the isolate cache; a later request continues it.
 */
function finishEntry(entry, now) {
  entry.rows.sort((left, right) => right.at - left.at || right.id.localeCompare(left.id));
  entry.report = { windows: Object.fromEntries(TASK_WINDOWS.map(windowId => [windowId, buildWindow(entry.rows, windowId, now)])), builtAt: new Date(now).toISOString() };
  entry.ready = true;
  entry.freshUntil = now + FRESH_MS;
  entry.staleUntil = now + STALE_MS;
}

async function pump(entry, readPage, now, pageSize, maxReads) {
  let reads = 0;
  while (reads < maxReads && !entry.ready) {
    if (entry.tail) {
      const probe = await readPage(entry.offset, pageSize);
      if (!Array.isArray(probe) || probe.length) fail("TASK_REPORT_PAGINATION_INVALID");
      finishEntry(entry, now);
      break;
    }
    const count = Math.min(4, maxReads - reads);
    // Offset pages are independent. Bound both concurrent requests and total
    // reads so one continuation returns promptly and stays within Worker limits.
    const pages = await Promise.all(Array.from({ length: count }, (_, index) => readPage(entry.offset + index * pageSize, pageSize)));
    reads += count;
    for (const page of pages) {
      if (!Array.isArray(page) || page.length > pageSize) fail("TASK_REPORT_PAGE_INVALID");
      if (entry.ready || entry.tail) {
        if (page.length) fail("TASK_REPORT_PAGINATION_INVALID");
        continue;
      }
      if (!page.length) { finishEntry(entry, now); continue; }
      const accepted = [];
      for (const row of page) {
        const compact = compactAllocation(row);
        const mark = fingerprint(compact);
        const previous = entry.seen.get(compact.id);
        if (previous !== undefined && previous !== mark) fail("TASK_REPORT_CONFLICT");
        if (previous === undefined) { entry.seen.set(compact.id, mark); accepted.push(stampCentralTime(compact)); }
      }
      if (!accepted.length) fail("TASK_REPORT_PAGINATION_INVALID");
      if (entry.rows.length + accepted.length > 200_000) fail("TASK_REPORT_COVERAGE_LIMIT");
      entry.rows.push(...accepted);
      entry.offset += page.length;
      if (page.length < pageSize) entry.tail = true;
    }
  }
}

export async function advanceLiveTaskReport({ key, readPage, now = Date.now(), pageSize = 500, maxReads = TASK_REPORT_PAGE_READS, schedule = null }) {
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 500 || !Number.isSafeInteger(maxReads) || maxReads < 1 || maxReads > 16) fail("TASK_REPORT_LIMIT_INVALID", 400);
  const cached = readCachedTaskReport(key, now);
  if (cached?.cache === "hit") return { pumped: false };
  let entry = cache.get(key);
  if (!entry || (entry.ready && entry.staleUntil <= now)) {
    entry = { rows: [], offset: 0, seen: new Map(), ready: false, freshUntil: 0, staleUntil: 0, report: null, lock: null };
    remember(key, entry);
  }
  if (entry.ready && cached?.cache === "stale") {
    if (!entry.refresh) entry.refresh = { rows: [], offset: 0, seen: new Map(), ready: false, lock: null };
    const refresh = entry.refresh;
    if (!refresh.ready && !refresh.lock) refresh.lock = pump(refresh, readPage, now, pageSize, maxReads).catch(error => { if (entry.refresh === refresh) entry.refresh = null; throw error; }).finally(() => { refresh.lock = null; });
    const work = (refresh.lock ?? Promise.resolve()).then(() => {
      if (refresh.ready) {
        refresh.freshUntil = now + FRESH_MS;
        refresh.staleUntil = now + STALE_MS;
        remember(key, refresh);
      }
    });
    if (typeof schedule === "function") schedule(work);
    else await work;
    return { pumped: true };
  }
  if (!entry.ready) {
    if (!entry.lock) entry.lock = pump(entry, readPage, now, pageSize, maxReads).finally(() => { entry.lock = null; });
    try { await entry.lock; }
    catch (error) { if (cache.get(key) === entry) cache.delete(key); throw error; }
  }
  return { pumped: true };
}

export function storeReadyReport(key, rows, now = Date.now()) {
  const report = buildTaskReport(rows, now);
  const entry = { report, rows: report.indexed, ready: true, freshUntil: now + FRESH_MS, staleUntil: now + STALE_MS };
  remember(key, entry);
  return entry;
}

export function readyWindow(key, windowId, now = Date.now(), source = "synthetic-fixture") {
  const cached = readCachedTaskReport(key, now);
  if (!cached?.entry?.ready) return { state: "building", source, timeZone: TASK_TIME_ZONE, readRows: cache.get(key)?.rows?.length ?? 0 };
  return { ...publish(cached.entry, cached.cache, windowId), source };
}

export function readyPage(key, query, now = Date.now(), source = "synthetic-fixture") {
  const cached = readCachedTaskReport(key, now);
  if (!cached?.entry?.ready) {
    const rows = cache.get(key)?.rows ?? [];
    // A provisional page is explicitly incomplete. It never supplies totals
    // to the report, enables export, or claims account-wide coverage.
    const sorted = [...rows].sort((a, b) => b.at - a.at || b.id.localeCompare(a.id));
    return { state: "building", source, ...pageTaskIndex(sorted, { ...query, now }), readRows: rows.length };
  }
  return { state: "ready", source, ...pageTaskIndex(cached.entry.rows, { ...query, now: Date.parse(cached.entry.report.builtAt) }) };
}

export function parseTaskWindow(value) {
  return TASK_WINDOWS.includes(value) ? value : null;
}

export function parseTaskListQuery(params, now = Date.now()) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(params ?? "");
  const allowed = new Set(["window", "page", "task", "status", "q", "export"]);
  for (const key of search.keys()) {
    if (!allowed.has(key) || search.getAll(key).length !== 1) fail("READ_QUERY_NOT_ALLOWED", 400);
  }
  const windowId = parseTaskWindow(search.get("window") ?? "all");
  if (!windowId) fail("TASK_REPORT_WINDOW_INVALID", 400);
  const rawPage = search.get("page") ?? "1";
  if (!/^[1-9]\d{0,4}$/.test(rawPage)) fail("READ_PAGE_INVALID", 400);
  const status = search.get("status") ?? "all";
  if (!["all", "completed", "pending"].includes(status)) fail("TASK_REPORT_STATUS_INVALID", 400);
  const task = search.get("task") ?? "all";
  if (task !== "all" && !/^[A-Za-z0-9_.:-]{1,80}$/.test(task)) fail("TASK_REPORT_TASK_INVALID", 400);
  const query = search.get("q") ?? "";
  if (query.length > 120 || /[\u0000-\u001F\u007F]/.test(query)) fail("TASK_REPORT_QUERY_INVALID", 400);
  return { window: windowId, page: Number(rawPage), task, status, query, exportAll: search.get("export") === "1", now };
}

export function parseTaskReportQuery(params) {
  const search = params instanceof URLSearchParams ? params : new URLSearchParams(params ?? "");
  for (const key of search.keys()) {
    if (key !== "window" || search.getAll(key).length !== 1) fail("READ_QUERY_NOT_ALLOWED", 400);
  }
  const windowId = parseTaskWindow(search.get("window") ?? "all");
  if (!windowId) fail("TASK_REPORT_WINDOW_INVALID", 400);
  return windowId;
}
