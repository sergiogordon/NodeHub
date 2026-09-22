import { useEffect, useState } from "react";
import { getLicenseHistory, type LicenseHistoryData } from "./bff-client";
import { startResourceRead, type Resource } from "./resource-state";
import type { DashboardWidget } from "./dashboard-schema.mjs";

export function historyKey(widget: DashboardWidget) { return (widget.scope.id ?? "") + ":" + (widget.range ?? "7D"); }
export function useDashboardHistory(widgets: DashboardWidget[], scopeKey: string, revision: number, onUnauthorized?: () => void) {
  const keys = [...new Set(widgets.filter(w => w.type === "license-history").map(historyKey))].sort().join("|");
  const [state, setState] = useState<{ scope: string; values: Record<string, Resource<LicenseHistoryData>> }>({ scope: "", values: {} });
  const scope = scopeKey + ":" + revision;
  useEffect(() => {
    const cancels: (() => void)[] = [];
    let stopped = false;
    const queue = keys ? keys.split("|") : [];
    let active = 0;
    setState({ scope, values: {} });
    function next() {
      while (!stopped && active < 3 && queue.length) {
        const key = queue.shift()!, [licenseId, range] = key.split(":");
        active++; let finished = false;
        const identity = scope + ":history:" + key;
        const cancel = startResourceRead(identity, signal => getLicenseHistory(licenseId, Number.parseInt(range), undefined, signal), value => {
          if (stopped) return;
          setState(previous => ({ scope, values: { ...(previous.scope === scope ? previous.values : {}), [key]: value } }));
          if (!value.loading && !finished) { finished = true; active--; queueMicrotask(next); }
        }, onUnauthorized, { cacheKey: identity, scopeKey });
        cancels.push(cancel);
      }
    }
    next();
    return () => { stopped = true; cancels.forEach(cancel => cancel()); };
  }, [keys, scope, scopeKey, onUnauthorized]);
  return state.scope === scope ? state.values : {};
}
