// Shared browser/server capability registry. No provider data or credentials.
export const MAX_DASHBOARDS = 10;
export const MAX_WIDGETS = 24;
export const MAX_LAYOUT_BYTES = 128 * 1024;
export const SIZE_COLUMNS = Object.freeze({ compact: 3, standard: 4, wide: 8, full: 12 });
export const STATUS_FILTERS = ["all", "flagged", "bound", "leased", "unassigned", "earning", "zero-uptime"];
export const SIZE_LABELS = Object.freeze({ compact: "Compact", standard: "Standard", wide: "Wide", full: "Full width" });
export const STATUS_LABELS = Object.freeze({
  all: "All statuses", flagged: "Flagged", bound: "Bound", leased: "Leased",
  unassigned: "Unassigned", earning: "Earning in 7D", "zero-uptime": "0% 7D uptime",
});
const metricSizes = ["compact", "standard", "wide", "full"];
const chartSizes = ["wide", "full"];
const account = ["account"];
const fleet = ["account", "group", "license", "node"];
const definition = (id, label, description, category = "Rewards", options = {}) => Object.freeze({
  id, label, description, category, scopes: account, displays: ["metric"],
  sizes: metricSizes, ranges: [], dependencies: ["summary"], destination: "#/rewards", ...options,
});
const fleetMetric = (id, label, description, options = {}) => definition(id, label, description, "Fleet", {
  scopes: fleet, dependencies: ["scan"], destination: "#/nodes", filters: true, ...options,
});
export const WIDGET_REGISTRY = Object.freeze([
  definition("available", "Available rewards", "Redeemable account balance"),
  definition("pending", "Pending rewards", "Allocations that have not completed"),
  definition("total-rewards", "Total Rewards", "Available rewards plus pending allocations"),
  definition("earning-per-license", "Average per earning license", "Average USD per earning license on complete UTC days", "Rewards", { ranges: ["1D", "3D", "7D"], defaultRange: "1D" }),
  definition("recorded", "Lifetime recorded rewards", "Recorded, not necessarily paid"),
  definition("today", "24H rewards", "Current UTC day"),
  definition("week", "This week rewards", "Current UTC week"),
  definition("seven-days", "7D rewards", "Last 7 UTC days"),
  definition("licenses", "Fleet licenses", "Licenses on this account", "Fleet", { destination: "#/licenses" }),
  definition("active", "Active licenses", "Active licenses on this account", "Fleet", { destination: "#/licenses" }),
  definition("bound", "Bound licenses", "Bound licenses on this account", "Fleet", { destination: "#/licenses?status=bound" }),
  definition("leased", "Leased licenses", "Leased licenses on this account", "Fleet", { destination: "#/licenses?status=leased" }),
  fleetMetric("fleet-count", "Scoped licenses", "License count in a complete fleet analysis"),
  fleetMetric("flagged", "Flagged licenses", "Flagged licenses in a complete fleet analysis"),
  fleetMetric("earning", "Earning licenses", "Licenses with positive rewards in the selected window", { ranges: ["24H", "7D", "30D", "All"] }),
  fleetMetric("average-per-license", "Average earnings per license", "Rewards divided by licenses with positive rewards in the selected period", { ranges: ["1D", "7D", "30D"], defaultRange: "1D", filters: false }),
  fleetMetric("uptime-average", "Average 7D uptime", "Mean uptime across licenses with returned observations"),
  fleetMetric("uptime-lowest", "Lowest 7D uptime", "Lowest returned license uptime"),
  fleetMetric("uptime-best", "Best 7D uptime", "Highest returned license uptime"),
  fleetMetric("fleet-rewards", "Fleet rewards", "Total rewards from a complete fleet analysis", { ranges: ["24H", "7D", "30D", "All"] }),
  definition("entity", "Node / device status", "Verified associations and returned license status", "Nodes & devices", { scopes: ["license", "node"], displays: ["status"], dependencies: ["inventory"], destination: "#/licenses" }),
  definition("license-history", "License rewards & uptime", "Daily rewards and uptime for an owned license", "Charts", { scopes: ["license"], displays: ["bar", "line", "area"], ranges: ["1D", "7D", "30D", "90D", "365D"], sizes: chartSizes, dependencies: ["history"], destination: "#/nodes" }),
  definition("reward-history", "Earnings trend", "Account reward history in UTC", "Charts", { displays: ["bar", "line", "area"], ranges: ["1D", "7D", "30D", "90D", "All"], sizes: chartSizes, destination: "#/trends" }),
  definition("ranking", "Fleet rankings", "Compare licenses using a complete fleet analysis", "Charts", { scopes: ["account", "group", "node"], displays: ["table"], sizes: chartSizes, dependencies: ["scan"], filters: true, destination: "#/nodes" }),
  definition("fleet-summary", "Fleet summary", "License counts and recent account rewards", "Fleet", { displays: ["panel"], sizes: ["full", "wide"], destination: "#/licenses" }),
  definition("attention", "Needs attention", "Exceptions in the account reads NodeHub has returned", "Fleet", { displays: ["panel"], sizes: ["wide", "full"], dependencies: ["summary", "statistics"], destination: "#/nodes" }),
  definition("network-health", "Network health", "Signals from returned account and performance reads", "Fleet", { displays: ["panel"], sizes: ["standard", "wide", "full"], dependencies: ["summary", "statistics"], destination: "#/nodes" }),
]);
export const RANK_METRICS = ["rewards24h", "rewards7d", "rewards30d", "uptime7d"];
export function widgetDefinition(id) { return WIDGET_REGISTRY.find(item => item.id === id); }
export function newWidget(type, id) {
  const def = widgetDefinition(type);
  if (!def) throw new Error("DASHBOARD_WIDGET_INVALID");
  const scopeKind = def.scopes[0];
  return {
    id, type, title: def.label, scope: { kind: scopeKind, ...(scopeKind !== "account" ? { id: "" } : {}) },
    display: def.displays[0], size: def.sizes.includes("standard") ? "standard" : def.sizes[0],
    ...(def.ranges.length ? { range: def.defaultRange ?? (def.ranges.includes("7D") ? "7D" : def.ranges[0]) } : {}),
    ...(def.filters ? { status: "all" } : {}),
    ...(type === "ranking" ? { rankMetric: "rewards7d", direction: "desc", limit: 5 } : {}),
  };
}
export function templateWidgets(template = "main", prefix = "main") {
  const types = template === "rewards" ? ["available", "pending", "recorded", "today", "week", "seven-days", "reward-history"]
    : template === "fleet" ? ["licenses", "active", "bound", "leased", "attention", "ranking", "network-health"]
    : ["available", "pending", "recorded", "total-rewards", "earning-per-license", "fleet-summary", "reward-history", "earning", "attention"];
  return types.map((type, i) => {
    const widget = newWidget(type, prefix + "-" + i);
    if (type === "attention") widget.size = "full";
    if (template === "main" && type === "fleet-summary") widget.size = "wide";
    if (template === "main" && ["available", "pending", "recorded", "total-rewards"].includes(type)) widget.size = "compact";
    return widget;
  });
}
export function defaultLayouts() {
  return { version: 1, defaultDashboardId: "main", dashboards: [{ id: "main", name: "Main dashboard", template: "main", widgets: templateWidgets() }] };
}
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const SCOPE_ID = /^[^\u0000-\u001f\u007f]{1,180}$/;
const invalid = () => { throw new Error("DASHBOARD_CONFIG_INVALID"); };
function record(value, keys) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) invalid();
}
function label(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 80 || /[\u0000-\u001f\u007f]/.test(value)) invalid();
  return value;
}
export function validateLayouts(value, { allowUnknown = false } = {}) {
  record(value, ["version", "defaultDashboardId", "dashboards"]);
  if (value.version !== 1 || !Array.isArray(value.dashboards) || !value.dashboards.length || value.dashboards.length > MAX_DASHBOARDS) invalid();
  const ids = new Set();
  for (const dashboard of value.dashboards) {
    record(dashboard, ["id", "name", "template", "widgets"]);
    if (typeof dashboard.id !== "string" || !ID.test(dashboard.id) || ids.has(dashboard.id)) invalid();
    ids.add(dashboard.id); label(dashboard.name);
    if (!["main", "rewards", "fleet", "empty"].includes(dashboard.template) || !Array.isArray(dashboard.widgets) || dashboard.widgets.length > MAX_WIDGETS) invalid();
    const widgetIds = new Set();
    for (const widget of dashboard.widgets) {
      record(widget, ["id", "type", "title", "scope", "display", "size", "range", "status", "rankMetric", "direction", "limit"]);
      if (typeof widget.id !== "string" || !ID.test(widget.id) || widgetIds.has(widget.id)) invalid();
      widgetIds.add(widget.id); label(widget.title);
      record(widget.scope, ["kind", "id"]);
      if (!["account", "group", "license", "node"].includes(widget.scope.kind)) invalid();
      if (widget.scope.kind === "account" ? widget.scope.id !== undefined : typeof widget.scope.id !== "string" || !SCOPE_ID.test(widget.scope.id)) invalid();
      const def = widgetDefinition(widget.type);
      if (!def) {
        if (!allowUnknown || typeof widget.type !== "string" || !ID.test(widget.type) || !Object.hasOwn(SIZE_COLUMNS, widget.size)) invalid();
        continue;
      }
      if (!def.scopes.includes(widget.scope.kind) || !def.displays.includes(widget.display) || !def.sizes.includes(widget.size)) invalid();
      if (def.ranges.length ? !def.ranges.includes(widget.range) : widget.range !== undefined) invalid();
      if (def.filters ? !STATUS_FILTERS.includes(widget.status) : widget.status !== undefined) invalid();
      if (widget.type === "ranking") {
        if (!RANK_METRICS.includes(widget.rankMetric) || !["asc", "desc"].includes(widget.direction) || ![5, 10, 20].includes(widget.limit)) invalid();
      } else if (widget.rankMetric !== undefined || widget.direction !== undefined || widget.limit !== undefined) invalid();
    }
  }
  if (!ids.has(value.defaultDashboardId)) invalid();
  return structuredClone(value);
}
