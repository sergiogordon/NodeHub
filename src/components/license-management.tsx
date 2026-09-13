import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { getLicenseManagement, type LicenseManagementData } from "../lib/bff-client";
import { startResourceRead, type Resource } from "../lib/resource-state";
import { formatDate } from "../lib/reward-format";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import type { HistoryContext } from "./license-history";

function value(value: string | number | boolean | null | undefined) {
  return value === null || value === undefined ? "Not reported" : String(value);
}

function Facts({ title, rows }: { title: string; rows: Array<[string, string]> }) {
  return <Card><CardHeader><CardTitle>{title}</CardTitle></CardHeader><CardContent><dl className="grid gap-4 sm:grid-cols-2">{rows.map(([label, content]) => <div key={label}><dt className="text-xs text-slate-500">{label}</dt><dd className="mt-1 text-sm font-medium tabular-nums">{content}</dd></div>)}</dl></CardContent></Card>;
}

export function LicenseManagement({ licenseId, page, identity, revision, onUnauthorized }: HistoryContext & { licenseId: string; page: number }) {
  const [retry, setRetry] = useState(0);
  const [result, setResult] = useState<Resource<LicenseManagementData> | null>(null);
  const key = [identity, licenseId, page, revision, retry].join(":");
  useEffect(() => startResourceRead(key, signal => getLicenseManagement(licenseId, page, undefined, signal), setResult, onUnauthorized), [key, licenseId, page, onUnauthorized]);
  const current = result?.identity === key ? result : null;
  const data = current?.data;
  if (!current || current.loading) return <Card><CardContent className="flex items-center gap-2 p-5 text-sm text-slate-600"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading lease details…</CardContent></Card>;
  if (current.error && !data) return <Card><CardHeader><CardTitle>Lease details</CardTitle></CardHeader><CardContent><p role="alert" className="text-sm text-amber-900">{current.error}</p><Button className="mt-4" variant="outline" size="sm" onClick={() => setRetry(number => number + 1)}>Retry lease details</Button></CardContent></Card>;
  const lease = data?.lease;
  const settings = data?.settings;
  return <section aria-label="License lease management" className="space-y-4">
    {current.error && <p role="status" className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">Some lease details are unavailable. NodeHub is showing only the records that were returned.</p>}
    <div className="grid gap-5 xl:grid-cols-2">
      <Facts title="Current lease" rows={[
        ["Status", data?.isLeased == null ? "Not reported" : data.isLeased ? "Leased" : "Not leased"],
        ["Lease start", formatDate(lease?.startAt)],
        ["Lease end", formatDate(lease?.endAt)],
        ["Reward share", lease ? `${lease.sharePercentage.toFixed(2)}%` : "Not reported"],
        ["Minimum uptime", lease ? `${lease.minUptimePercentage.toFixed(2)}%` : "Not reported"],
      ]} />
      <Facts title="Future lease defaults" rows={[
        ["Marketplace", settings?.marketplaceOn == null ? "Not reported" : settings.marketplaceOn ? "Visible" : "Hidden"],
        ["Default duration", settings ? `${settings.leaseDefaultDurationMonths.toFixed(2)} months` : "Not reported"],
        ["Default reward share", settings ? `${settings.leaseDefaultSharePercentage.toFixed(2)}%` : "Not reported"],
        ["Default minimum uptime", settings ? `${settings.leaseDefaultMinUptimePercentage.toFixed(2)}%` : "Not reported"],
        ["Observed", data ? new Date(data.observedAt).toLocaleString() : "Not reported"],
      ]} />
    </div>
    <Card><CardContent className="p-5"><p className="text-sm font-medium">Lease changes</p><p className="mt-2 text-sm leading-6 text-slate-600">Ending, extending, or changing lease terms is not enabled until the upstream write contracts, role rules, and post-write readback are verified. Viewing these records does not change the license.</p></CardContent></Card>
  </section>;
}
