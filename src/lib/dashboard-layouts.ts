import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { defaultLayouts, validateLayouts, MAX_LAYOUT_BYTES } from "./dashboard-schema.mjs";
import { createLayoutController, LayoutError, type LayoutRecord, type LayoutTransport } from "./dashboard-layout-state";

function record(value: unknown): LayoutRecord {
  if (!value || typeof value !== "object") throw new LayoutError("DASHBOARD_RESPONSE_INVALID");
  const row = value as LayoutRecord;
  if (!Number.isSafeInteger(row.revision) || row.revision < 0 || !(row.mutationId === null || typeof row.mutationId === "string") || !(row.updatedAt === null || typeof row.updatedAt === "string")) throw new LayoutError("DASHBOARD_RESPONSE_INVALID");
  return { ...row, config: validateLayouts(row.config, { allowUnknown: true }) };
}
export function dashboardTransport(demo: boolean): LayoutTransport {
  if (demo) {
    const key = "nodehub:demo-dashboards:v1";
    const read = async () => {
      const raw = window.localStorage.getItem(key);
      return raw ? record(JSON.parse(raw)) : { revision: 0, config: defaultLayouts(), updatedAt: null, mutationId: null };
    };
    return {
      read,
      async save(command) {
        const previous = await read();
        if (previous.mutationId === command.mutationId && JSON.stringify(previous.config) === JSON.stringify(command.config)) return previous;
        if (previous.revision !== command.expectedRevision) throw new LayoutError("DASHBOARD_LAYOUT_CONFLICT");
        const next = { revision: previous.revision + 1, config: command.config, updatedAt: new Date().toISOString(), mutationId: command.mutationId };
        window.localStorage.setItem(key, JSON.stringify(next)); return next;
      },
    };
  }
  async function request(signal: AbortSignal, command?: unknown) {
    const body = command ? JSON.stringify(command) : undefined;
    if (body && new TextEncoder().encode(body).length > MAX_LAYOUT_BYTES) throw new LayoutError("DASHBOARD_CONFIG_INVALID");
    const response = await fetch("/api/dashboard-layouts", {
      method: command ? "POST" : "GET", credentials: "same-origin", cache: "no-store", signal,
      ...(body ? { headers: { "content-type": "application/json" }, body } : {}),
    });
    const result = await response.json();
    if (!response.ok) throw new LayoutError(response.status === 401 ? "SIGN_IN_REQUIRED" : result.error?.code ?? result.code ?? "DASHBOARD_REQUEST_FAILED");
    return record(result.data);
  }
  return { read: signal => request(signal), save: (command, signal) => request(signal, command) };
}
export function useDashboardLayouts(scopeKey: string, demo: boolean, enabled: boolean, onUnauthorized: () => void) {
  const controller = useMemo(() => createLayoutController(dashboardTransport(demo), { onUnauthorized }), [scopeKey, demo, onUnauthorized]);
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const [selection, setSelection] = useState({ scopeKey, id: "" });
  const selectedId = selection.scopeKey === scopeKey && state.config.dashboards.some(d => d.id === selection.id) ? selection.id : state.config.defaultDashboardId;
  const dashboard = state.config.dashboards.find(d => d.id === selectedId) ?? state.config.dashboards[0];
  useEffect(() => {
    if (enabled) controller.start();
  }, [controller, enabled]);
  useEffect(() => {
    const focus = () => { if (enabled) void controller.refresh(); };
    const leaving = (event: BeforeUnloadEvent) => {
      if (controller.getSnapshot().dirty) { event.preventDefault(); event.returnValue = ""; }
    };
    window.addEventListener("focus", focus); window.addEventListener("beforeunload", leaving);
    return () => { window.removeEventListener("focus", focus); window.removeEventListener("beforeunload", leaving); };
  }, [controller, enabled]);
  useEffect(() => controller.retain(), [controller]);
  return { controller, state, dashboard, select: (id: string) => setSelection({ scopeKey, id }) };
}
export type DashboardLayoutHandle = ReturnType<typeof useDashboardLayouts>;
