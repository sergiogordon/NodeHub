import { defaultLayouts as schemaDefaultLayouts, templateWidgets as schemaTemplateWidgets, type DashboardLayout, type DashboardLayouts, type DashboardWidget } from "./dashboard-schema.mjs";

/**
 * The console's presentation of the starter templates. The shared schema still
 * defines and validates them (the server reads that file); this only decides
 * what a fresh Main dashboard shows: the earnings trend owns a full row, and
 * "Earning licenses" stays available in the metric library instead of sitting
 * beside the chart.
 */
export function templateWidgets(template: DashboardLayout["template"] = "main", prefix = "main"): DashboardWidget[] {
  const widgets: DashboardWidget[] = schemaTemplateWidgets(template, prefix);
  if (template !== "main") return widgets;
  return widgets
    .filter(widget => widget.type !== "earning")
    .map(widget => widget.type === "reward-history" ? { ...widget, size: "full" } : widget);
}

/** True when a Main dashboard is still exactly the schema's starter layout. */
export function isSchemaMainTemplate(dashboard: DashboardLayout) {
  return dashboard.template === "main" && JSON.stringify(dashboard.widgets) === JSON.stringify(schemaTemplateWidgets("main", dashboard.id));
}

export function defaultLayouts(): DashboardLayouts {
  const layouts: DashboardLayouts = schemaDefaultLayouts();
  return { ...layouts, dashboards: layouts.dashboards.map(dashboard => ({ ...dashboard, widgets: templateWidgets("main", dashboard.id) })) };
}
