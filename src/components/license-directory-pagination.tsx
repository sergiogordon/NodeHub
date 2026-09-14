import { Button } from "./ui/button";
import type { PageInfo } from "../lib/bff-client";

export function LicenseDirectoryPagination({ label, info, loading, onChange }: { label: string; info?: PageInfo; loading: boolean; onChange: (page: number) => void }) {
  if (!info || (info.totalCount ?? 0) <= info.pageSize) return null;
  return <nav aria-label={label + " pagination"} className="mt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-subtle)]">
    <span aria-live="polite">Search page {info.page} · {info.returnedCount ?? 0} of {info.totalCount?.toLocaleString() ?? "—"} matches</span>
    <div className="flex gap-2">
      <Button variant="outline" size="sm" disabled={loading || info.page <= 1} onClick={() => onChange(info.page - 1)}>Previous</Button>
      <Button variant="outline" size="sm" disabled={loading || !info.nextPage} onClick={() => { if (info.nextPage) onChange(info.nextPage); }}>Next</Button>
    </div>
  </nav>;
}
