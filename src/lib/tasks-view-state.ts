import { parseOperatorContext, type OperatorContext } from "./operator-context.ts";

export const TASKS_ROUTE = "#/tasks";
export const TASKS_VIEW_STATE_KEYS = ["q", "page", "range"] as const;
export const TASK_RANGES = ["1d", "7d", "30d", "all"] as const;
export type TaskRange = (typeof TASK_RANGES)[number];
export const MAX_TASKS_QUERY_LENGTH = 120;
const CONTROL_CHARACTERS = /[\u0000-\u001F\u007F]/g;
const HAS_CONTROL_CHARACTER = /[\u0000-\u001F\u007F]/;
const MAX_TASKS_PAGE = 5001;

export type TasksViewState = { query: string; page: number; range: TaskRange };
export type TasksViewStatePatch = Partial<TasksViewState>;

export const DEFAULT_TASKS_VIEW_STATE: TasksViewState = Object.freeze({ query: "", page: 1, range: "all" });

function hashValue(hash?: string) {
  if (typeof hash === "string") return hash;
  return typeof window === "undefined" ? "" : window.location.hash;
}

function splitHash(hash: string) {
  const question = hash.indexOf("?");
  return question < 0 ? { route: hash, query: "" } : { route: hash.slice(0, question), query: hash.slice(question + 1) };
}

function singleValue(params: URLSearchParams, key: string) {
  return params.getAll(key).length === 1 ? params.get(key) : null;
}

export function normalizeTasksQuery(value: string | null): string {
  if (value === null) return DEFAULT_TASKS_VIEW_STATE.query;
  const cleaned = value.replace(CONTROL_CHARACTERS, "").trim();
  return cleaned.length > MAX_TASKS_QUERY_LENGTH ? DEFAULT_TASKS_VIEW_STATE.query : cleaned;
}

function validPage(value: string | null): value is string {
  if (value === null || !/^[1-9]\d{0,3}$/.test(value)) return false;
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 && page <= MAX_TASKS_PAGE;
}

export function parseTasksViewState(hash?: string): TasksViewState {
  const { route, query } = splitHash(hashValue(hash));
  if (route !== TASKS_ROUTE || !query) return { ...DEFAULT_TASKS_VIEW_STATE };
  const params = new URLSearchParams(query);
  const rawQuery = singleValue(params, "q");
  const rawPage = singleValue(params, "page");
  const rawRange = singleValue(params, "range");
  const queryValue = rawQuery !== null && !HAS_CONTROL_CHARACTER.test(rawQuery) ? normalizeTasksQuery(rawQuery) : DEFAULT_TASKS_VIEW_STATE.query;
  const range = rawRange !== null && (TASK_RANGES as readonly string[]).includes(rawRange) ? rawRange as TaskRange : DEFAULT_TASKS_VIEW_STATE.range;
  return { query: queryValue, page: validPage(rawPage) ? Number(rawPage) : DEFAULT_TASKS_VIEW_STATE.page, range };
}

function writeOrDrop(params: URLSearchParams, key: string, value: string, fallback: string) {
  if (value === fallback) params.delete(key);
  else params.set(key, value);
}

export function buildTasksHash(state: TasksViewStatePatch, _context?: OperatorContext): string {
  // The timeframe is this page's own range. It is not the operator license
  // window, so returning from another workspace restores the local filter
  // without leaking that context.
  const params = new URLSearchParams();
  const query = normalizeTasksQuery(state.query ?? DEFAULT_TASKS_VIEW_STATE.query);
  const page = Number.isSafeInteger(state.page) && (state.page as number) >= 1 && (state.page as number) <= MAX_TASKS_PAGE ? String(state.page) : String(DEFAULT_TASKS_VIEW_STATE.page);
  const range = state.range && (TASK_RANGES as readonly string[]).includes(state.range) ? state.range : DEFAULT_TASKS_VIEW_STATE.range;
  writeOrDrop(params, "q", query, DEFAULT_TASKS_VIEW_STATE.query);
  writeOrDrop(params, "page", page, String(DEFAULT_TASKS_VIEW_STATE.page));
  writeOrDrop(params, "range", range, DEFAULT_TASKS_VIEW_STATE.range);
  const next = params.toString();
  return TASKS_ROUTE + (next ? `?${next}` : "");
}

export function isValidTasksViewStateQuery(hash: string): boolean {
  const { route, query } = splitHash(hash);
  if (route !== TASKS_ROUTE || !query) return true;
  const params = new URLSearchParams(query);
  for (const key of params.keys()) if (!(TASKS_VIEW_STATE_KEYS as readonly string[]).includes(key)) return false;
  for (const key of TASKS_VIEW_STATE_KEYS) if (params.getAll(key).length > 1) return false;
  const rawQuery = params.get("q");
  if (rawQuery !== null && (HAS_CONTROL_CHARACTER.test(rawQuery) || rawQuery.trim().length > MAX_TASKS_QUERY_LENGTH)) return false;
  const rawPage = params.get("page");
  if (rawPage !== null && !validPage(rawPage)) return false;
  const rawRange = params.get("range");
  return rawRange === null || (TASK_RANGES as readonly string[]).includes(rawRange);
}

export function replaceTasksViewState(state: TasksViewStatePatch) {
  if (typeof window === "undefined") return;
  const next = buildTasksHash({ ...parseTasksViewState(), ...state }, parseOperatorContext());
  const url = `${window.location.pathname}${window.location.search}${next}`;
  window.history.replaceState(window.history.state, "", url);
}
