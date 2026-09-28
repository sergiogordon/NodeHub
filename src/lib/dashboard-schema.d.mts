export type WidgetSize = "compact" | "standard" | "wide" | "full";
export type WidgetScope = { kind: "account" | "group" | "license" | "node"; id?: string };
export type DashboardWidget = {
  id: string; type: string; title: string; scope: WidgetScope; size: WidgetSize;
  display: string; range?: string; status?: string; rankMetric?: string; direction?: "asc" | "desc"; limit?: number;
};
export type DashboardLayout = { id: string; name: string; template: "main" | "rewards" | "fleet" | "empty"; widgets: DashboardWidget[] };
export type DashboardLayouts = { version: 1; defaultDashboardId: string; dashboards: DashboardLayout[] };
export type WidgetDefinition = {
  id: string; label: string; description: string; category: string; scopes: WidgetScope["kind"][];
  displays: string[]; sizes: WidgetSize[]; ranges: string[]; dependencies: string[]; destination: string; filters?: boolean; defaultRange?: string;
};
export const MAX_DASHBOARDS: number;
export const MAX_WIDGETS: number;
export const MAX_LAYOUT_BYTES: number;
export const SIZE_COLUMNS: Record<WidgetSize, number>;
export const STATUS_FILTERS: string[];
export const SIZE_LABELS: Record<WidgetSize, string>;
export const STATUS_LABELS: Record<string, string>;
export const RANK_METRICS: string[];
export const WIDGET_REGISTRY: readonly WidgetDefinition[];
export function widgetDefinition(id: string): WidgetDefinition | undefined;
export function newWidget(type: string, id: string): DashboardWidget;
export function templateWidgets(template?: string, prefix?: string): DashboardWidget[];
export function defaultLayouts(): DashboardLayouts;
export function validateLayouts(value: unknown, options?: { allowUnknown?: boolean }): DashboardLayouts;
