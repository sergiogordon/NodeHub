import { validateLayouts, MAX_DASHBOARDS, type DashboardLayouts } from "./dashboard-schema.mjs";
import { defaultLayouts } from "./dashboard-templates.ts";

export type LayoutRecord = { revision: number; config: DashboardLayouts; updatedAt: string | null; mutationId: string | null };
export type LayoutCommand = { expectedRevision: number; mutationId: string; config: DashboardLayouts };
export type LayoutTransport = { read: (signal: AbortSignal) => Promise<LayoutRecord>; save: (command: LayoutCommand, signal: AbortSignal) => Promise<LayoutRecord> };
export type LayoutState = {
  config: DashboardLayouts; status: "loading" | "saved" | "saving" | "error" | "conflict";
  loaded: boolean; dirty: boolean; error: string | null; canUndo: boolean; revision: number;
};
export class LayoutError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}
export function createLayoutController(transport: LayoutTransport, options: { delay?: number; id?: () => string; onUnauthorized?: () => void } = {}) {
  const id = options.id ?? (() => crypto.randomUUID());
  const listeners = new Set<() => void>();
  let remote: LayoutRecord | null = null;
  let state: LayoutState = { config: defaultLayouts(), status: "loading", loaded: false, dirty: false, error: null, canUndo: false, revision: 0 };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false, started = false, saving = false, reading = false, generation = 0;
  let pending: LayoutCommand | null = null;
  let conflictRemote: LayoutRecord | null = null;
  const undo: DashboardLayouts[] = [];
  const abort = new AbortController();
  let mounts = 0;
  const emit = (patch: Partial<LayoutState>) => {
    if (disposed) return;
    state = { ...state, ...patch, canUndo: undo.length > 0 };
    listeners.forEach(listener => listener());
  };
  function fail(error: unknown) {
    if (error instanceof LayoutError && error.code === "SIGN_IN_REQUIRED") options.onUnauthorized?.();
  }
  async function read() {
    if (disposed || reading || saving || state.dirty) return;
    started = true; reading = true;
    const before = generation;
    try {
      const result = await transport.read(abort.signal);
      if (disposed || generation !== before || state.dirty) return;
      remote = result; undo.length = 0;
      emit({ config: result.config, loaded: true, status: "saved", dirty: false, error: null, revision: result.revision });
    } catch (error) {
      fail(error);
      emit({ status: "error", error: state.loaded ? "Could not check for dashboard changes. Retry before editing." : "Your saved dashboards could not be loaded. Retry to protect your existing layout." });
    } finally { reading = false; }
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(() => void flush(), options.delay ?? 500);
  }
  async function flush() {
    if (disposed || saving || !remote || !state.dirty || state.status === "conflict") return;
    clearTimeout(timer); saving = true;
    const command = pending ?? { expectedRevision: remote.revision, mutationId: id(), config: structuredClone(state.config) };
    pending = command; emit({ status: "saving", error: null });
    try {
      const result = await transport.save(command, abort.signal);
      if (disposed) return;
      remote = result; pending = null;
      const dirty = JSON.stringify(state.config) !== JSON.stringify(command.config);
      emit({ status: dirty ? "saving" : "saved", dirty, revision: result.revision });
      if (dirty) schedule();
    } catch (error) {
      if (disposed) return;
      fail(error);
      if (error instanceof LayoutError && ["DASHBOARD_LAYOUT_CONFLICT", "DASHBOARD_MUTATION_REUSED"].includes(error.code)) {
        conflictRemote = null;
        emit({ status: "conflict", error: "This dashboard changed in another browser. Your edits are still here." });
        try { conflictRemote = await transport.read(abort.signal); } catch { /* fetch again when resolving */ }
      } else emit({ status: "error", error: "Your changes have not been saved. Retry to keep this layout." });
    } finally { saving = false; }
  }
  function edit(next: DashboardLayouts) {
    if (disposed || !remote || !state.loaded || state.status === "conflict" || (state.status === "error" && !state.dirty)) return;
    const valid = validateLayouts(next, { allowUnknown: true });
    if (JSON.stringify(valid) === JSON.stringify(state.config)) return;
    undo.push(state.config); if (undo.length > 20) undo.shift();
    generation++;
    emit({ config: valid, dirty: true, status: state.status === "error" ? "error" : "saving" });
    // After an uncertain save retain its ID/payload until explicit retry.
    if (state.status !== "error") schedule();
  }
  return {
    retain() {
      mounts++;
      return () => {
        mounts--;
        queueMicrotask(() => { if (!mounts) { disposed = true; clearTimeout(timer); abort.abort(); listeners.clear(); } });
      };
    },
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    start() { if (!started) void read(); },
    refresh: read,
    edit,
    flush,
    retry() { if (state.dirty) void flush(); else void read(); },
    undo() {
      if (!undo.length || state.status === "conflict") return;
      const config = undo.pop()!;
      generation++; emit({ config, dirty: true, status: "saving", error: null }); schedule();
    },
    async resolveConflict(copyDashboardId?: string) {
      if (state.status !== "conflict") return;
      try {
        const latest = conflictRemote ?? await transport.read(abort.signal);
        if (disposed) return;
        if (copyDashboardId) {
          const local = state.config.dashboards.find(d => d.id === copyDashboardId);
          if (!local || latest.config.dashboards.length >= MAX_DASHBOARDS) {
            emit({ error: "The saved account already has 10 dashboards. Reload it and remove one before saving a copy." }); return;
          }
          const copy = { ...structuredClone(local), id: id(), name: local.name.slice(0, 70) + " (copy)" };
          remote = latest; pending = null; conflictRemote = null; undo.length = 0; generation++;
          emit({ config: { ...latest.config, dashboards: [...latest.config.dashboards, copy] }, status: "saving", dirty: true, error: null, revision: latest.revision });
          schedule();
        } else {
          remote = latest; pending = null; conflictRemote = null; undo.length = 0; generation++;
          emit({ config: latest.config, status: "saved", dirty: false, error: null, revision: latest.revision });
        }
      } catch (error) { fail(error); emit({ error: "Could not load the latest dashboard. Your edits are still here; retry." }); }
    },
    dispose() { disposed = true; clearTimeout(timer); abort.abort(); listeners.clear(); },
  };
}
export type LayoutController = ReturnType<typeof createLayoutController>;
