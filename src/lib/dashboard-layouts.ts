import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { newWidget, validateLayouts, MAX_LAYOUT_BYTES, widgetDefinition } from "./dashboard-schema.mjs";
import { defaultLayouts, isSchemaMainTemplate, templateWidgets } from "./dashboard-templates";
import { createLayoutController, LayoutError, type LayoutRecord, type LayoutTransport } from "./dashboard-layout-state";

const LEGACY_MAIN_TYPES = ["available", "pending", "recorded", "fleet-summary", "attention", "reward-history", "network-health"];
const PREVIOUS_MAIN_TYPES = ["available", "pending", "recorded", "total-rewards", "fleet-summary", "reward-history", "earning", "attention"];
function isUntouchedLegacyMain(dashboard: LayoutRecord["config"]["dashboards"][number]) {
  if (dashboard.template !== "main") return false;
  // An unmodified starter layout follows the current presentation default.
  if (isSchemaMainTemplate(dashboard)) return true;
  if (dashboard.widgets.length === LEGACY_MAIN_TYPES.length) {
    const widgets = LEGACY_MAIN_TYPES.map((type, index) => newWidget(type, dashboard.id + "-" + index));
    widgets[4].size = "full";
    if (JSON.stringify(dashboard.widgets) === JSON.stringify(widgets)) return true;
  }
  if (dashboard.widgets.length !== PREVIOUS_MAIN_TYPES.length) return false;
  const widgets = PREVIOUS_MAIN_TYPES.map((type, index) => newWidget(type, dashboard.id + "-" + index));
  for (const widget of widgets.slice(0, 4)) widget.size = "compact";
  widgets[widgets.findIndex(widget => widget.type === "attention")].size = "full";
  return JSON.stringify(dashboard.widgets) === JSON.stringify(widgets);
}

function moveMainAttentionBelowTrend(dashboard: LayoutRecord["config"]["dashboards"][number]) {
  if (dashboard.template !== "main") return dashboard;
  const attentionIndex = dashboard.widgets.findIndex(widget => widget.type === "attention");
  const trendIndex = dashboard.widgets.findIndex(widget => widget.type === "reward-history");
  if (attentionIndex < 0 || trendIndex < 0 || attentionIndex > trendIndex) return dashboard;

  const widgets = [...dashboard.widgets];
  const [attention] = widgets.splice(attentionIndex, 1);
  const movedTrendIndex = widgets.findIndex(widget => widget.type === "reward-history");
  const earningSharesTrendRow = widgets[movedTrendIndex + 1]?.type === "earning";
  widgets.splice(movedTrendIndex + 1 + Number(earningSharesTrendRow), 0, attention);
  return { ...dashboard, widgets };
}

function alignMainOverview(dashboard: LayoutRecord["config"]["dashboards"][number]) {
  if (dashboard.template !== "main") return dashboard;
  const legacyMetricTypes = ["total-rewards", "earning", "recorded"];
  const legacyMetricSizes = ["compact", "standard", "compact"];
  const widgets = [...dashboard.widgets];
  const fleetSummaryIndex = widgets.findIndex(widget => widget.type === "fleet-summary");
  const summaryMetrics = widgets.slice(0, fleetSummaryIndex);
  const isLegacyMetricRow = fleetSummaryIndex === 3
    && summaryMetrics.every(widget => widgetDefinition(widget.type)?.displays.includes("metric"))
    && summaryMetrics.map(widget => widget.type).join(",") === legacyMetricTypes.join(",")
    && summaryMetrics.map(widget => widget.size).join(",") === legacyMetricSizes.join(",");
  if (!isLegacyMetricRow) return dashboard;

  summaryMetrics.forEach(widget => { widget.size = "standard"; });

  const trendIndex = widgets.findIndex(widget => widget.type === "reward-history");
  const trend = widgets[trendIndex];
  const trendHasEarningCompanion = widgets[trendIndex + 1]?.type === "earning";
  if (trend?.size === "wide" && !trendHasEarningCompanion) trend.size = "full";
  return { ...dashboard, widgets };
}

function record(value: unknown): LayoutRecord {
  if (!value || typeof value !== "object") throw new LayoutError("DASHBOARD_RESPONSE_INVALID");
  const row = value as LayoutRecord;
  if (!Number.isSafeInteger(row.revision) || row.revision < 0 || !(row.mutationId === null || typeof row.mutationId === "string") || !(row.updatedAt === null || typeof row.updatedAt === "string")) throw new LayoutError("DASHBOARD_RESPONSE_INVALID");
  const config = validateLayouts(row.config, { allowUnknown: true });
  const dashboards = config.dashboards.map(dashboard => {
    const current = isUntouchedLegacyMain(dashboard)
      ? { ...dashboard, widgets: templateWidgets("main", dashboard.id) }
      : dashboard;
    return current.id === config.defaultDashboardId
      ? alignMainOverview(moveMainAttentionBelowTrend(current))
      : current;
  });
  return { ...row, config: { ...config, dashboards } };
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
