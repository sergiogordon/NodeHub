import { Focus, SlidersHorizontal, X } from "lucide-react";
import { Button } from "./ui/button";
import { operatorWindowToEarningsRange, OPERATOR_WINDOWS, useOperatorContext, type OperatorWindow } from "../lib/operator-context";

const windowLabels: Record<OperatorWindow, string> = {
  "24h": "1D",
  "7d": "7D",
  "30d": "30D",
  all: "All",
};

const shortId = (value: string) => value.length > 24 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

export function OperatorContextBar({ authenticated }: { authenticated: boolean }) {
  const { context, updateContext } = useOperatorContext();
  if (!authenticated) return null;
  return <section className="operator-context-bar" aria-label="Operator workspace context">
    <div className="operator-context-copy">
      <div className="operator-context-title"><SlidersHorizontal size={14} aria-hidden="true" />Workspace context</div>
      <p>Window and license focus follow you across NodeHub pages.</p>
    </div>
    <div className="operator-context-controls">
      <span className="operator-context-label">Reward window</span>
      <div className="operator-context-windows" role="group" aria-label="Workspace reward window">
        {OPERATOR_WINDOWS.map(value => <Button key={value} variant={context.window === value ? "secondary" : "ghost"} size="sm" aria-pressed={context.window === value} onClick={() => updateContext({ window: value })} title={`Use ${operatorWindowToEarningsRange(value)} views across the workspace`}>{windowLabels[value]}</Button>)}
      </div>
    </div>
    <div className="operator-context-focus">
      <Focus size={14} aria-hidden="true" />
      {context.licenseId ? <><span><b>Focused license</b><code>{shortId(context.licenseId)}</code></span><Button variant="ghost" size="icon" aria-label="Clear focused license" onClick={() => updateContext({ licenseId: null })}><X size={15} aria-hidden="true" /></Button></> : <span><b>No cross-page focus</b><small>Open a license to carry it across pages.</small></span>}
    </div>
    {context.status !== "all" && <div className="operator-context-filter"><span>Status: <b>{context.status}</b></span><Button variant="ghost" size="sm" onClick={() => updateContext({ status: "all" })}>Clear</Button></div>}
  </section>;
}
