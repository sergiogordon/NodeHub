import { ArrowRight, ArrowUpRight, Check, Clipboard, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { Drawer, DrawerBackdrop, DrawerClose, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer";
import { operatorContextHref } from "../lib/operator-context";
import { createLicenseRouteRef } from "../lib/navigation";
import type { LicensesOverview, StatisticsOverview } from "../lib/bff-client";
import { formatDate, formatRewardsUsd, formatTimestampUtc } from "../lib/reward-format";
import { formatRelativeTime, licenseDisplayName, maskIdentifier } from "../lib/license-display";
import { formatUptime } from "../lib/uptime-format";
import { Button } from "./ui/button";
import { CardContent, CardHeader } from "./ui/card";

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

function displayValue(value: string, fallback = "Not reported") {
  return value === "—" ? fallback : value;
}

export type LicenseEvaluationState = {
  status: "idle" | "checking" | "healthy" | "proxy" | "unavailable" | "rate-limited";
  detail?: string | null;
};

const DESKTOP_INSPECTOR = "(min-width: 1100px)";
function subscribeToInspectorBreakpoint(change: () => void) {
  const query = window.matchMedia(DESKTOP_INSPECTOR);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
}
const desktopInspector = () => window.matchMedia(DESKTOP_INSPECTOR).matches;
const serverInspector = () => false;
type InspectorProps = {
  id: string;
  license: License;
  performance?: Performance;
  masked?: boolean;
  identity?: string;
  focusTarget: () => HTMLElement | null;
  onOpen: () => void;
  onViewRewards: () => void;
  onClose: () => void;
};

export function LicenseInspector({ id, focusTarget, onClose, ...details }: InspectorProps) {
  const docked = useSyncExternalStore(subscribeToInspectorBreakpoint, desktopInspector, serverInspector);
  const heading = useRef<HTMLHeadingElement>(null);
  const licenseId = details.license.id;
  useLayoutEffect(() => {
    if (docked) heading.current?.focus({ preventScroll: true });
  }, [docked, licenseId]);

  if (docked) return <aside id={id} className="ui-panel license-inspector license-inspector-docked" aria-label="Focused license inspector" onKeyDown={event => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.stopPropagation(); onClose(); }
  }}>
    <LicenseInspectorDetails key={licenseId} {...details} heading={heading} onClose={onClose} />
  </aside>;

  return <Drawer open side="bottom" onOpenChange={open => { if (!open) onClose(); }}>
    <DrawerBackdrop className="nodehub-overlay" />
    <DrawerContent id={id} className="ui-panel license-inspector license-inspector-sheet" initialFocus="content" finalFocus={focusTarget}>
      <LicenseInspectorDetails key={licenseId} {...details} />
    </DrawerContent>
  </Drawer>;
}

function LicenseInspectorDetails({ license, performance, masked = false, identity = "anonymous", heading, onOpen, onViewRewards, onClose }: Omit<InspectorProps, "id" | "focusTarget" | "onClose"> & { heading?: RefObject<HTMLHeadingElement | null>; onClose?: () => void }) {
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const copyTimer = useRef<number | undefined>(undefined);
  const label = licenseDisplayName(license.alias, license.id);
  const currentStage = stage(license, performance);
  const maskedId = maskIdentifier(license.id, masked || license.id.length > 20, 8, 6);
  const uptime = performance?.uptime7d ?? license.uptime;
  const uptimeValue = displayValue(formatUptime(uptime));
  const rewardsValue = performance ? displayValue(formatRewardsUsd(performance.ups7dMicros), "Not returned") : "Not returned";
  const assignment = license.isBound === true ? "Assigned" : license.isBound === false ? "Unassigned" : "Not reported";
  const checkIn = license.validationLastSuccessAt;
  const checkInAge = checkIn ? formatRelativeTime(checkIn, now) : null;
  const hasCheckIn = checkInAge != null && checkInAge !== "—";
  const freshnessNote = performance
    ? `Status, assignment and rewards${performance.uptime7d != null ? ", and uptime" : ""} are live. Lease end and check-in come from the saved list.`
    : "Live data is not available, so these are the last saved values.";

  // Relative labels age on their own instead of waiting for the next reload.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => { window.clearInterval(timer); window.clearTimeout(copyTimer.current); };
  }, []);

  const copyId = async () => {
    if (!navigator.clipboard?.writeText) return;
    try {
      await navigator.clipboard.writeText(license.id);
      setCopied(true);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  const closeButton = <Button variant="ghost" size="icon" aria-label="Close license details"><X size={16} aria-hidden="true" /></Button>;
  return <>
    <CardHeader className="license-inspector-header">
      <div className="min-w-0">
        {heading ? <h2 ref={heading} tabIndex={-1} className="ui-panel-title license-inspector-title" title={label}>{label}</h2> : <DrawerTitle className="license-inspector-title">{label}</DrawerTitle>}
        <p className="license-inspector-id" title={maskedId}>{maskedId}</p>
      </div>
      {onClose ? <Button variant="ghost" size="icon" aria-label="Close license details" onClick={onClose}><X size={16} aria-hidden="true" /></Button> : <DrawerClose render={closeButton} />}
    </CardHeader>
    <CardContent>
      <dl className="license-inspector-facts">
        <div><dt>Status</dt><dd>{currentStage}</dd></div>
        <div><dt>Assignment</dt><dd>{assignment}</dd></div>
        <div><dt>7D uptime</dt><dd>{uptimeValue}</dd></div>
        <div><dt>7D rewards</dt><dd>{rewardsValue}</dd></div>
        <div><dt>Lease ends</dt><dd>{displayValue(formatDate(license.leaseTo))}</dd></div>
      </dl>
      <div className="license-inspector-status">
        <span title={hasCheckIn ? formatTimestampUtc(checkIn) : undefined}>{hasCheckIn ? `Last check-in ${checkInAge}` : "Last check-in not reported"}</span>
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
  </>;
}
