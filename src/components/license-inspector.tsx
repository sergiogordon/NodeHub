import { ArrowRight, ArrowUpRight, Check, Clipboard, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { operatorContextHref } from "../lib/operator-context";
import { createLicenseRouteRef } from "../lib/navigation";
import type { LicensesOverview, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, licenseDisplayName, maskIdentifier } from "../lib/license-display";
import { formatUptime } from "../lib/uptime-format";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { CardContent, CardHeader, CardTitle } from "./ui/card";

type License = NonNullable<LicensesOverview["licenses"]>[number];
type Performance = StatisticsOverview["licensePerformance"][number];

function stage(license: License, performance?: Performance) {
  if (license.flagged === true) return "Flagged";
  if (performance && performance.ups24hMicros > 0) return "Earning";
  if (license.isOnline === true) return "Reporting";
  if (license.isLeased === true) return "Leased";
  if (license.inTransit === true) return "In transit";
  if (license.isBound === true) return "Bound";
  if (license.isBound === false) return "Unassigned";
  return "Not reported";
}

function tone(label: string): "success" | "warning" | "info" | "muted" {
  if (["Earning", "Reporting", "Bound"].includes(label)) return "success";
  if (label === "Flagged") return "warning";
  if (["Leased", "In transit"].includes(label)) return "info";
  return "muted";
}

function displayValue(value: string, fallback = "Not reported") {
  return value === "—" ? fallback : value;
}

export type LicenseEvaluationState = {
  status: "idle" | "checking" | "healthy" | "proxy" | "unavailable" | "rate-limited";
  detail?: string | null;
};

export function LicenseInspector({ license, performance, masked = false, identity = "anonymous", onOpen, onViewRewards, onClose }: {
  license: License;
  performance?: Performance;
  masked?: boolean;
  identity?: string;
  onOpen: () => void;
  onViewRewards: () => void;
  onClose?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const currentStage = stage(license, performance);
  const maskedId = maskIdentifier(license.id, masked || license.id.length > 20, 8, 6);
  const uptime = performance?.uptime7d ?? license.uptime;
  const uptimeValue = displayValue(formatUptime(uptime));
  const uptimeSource = performance?.uptime7d != null ? "live" : license.uptime != null ? "snapshot" : "not returned";
  const rewardsValue = performance ? displayValue(formatRewardsUsd(performance.ups7dMicros), "Not returned") : "Not returned";
  const assignment = license.isBound === true ? "Assigned" : license.isBound === false ? "Unassigned" : "Not reported";
  const checkIn = license.validationLastSuccessAt;
  const checkInAge = checkIn ? formatRelativeTime(checkIn, now) : null;
  const hasCheckIn = checkInAge != null && checkInAge !== "—";
  const freshnessNote = performance
    ? `Snapshot: identity, lease end, and last check-in · Live overlay: stage, assignment, and rewards${performance.uptime7d != null ? ", uptime" : ""}.`
    : "Snapshot: identity, assignment, uptime, lease end, and last check-in · Live overlay: unavailable.";

  // Relative labels age on their own instead of waiting for the next reload.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const copyId = async () => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(license.id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const element = panel.current;
    element?.focus({ preventScroll: true });
    return () => {
      if (element?.contains(document.activeElement) && opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, [license.id]);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return <aside ref={panel} tabIndex={-1} className="ui-panel license-inspector license-inspector-drawer" aria-label="Focused license inspector" aria-describedby={titleId}>
    <CardHeader className="license-inspector-header">
      <div className="min-w-0">
        <p className="license-inspector-kicker">Focused license</p>
        <CardTitle id={titleId} className="truncate">{licenseDisplayName(license.alias, license.id)}</CardTitle>
        <p className="license-inspector-id" title={maskedId}>{maskedId}</p>
      </div>
      <div className="flex items-center gap-2"><Badge variant={tone(currentStage)}>{currentStage}</Badge>{onClose && <Button variant="ghost" size="icon" aria-label="Close license details" onClick={onClose}><X size={16} aria-hidden="true" /></Button>}</div>
    </CardHeader>
    <CardContent>
      <dl className="license-inspector-facts">
        <div><dt>Stage · {performance ? "live" : "snapshot"}</dt><dd>{currentStage}</dd></div>
        <div><dt>Assignment · {performance ? "live" : "snapshot"}</dt><dd>{assignment}</dd></div>
        <div><dt>7D uptime · {uptimeSource}</dt><dd>{uptimeValue}</dd></div>
        <div><dt>7D rewards · {performance ? "live" : "not returned"}</dt><dd>{rewardsValue}</dd></div>
        <div><dt>Lease ends · snapshot</dt><dd>{displayValue(formatDate(license.leaseTo))}</dd></div>
      </dl>
      <div className="license-inspector-status">
        <span className="license-chip-dot" aria-hidden="true" />
        <span title={hasCheckIn ? formatTimestampUtc(checkIn) : undefined}>{hasCheckIn ? `Last check-in ${checkInAge} · snapshot` : "Last check-in not reported · snapshot"}</span>
      </div>
      <div className="license-inspector-actions">
        <Button size="sm" onClick={onOpen} aria-label="Open full workspace"><ArrowRight size={14} aria-hidden="true" />Open full workspace</Button>
      </div>
      <div className="license-inspector-links">
        <Button className="section-link" variant="ghost" size="sm" onClick={onViewRewards}>View rewards <ArrowRight size={14} aria-hidden="true" /></Button>
        <a className="section-link" href={operatorContextHref("#/trends", { licenseId: createLicenseRouteRef(identity, license.id) })}>View trends <ArrowUpRight size={14} aria-hidden="true" /></a>
        <Button className="license-copy-button" variant="ghost" size="sm" onClick={() => void copyId()} disabled={typeof navigator === "undefined" || !navigator.clipboard?.writeText} aria-label={copied ? "License ID copied" : "Copy license ID"}><Clipboard size={14} aria-hidden="true" />{copied ? "Copied" : "Copy ID"}{copied && <Check size={14} aria-hidden="true" />}</Button>
      </div>
      <p className="license-inspector-note">{freshnessNote}</p>
    </CardContent>
  </aside>;
}
