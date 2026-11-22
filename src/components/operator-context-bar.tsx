import { SlidersHorizontal, X } from "lucide-react";
import { Button } from "./ui/button";
import { DEFAULT_OPERATOR_CONTEXT, useOperatorContext, type OperatorWindow } from "../lib/operator-context";

const windowLabels: Record<OperatorWindow, string> = {
  "24h": "1D",
  "7d": "7D",
  "30d": "30D",
  all: "All",
};

const shortId = (value: string) => value.length > 24 ? `${value.slice(0, 10)}…${value.slice(-8)}` : value;

/** Shown only while a reward window, license or status filter is carried across pages. */
export function OperatorContextBar({ authenticated }: { authenticated: boolean }) {
  const { context, updateContext } = useOperatorContext();
  if (!authenticated) return null;
  const hasActiveContext = context.window !== DEFAULT_OPERATOR_CONTEXT.window || context.licenseId !== null || context.status !== DEFAULT_OPERATOR_CONTEXT.status;
  if (!hasActiveContext) return null;
  return <section className="operator-context-bar operator-context-bar-compact" aria-label="Active workspace context">
    <div className="operator-context-compact-title"><SlidersHorizontal size={14} aria-hidden="true" /><span>Active context</span></div>
    <div className="operator-context-chips">
      {context.window !== DEFAULT_OPERATOR_CONTEXT.window && <span className="operator-context-chip"><span>Reward window · {windowLabels[context.window]}</span><Button variant="ghost" size="icon" aria-label="Clear reward window" onClick={() => updateContext({ window: DEFAULT_OPERATOR_CONTEXT.window })}><X size={14} aria-hidden="true" /></Button></span>}
      {context.licenseId && <span className="operator-context-chip"><span>License · <code>{shortId(context.licenseId)}</code></span><Button variant="ghost" size="icon" aria-label="Clear focused license" onClick={() => updateContext({ licenseId: null })}><X size={14} aria-hidden="true" /></Button></span>}
      {context.status !== DEFAULT_OPERATOR_CONTEXT.status && <span className="operator-context-chip"><span>Status · <b>{context.status}</b></span><Button variant="ghost" size="icon" aria-label="Clear status filter" onClick={() => updateContext({ status: DEFAULT_OPERATOR_CONTEXT.status })}><X size={14} aria-hidden="true" /></Button></span>}
    </div>
  </section>;
}
