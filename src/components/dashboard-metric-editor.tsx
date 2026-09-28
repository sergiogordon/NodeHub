import { useMemo, useState } from "react";
import { WIDGET_REGISTRY, newWidget, widgetDefinition, STATUS_FILTERS, STATUS_LABELS, SIZE_LABELS, RANK_METRICS, type DashboardWidget, type WidgetScope, type WidgetSize } from "../lib/dashboard-schema.mjs";
import { inventoryComplete } from "../lib/dashboard-metrics";
import { useDashboardHistory, historyKey } from "../lib/dashboard-history";
import { DashboardDialog } from "./dashboard-dialog";
import { DashboardWidgetView, type DashboardData } from "./dashboard-widgets";
import { Button } from "./ui/button";

const categories = ["Rewards", "Fleet", "Nodes & devices", "Charts"];
export default function DashboardMetricEditor({ original, context, scopeKey, revision, onUnauthorized, onCommit, onClose }: {
  original?: DashboardWidget; context: DashboardData; scopeKey: string; revision: number;
  onUnauthorized?: () => void; onCommit: (widget: DashboardWidget) => void; onClose: () => void;
}) {
  const [widget, setWidget] = useState(() => original ? structuredClone(original) : newWidget("available", crypto.randomUUID()));
  const [query, setQuery] = useState(""), [entityQuery, setEntityQuery] = useState("");
  const [category, setCategory] = useState(widgetDefinition(widget.type)?.category ?? "Rewards");
  const def = widgetDefinition(widget.type);
  const inventory = context.inventory?.data;
  const complete = inventoryComplete(inventory);
  const history = useDashboardHistory(widget.scope.id ? [widget] : [], scopeKey, revision, onUnauthorized);
  const options = useMemo(() => {
    if (!complete || !inventory) return [];
    if (widget.scope.kind === "group") return inventory.groups.flatMap(group => group.id ? [{ id: group.id, label: group.name || group.id }] : []);
    if (widget.scope.kind === "node") {
      const nodes = new Map<string, string>();
      for (const license of inventory.licenses) if (license.nodeId) nodes.set(license.nodeId, (license.deviceName || "Node") + " · " + license.nodeId);
      return [...nodes].map(([id, label]) => ({ id, label }));
    }
    return inventory.licenses.map(license => ({ id: license.id, label: (license.alias || license.deviceName || "License") + " · " + license.id }));
  }, [inventory, complete, widget.scope.kind]);
  const matches = options.filter(option => (option.label + " " + option.id).toLocaleLowerCase().includes(entityQuery.toLocaleLowerCase())).slice(0, 100);
  const valid = Boolean(def && widget.title.trim() && widget.title.length <= 80 && (widget.scope.kind === "account" || widget.scope.id));
  const patch = (value: Partial<DashboardWidget>) => setWidget(current => ({ ...current, ...value }));
  return <DashboardDialog title={original ? "Configure metric" : "Add Metrics"} onClose={onClose} wide>
    <p className="dashboard-dialog-intro">Choose a metric, set its scope, and preview your card.</p>
    <div className="dashboard-editor-columns">
      <section className="dashboard-library" aria-label="Metric library">
        <h3>1. Choose a metric</h3>
        <label className="dashboard-field"><span className="sr-only">Search metrics</span><input type="search" placeholder="Search metrics" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <div className="dashboard-categories" role="group" aria-label="Metric categories">{categories.map(value => <button key={value} type="button" aria-pressed={category === value && !query} onClick={() => { setCategory(value); setQuery(""); }}>{value}</button>)}</div>
        <div className="dashboard-library-list">{WIDGET_REGISTRY.filter(item => query ? (item.label + " " + item.description).toLocaleLowerCase().includes(query.toLocaleLowerCase()) : item.category === category).map(item => <button type="button" className="dashboard-library-option" key={item.id} aria-pressed={widget.type === item.id} onClick={() => { setWidget(newWidget(item.id, widget.id)); setEntityQuery(""); }}>
          <span className="dashboard-selection-dot" aria-hidden="true" /><span><strong>{item.label}</strong><span>{item.description}</span></span>
        </button>)}
        {!WIDGET_REGISTRY.some(item => query ? (item.label + " " + item.description).toLocaleLowerCase().includes(query.toLocaleLowerCase()) : item.category === category) && <p className="panel-note">No matching metrics. Try rewards, uptime, or licenses.</p>}</div>
      </section>
      <section className="dashboard-configure" aria-label="Configure metric"><h3>2. Configure metric</h3>
        <label className="dashboard-field"><span>Title</span><input value={widget.title} maxLength={80} onChange={event => patch({ title: event.target.value })} /></label>
        <label className="dashboard-field"><span>Scope</span><select value={widget.scope.kind} onChange={event => { patch({ scope: { kind: event.target.value as WidgetScope["kind"], ...(event.target.value === "account" ? {} : { id: "" }) } }); setEntityQuery(""); }}>
          {def?.scopes.map(kind => <option key={kind} value={kind}>{kind === "account" ? "Entire account" : kind === "group" ? "License group" : kind === "node" ? "Node / device" : "Individual license"}</option>)}
        </select></label>
        {widget.scope.kind !== "account" && <div>
          <label className="dashboard-field"><span>Find {widget.scope.kind === "node" ? "node / device" : widget.scope.kind}</span><input type="search" value={entityQuery} onChange={event => setEntityQuery(event.target.value)} placeholder="Search name or ID" /></label>
          <label className="dashboard-field"><span>Selection</span><select value={widget.scope.id ?? ""} onChange={event => patch({ scope: { ...widget.scope, id: event.target.value } })}>
            <option value="">Choose a verified selection</option>
            {widget.scope.id && !matches.some(item => item.id === widget.scope.id) && <option value={widget.scope.id}>{options.find(item => item.id === widget.scope.id)?.label ?? widget.scope.id + " · unavailable"}</option>}
            {matches.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
          </select></label>
          {!complete && <p role="status" className="panel-note">{context.inventory?.loading ? "Loading verified account inventory…" : "Verified inventory is unavailable. Close this dialog and refresh inventory to retry."}</p>}
          {options.length > 100 && <p className="panel-note">Showing up to 100 matches. Search to find a specific selection.</p>}
          {widget.scope.kind === "group" && inventory?.groupsError && <p className="panel-note">Group metadata could not be refreshed.</p>}
        </div>}
        <div className="dashboard-field-pair"><label className="dashboard-field"><span>Display</span><select value={widget.display} onChange={event => patch({ display: event.target.value })}>{def?.displays.map(display => <option key={display} value={display}>{display === "metric" ? "Metric card" : display.charAt(0).toUpperCase() + display.slice(1)}</option>)}</select></label>
          <label className="dashboard-field"><span>Size</span><select value={widget.size} onChange={event => patch({ size: event.target.value as WidgetSize })}>{def?.sizes.map(size => <option key={size} value={size}>{SIZE_LABELS[size] ?? size}</option>)}</select></label></div>
        {Boolean(def?.ranges.length) && widget.type !== "average-per-license" && <label className="dashboard-field"><span>Period</span><select value={widget.range} onChange={event => patch({ range: event.target.value })}>{def?.ranges.map(range => <option value={range} key={range}>{range === "All" ? "All returned history" : range}</option>)}</select></label>}
        {def?.filters && <label className="dashboard-field"><span>License status</span><select value={widget.status} onChange={event => patch({ status: event.target.value })}>{STATUS_FILTERS.map(status => <option key={status} value={status}>{STATUS_LABELS[status] ?? status}</option>)}</select></label>}
        {widget.type === "ranking" && <div className="dashboard-field-pair">
          <label className="dashboard-field"><span>Rank by</span><select value={widget.rankMetric} onChange={event => patch({ rankMetric: event.target.value })}>{RANK_METRICS.map(metric => <option key={metric} value={metric}>{metric}</option>)}</select></label>
          <label className="dashboard-field"><span>Order</span><select value={widget.direction} onChange={event => patch({ direction: event.target.value as "asc" | "desc" })}><option value="desc">Highest first</option><option value="asc">Lowest first</option></select></label>
          <label className="dashboard-field"><span>Rows</span><select value={widget.limit} onChange={event => patch({ limit: Number(event.target.value) })}>{[5, 10, 20].map(n => <option key={n}>{n}</option>)}</select></label>
        </div>}
        <div className="dashboard-preview"><h3>3. Preview</h3>{valid ? <DashboardWidgetView widget={widget} context={context} history={history[historyKey(widget)]} onRangeChange={range => patch({ range })} /> : <p className="panel-note">Choose a title and verified selection to preview this widget.</p>}</div>
      </section>
    </div>
    <footer className="dashboard-dialog-footer"><span className="panel-note">Layout changes save automatically.</span><div><Button variant="ghost" onClick={onClose}>Cancel</Button><Button disabled={!valid} onClick={() => onCommit(widget)}>{original ? "Apply changes" : "Add metric"}</Button></div></footer>
  </DashboardDialog>;
}
