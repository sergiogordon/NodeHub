import type { ReactNode } from "react";
import { cn } from "../lib/utils";

export type MetricItem = {
  label: string;
  value: ReactNode;
  details?: ReactNode[];
  title?: string;
};

export function MetricStrip({ label, items, className }: { label: string; items: MetricItem[]; className?: string }) {
  const count = items.length;
  const cols = count === 3 || count === 6 ? 3 : count === 2 ? 2 : count === 5 ? 5 : 4;
  return <section aria-label={label} className={cn("stat-rail", "stat-rail-" + cols, className)}>
    {items.map(item => <div key={item.label} className="stat-rail-item">
      <p className="stat-rail-label">{item.label}</p>
      <p className="stat-rail-value break-all tabular-nums" title={item.title}>{item.value}</p>
      {item.details && item.details.length > 0 && <div className="stat-rail-details">{item.details.map((detail, index) => <span key={index}>{detail}</span>)}</div>}
    </div>)}
  </section>;
}
