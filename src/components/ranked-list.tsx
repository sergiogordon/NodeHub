import type { ReactNode } from "react";

export type RankedItem = {
  key: string;
  title: ReactNode;
  detail?: ReactNode;
  value: ReactNode;
};

export function RankedList({ label, items, empty }: { label: string; items: RankedItem[]; empty: string }) {
  if (!items.length) return <p className="py-8 text-sm text-[var(--text-muted)]">{empty}</p>;
  return <ol aria-label={label} className="ranked-list">
    {items.map((item, index) => <li key={item.key} className="ranked-row">
      <span className="ranked-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
      <div className="min-w-0 flex-1">
        <p className="ranked-title">{item.title}</p>
        {item.detail != null && <p className="ranked-detail">{item.detail}</p>}
      </div>
      <div className="ranked-value">{item.value}</div>
    </li>)}
  </ol>;
}
