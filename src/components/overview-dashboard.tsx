import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";
import { ArrowRight, Copy, GripVertical, MoveDown, MoveUp, Plus, Settings2, Trash2, Undo2 } from "lucide-react";
import { defaultLayouts, templateWidgets } from "../lib/dashboard-templates";
import { MAX_DASHBOARDS, MAX_WIDGETS, SIZE_COLUMNS, SIZE_LABELS, widgetDefinition, type DashboardWidget, type WidgetSize, type DashboardLayout } from "../lib/dashboard-schema.mjs";
import type { DashboardLayoutHandle } from "../lib/dashboard-layouts";
import { useLicenseInventorySnapshot } from "../lib/license-directory-search";
import { historyKey, useDashboardHistory } from "../lib/dashboard-history";
import { observationLabel } from "../lib/dashboard-metrics";
import { DashboardWidgetView, type DashboardData } from "./dashboard-widgets";
import { AttentionSummary, useAttentionState } from "./attention-center";
import { sourceLabel } from "../lib/source-labels";
import { DashboardDialog } from "./dashboard-dialog";
import { Button } from "./ui/button";
import { RewardValuationNote } from "./reward-valuation-note";
import { operatorContextHref } from "../lib/operator-context";

const MetricEditor = lazy(() => import("./dashboard-metric-editor"));
export function SectionLink({ href, children, className = "" }: { href: string; children: ReactNode; className?: string }) {
  return <a href={operatorContextHref(href)} className={"section-link " + className}>{children}<ArrowRight size={15} aria-hidden="true" /></a>;
}
type Manage = { action: "create" | "rename" | "delete" | "reset"; name: string; template: DashboardLayout["template"] };
type OverviewProps = DashboardData & { layouts?: DashboardLayoutHandle; identity?: string; scopeKey?: string; revision?: number; onUnauthorized?: () => void };
export function Overview(props: OverviewProps) {
  const { layouts, identity = "signed-out", scopeKey = identity, revision = 0, onUnauthorized } = props;
  const dashboard = layouts?.dashboard ?? defaultLayouts().dashboards[0];
  const [editing, setEditing] = useState(false), [editor, setEditor] = useState<DashboardWidget | "new" | null>(null);
  const [manage, setManage] = useState<Manage | null>(null), [announcement, setAnnouncement] = useState("");
  const [dragOver, setDragOver] = useState<string | null>(null);
  const manageMenu = useRef<HTMLDetailsElement>(null);
  const drag = useRef<{ id: string; target: string; kind: "move" | "resize"; startX: number; width: number; pointerId: number } | null>(null);
  const needsInventory = identity !== "signed-out" && (editor !== null || dashboard.widgets.some(widget => widgetDefinition(widget.type)?.dependencies.includes("inventory")));
  const inventory = useLicenseInventorySnapshot({ identity, enabled: needsInventory, onUnauthorized });
  const history = useDashboardHistory(dashboard.widgets, scopeKey, revision, onUnauthorized);
  const attention = useAttentionState({
    summary: props.data,
    summaryMissing: props.missing,
    summaryMissingLabels: props.missing.map(sourceLabel),
    statistics: props.statistics,
    statisticsMissing: props.statisticsMissing,
    statisticsMissingLabels: props.statisticsMissing?.map(sourceLabel),
    statisticsLoading: props.statisticsLoading,
    statisticsError: props.statisticsError,
    statisticsRefreshError: props.statisticsRefreshError,
    demo: props.demo,
  }, revision);
  const context: DashboardData = { ...props, inventory: inventory.resource, attention };
  const state = layouts?.state;
  const canEdit = Boolean(layouts && state?.loaded && state.status !== "conflict" && !(state.status === "error" && !state.dirty));
  const editConfig = (next: DashboardLayout) => {
    if (!layouts) return;
    layouts.controller.edit({ ...layouts.state.config, dashboards: layouts.state.config.dashboards.map(d => d.id === dashboard.id ? next : d) });
  };
  const changeWidgets = (widgets: DashboardWidget[]) => editConfig({ ...dashboard, widgets });
  const updateWidget = (id: string, patch: Partial<DashboardWidget>) => changeWidgets(dashboard.widgets.map(widget => widget.id === id ? { ...widget, ...patch } : widget));
  function move(id: string, targetId: string) {
    const from = dashboard.widgets.findIndex(widget => widget.id === id), to = dashboard.widgets.findIndex(widget => widget.id === targetId);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...dashboard.widgets], [widget] = next.splice(from, 1); next.splice(to, 0, widget); changeWidgets(next);
    setAnnouncement(widget.title + " moved to position " + (to + 1));
  }
  function widgetAt(x: number, y: number, handle: HTMLButtonElement, pointerId: number) {
    // Pointer capture makes elementFromPoint return the handle, so the drop
    // target never changes. Release it for the hit test, then take it back.
    const captured = handle.hasPointerCapture(pointerId);
    if (captured) handle.releasePointerCapture(pointerId);
    const previous = handle.style.pointerEvents;
    handle.style.pointerEvents = "none";
    const target = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-widget-id]")?.dataset.widgetId ?? null;
    handle.style.pointerEvents = previous;
    if (captured) handle.setPointerCapture(pointerId);
    return target;
  }
  function startDrag(event: PointerEvent<HTMLButtonElement>, widget: DashboardWidget, kind: "move" | "resize") {
    if (!canEdit || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const pointerId = event.pointerId;
    handle.setPointerCapture(pointerId);
    drag.current = { id: widget.id, target: widget.id, kind, startX: event.clientX, width: handle.closest(".dashboard-grid")?.getBoundingClientRect().width ?? 1, pointerId };
    const end = (native: globalThis.PointerEvent) => {
      if (native.pointerId !== pointerId) return;
      document.removeEventListener("pointermove", track);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", cancel);
      const current = drag.current; drag.current = null; setDragOver(null);
      if (!current || !canEdit || current.pointerId !== pointerId) return;
      if (current.kind === "move") move(current.id, current.target);
      else {
        const desired = SIZE_COLUMNS[widget.size] + (native.clientX - current.startX) / current.width * 12;
        const sizes = widgetDefinition(widget.type)?.sizes ?? ["standard"];
        const size = sizes.reduce((best, value) => Math.abs(SIZE_COLUMNS[value] - desired) < Math.abs(SIZE_COLUMNS[best] - desired) ? value : best);
        updateWidget(widget.id, { size }); setAnnouncement(widget.title + " resized to " + size);
      }
    };
    const cancel = (native: globalThis.PointerEvent) => {
      if (native.pointerId !== pointerId) return;
      document.removeEventListener("pointermove", track);
      document.removeEventListener("pointerup", end);
      document.removeEventListener("pointercancel", cancel);
      drag.current = null; setDragOver(null);
    };
    const track = (native: globalThis.PointerEvent) => {
      if (!drag.current || native.pointerId !== pointerId || drag.current.kind !== "move") return;
      const target = widgetAt(native.clientX, native.clientY, handle, pointerId);
      if (target) { drag.current.target = target; setDragOver(target); }
    };
    document.addEventListener("pointermove", track);
    document.addEventListener("pointerup", end);
    document.addEventListener("pointercancel", cancel);
  }
  function commitWidget(widget: DashboardWidget) {
    if (!canEdit) return;
    if (editor === "new") { if (dashboard.widgets.length >= MAX_WIDGETS) return; changeWidgets([...dashboard.widgets, widget]); }
    else updateWidget(widget.id, widget);
    setEditor(null); setAnnouncement(widget.title + " " + (editor === "new" ? "added" : "updated"));
  }
  function manageCommit() {
    if (!manage || !layouts || !canEdit) return;
    const config = layouts.state.config;
    if (manage.action === "create") {
      if (config.dashboards.length >= MAX_DASHBOARDS) return;
      const id = crypto.randomUUID();
      layouts.controller.edit({ ...config, dashboards: [...config.dashboards, { id, name: manage.name.trim(), template: manage.template, widgets: manage.template === "empty" ? [] : templateWidgets(manage.template, id) }] });
      layouts.select(id);
    } else if (manage.action === "rename") editConfig({ ...dashboard, name: manage.name.trim() });
    else if (manage.action === "reset") changeWidgets(dashboard.template === "empty" ? [] : templateWidgets(dashboard.template, crypto.randomUUID()));
    else {
      const remaining = config.dashboards.filter(d => d.id !== dashboard.id);
      if (!remaining.length) return;
      layouts.controller.edit({ ...config, dashboards: remaining, defaultDashboardId: config.defaultDashboardId === dashboard.id ? remaining[0].id : config.defaultDashboardId });
      layouts.select(remaining[0].id);
    }
    setManage(null);
  }
  function duplicateDashboard() {
    if (!layouts || layouts.state.config.dashboards.length >= MAX_DASHBOARDS) return;
    const id = crypto.randomUUID();
    layouts.controller.edit({ ...layouts.state.config, dashboards: [...layouts.state.config.dashboards, { ...structuredClone(dashboard), id, name: dashboard.name.slice(0, 70) + " (copy)" }] });
    layouts.select(id);
  }
  const needsScan = dashboard.widgets.some(widget => widgetDefinition(widget.type)?.dependencies.includes("scan"));
  // A details menu has no dismissal of its own; close it once the operator has
  // picked an action, clicked away, or pressed Escape.
  const closeManageMenu = () => { if (manageMenu.current) manageMenu.current.open = false; };
  useEffect(() => {
    const menu = manageMenu.current;
    if (!menu) return;
    const pointerDown = (event: globalThis.PointerEvent) => { if (menu.open && !menu.contains(event.target as Node)) menu.open = false; };
    document.addEventListener("pointerdown", pointerDown);
    return () => document.removeEventListener("pointerdown", pointerDown);
  }, []);
  return <div className="overview-stack dashboard-builder">
    <AttentionSummary items={attention.items} onRetry={props.onRetry} />
    {layouts && <div className="dashboard-toolbar">
      <div className="dashboard-toolbar-selection"><label><span className="sr-only">Dashboard</span><select className="ui-select" value={dashboard.id} onChange={event => { layouts.select(event.target.value); setEditing(false); }}>{layouts.state.config.dashboards.map(d => <option key={d.id} value={d.id}>{d.name}{d.id === layouts.state.config.defaultDashboardId ? " · Default" : ""}</option>)}</select></label>
      <details className="dashboard-manage" ref={manageMenu} onKeyDown={event => { if (event.key === "Escape" && manageMenu.current?.open) { event.preventDefault(); closeManageMenu(); } }}><summary aria-label="Manage dashboards">•••</summary><div>
        <Button variant="ghost" disabled={!canEdit || state!.config.dashboards.length >= MAX_DASHBOARDS} onClick={() => { closeManageMenu(); setManage({ action: "create", name: "New dashboard", template: "empty" }); }}>New dashboard</Button>
        <Button variant="ghost" disabled={!canEdit} onClick={() => { closeManageMenu(); setManage({ action: "rename", name: dashboard.name, template: dashboard.template }); }}>Rename dashboard</Button>
        <Button variant="ghost" disabled={!canEdit || state!.config.dashboards.length >= MAX_DASHBOARDS} onClick={() => { closeManageMenu(); duplicateDashboard(); }}>Duplicate dashboard</Button>
        <Button variant="ghost" disabled={!canEdit || dashboard.id === state!.config.defaultDashboardId} onClick={() => { closeManageMenu(); layouts.controller.edit({ ...state!.config, defaultDashboardId: dashboard.id }); setAnnouncement(dashboard.name + " is now the default dashboard"); }}>Set as default</Button>
        <Button variant="ghost" disabled={!canEdit} onClick={() => { closeManageMenu(); setManage({ action: "reset", name: dashboard.name, template: dashboard.template }); }}>Reset to template</Button>
        <Button variant="ghost" disabled={!canEdit || state!.config.dashboards.length <= 1} onClick={() => { closeManageMenu(); setManage({ action: "delete", name: dashboard.name, template: dashboard.template }); }}>Delete dashboard</Button>
      </div></details></div>
      <div className="dashboard-toolbar-actions"><span role="status" className="dashboard-save-status">{state?.status === "loading" ? "Loading layouts…" : state?.status === "saving" ? "Saving…" : state?.status === "saved" ? props.demo ? "Saved in this browser" : "Saved" : "Not saved"}</span>
        {state?.canUndo && <Button variant="ghost" disabled={!canEdit} onClick={() => layouts.controller.undo()}><Undo2 size={15} />Undo</Button>}
        <Button variant="outline" disabled={!canEdit} onClick={() => setEditing(value => !value)}>{editing ? "Done" : "Edit dashboard"}</Button>
        <Button disabled={!canEdit || dashboard.widgets.length >= MAX_WIDGETS} onClick={() => setEditor("new")}><Plus size={16} />Add Metrics</Button>
      </div>
    </div>}
    {state?.error && <div className="state-callout dashboard-save-error" role="alert"><p>{state.error}</p><div className="dashboard-toolbar-actions">{state.status === "conflict" ? <><Button variant="outline" onClick={() => void layouts?.controller.resolveConflict()}>Reload saved version</Button><Button onClick={() => void layouts?.controller.resolveConflict(dashboard.id)}>Save changes as a new dashboard</Button></> : <Button variant="outline" onClick={() => layouts?.controller.retry()}>Retry</Button>}</div></div>}
    {editing && <p className="panel-note">Drag a handle to move a widget. Use the arrows or size menu with a keyboard. Changes save automatically.</p>}
    {needsScan && <div className="dashboard-data-toolbar"><span className="panel-note">{props.fleet?.data ? "Complete fleet analysis · " + observationLabel(props.fleet.data.fetchedAt) : "Some widgets need a complete fleet analysis."}</span><Button variant="ghost" size="sm" disabled={props.fleet?.resource?.loading || !props.fleet} onClick={() => props.fleet?.refresh()}>{props.fleet?.resource?.loading ? "Refreshing fleet…" : "Refresh fleet"}</Button>{props.fleet?.resource?.loading && <Button variant="ghost" size="sm" onClick={() => props.fleet?.cancel()}>Cancel scan</Button>}{(props.fleet?.resource?.error || props.fleet?.resource?.refreshError) && <p role="status" className="panel-note">{props.fleet.resource.error ?? props.fleet.resource.refreshError}</p>}</div>}
    {needsInventory && !editor && <div className="dashboard-data-toolbar"><span className="panel-note">Node / device cards use the verified inventory snapshot.</span><Button variant="ghost" size="sm" onClick={() => inventory.refresh()}>Refresh inventory</Button></div>}
    {!dashboard.widgets.length && <div className="dashboard-empty"><h2>Make this dashboard yours</h2><p>Add a metric or start with a ready-made layout.</p><div><Button disabled={!canEdit} onClick={() => setEditor("new")}>Add Metrics</Button>{(["main", "rewards", "fleet"] as const).map(template => <Button variant="outline" key={template} disabled={!canEdit} onClick={() => editConfig({ ...dashboard, template, widgets: templateWidgets(template, crypto.randomUUID()) })}>{template === "main" ? "Main" : template === "rewards" ? "Rewards" : "Fleet health"}</Button>)}</div></div>}
    <div className={"dashboard-grid" + (editing ? " dashboard-grid-editing" : "")}>
      {dashboard.widgets.map((widget, index) => <section key={widget.id} data-widget-id={widget.id} data-size={widget.size} aria-label={widget.title + " widget"} className={"dashboard-widget" + (dragOver === widget.id ? " dashboard-widget-target" : "")} style={{ "--widget-columns": SIZE_COLUMNS[widget.size] ?? 4 } as CSSProperties}>
        {editing && <div className="dashboard-widget-tools"><button type="button" className="dashboard-drag-handle" aria-label={"Drag " + widget.title} onPointerDown={event => startDrag(event, widget, "move")}><GripVertical size={16} /></button>
          <Button variant="ghost" size="icon" aria-label={"Move " + widget.title + " earlier"} disabled={!canEdit || index === 0} onClick={() => move(widget.id, dashboard.widgets[index - 1].id)}><MoveUp size={15} /></Button>
          <Button variant="ghost" size="icon" aria-label={"Move " + widget.title + " later"} disabled={!canEdit || index === dashboard.widgets.length - 1} onClick={() => move(widget.id, dashboard.widgets[index + 1].id)}><MoveDown size={15} /></Button>
          <label><span className="sr-only">{widget.title} size</span><select disabled={!canEdit} aria-label={widget.title + " size"} value={widget.size} onChange={event => updateWidget(widget.id, { size: event.target.value as WidgetSize })}>{(widgetDefinition(widget.type)?.sizes ?? [widget.size]).map(size => <option key={size} value={size}>{SIZE_LABELS[size] ?? size}</option>)}</select></label>
          <Button variant="ghost" size="icon" aria-label={"Configure " + widget.title} disabled={!canEdit} onClick={() => setEditor(widget)}><Settings2 size={15} /></Button>
          <Button variant="ghost" size="icon" aria-label={"Duplicate " + widget.title} disabled={!canEdit || dashboard.widgets.length >= MAX_WIDGETS} onClick={() => changeWidgets([...dashboard.widgets.slice(0, index + 1), { ...structuredClone(widget), id: crypto.randomUUID() }, ...dashboard.widgets.slice(index + 1)])}><Copy size={15} /></Button>
          <Button variant="ghost" size="icon" aria-label={"Remove " + widget.title} disabled={!canEdit} onClick={() => { changeWidgets(dashboard.widgets.filter(w => w.id !== widget.id)); setAnnouncement(widget.title + " removed. Undo is available."); }}><Trash2 size={15} /></Button>
        </div>}
        <DashboardWidgetView widget={widget} context={context} history={history[historyKey(widget)]} onRangeChange={["average-per-license", "reward-history"].includes(widget.type) && canEdit ? range => updateWidget(widget.id, { range }) : undefined} />
        {editing && <button type="button" className="dashboard-resize-handle" aria-label={"Resize " + widget.title + "; use the size menu for keyboard resizing"} tabIndex={-1} onPointerDown={event => startDrag(event, widget, "resize")}>↔</button>}
      </section>)}
    </div>
    <div className="dashboard-overview-footer"><SectionLink href="#/rewards">Review rewards</SectionLink><SectionLink href="#/nodes">View fleet performance</SectionLink><span className="panel-note">Account summary · {observationLabel(props.dataUpdatedAt ?? props.data.fetchedAt)}</span></div>
    <RewardValuationNote />
    <p role="status" className="sr-only">{announcement}</p>
    {editor && <Suspense fallback={<p role="status">Opening metric library…</p>}><MetricEditor original={editor === "new" ? undefined : editor} context={context} scopeKey={scopeKey} revision={revision} onUnauthorized={onUnauthorized} onCommit={commitWidget} onClose={() => setEditor(null)} /></Suspense>}
    {manage && <DashboardDialog title={manage.action === "create" ? "New dashboard" : manage.action === "rename" ? "Rename dashboard" : manage.action === "reset" ? "Reset dashboard" : "Delete dashboard"} onClose={() => setManage(null)}><form onSubmit={event => { event.preventDefault(); manageCommit(); }} className="dashboard-manage-form">
      {["create", "rename"].includes(manage.action) ? <label className="dashboard-field"><span>Dashboard name</span><input required maxLength={80} value={manage.name} onChange={event => setManage({ ...manage, name: event.target.value })} /></label> : <p>{manage.action === "reset" ? "Replace this dashboard with its starter template?" : "Delete “" + dashboard.name + "”?"} You can undo this change.</p>}
      {manage.action === "create" && <label className="dashboard-field"><span>Start with</span><select value={manage.template} onChange={event => setManage({ ...manage, template: event.target.value as Manage["template"] })}><option value="empty">Empty dashboard</option><option value="main">Main</option><option value="rewards">Rewards</option><option value="fleet">Fleet health</option></select></label>}
      <footer className="dashboard-dialog-footer"><Button variant="ghost" type="button" onClick={() => setManage(null)}>Cancel</Button><Button type="submit" disabled={!canEdit || !manage.name.trim()}>{manage.action === "create" ? "Create dashboard" : manage.action === "rename" ? "Rename" : manage.action === "reset" ? "Reset dashboard" : "Delete dashboard"}</Button></footer>
    </form></DashboardDialog>}
  </div>;
}
