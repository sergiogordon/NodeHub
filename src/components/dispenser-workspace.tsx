import { AlertTriangle, Check, Clipboard, LoaderCircle, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import type { LicenseRecord } from "../lib/bff-client";
import { formatTimestampUtc } from "../lib/reward-format";
import { isCompleteLicenseSnapshot, licensePassEligibility, resolveLicensePassHandoff, type LicensePassEligibility, type LicensePassHandoff } from "../lib/license-pass";
import { getLicensePassActivity, getLicensePasses, reconcileLicensePass, updateScopedLicensePass, type LicensePassActivityData, type LicensePassConfigData, type LicensePassLeaseTerms, type LicensePassWalletGroupOverride, LicensePassApiError } from "../lib/license-pass-api";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";
import { Input } from "./ui/input";
import type { HistoryContext } from "./license-history";
import { useLicenseDirectorySearch, licenseInventoryProgressLabel } from "../lib/license-directory-search";
import { LicenseDirectoryPagination } from "./license-directory-pagination";
import { preferredWalletDispenserPass } from "../lib/license-pass-selection";
import { DEFAULT_VISITOR_TERMS, DispenserOnboardingStepCreate, hasWalletDispenserPass } from "./dispenser-onboarding";
import { LicensePassAdminTools } from "./license-pass-admin-tools";
import { DispenserOverlapActions, DispenserOverlapCredential, type DispenserOverlapAction, DispenserOperator } from "./dispenser-operator";

type SnapshotView = { licenses?: LicenseRecord[]; coverage?: { state?: string | null; detailsComplete?: boolean; metadataComplete?: boolean } | null };
type SnapshotResource = { data: SnapshotView | null; loading: boolean; error?: string | null; partial?: boolean } | null;
type SnapshotStatus = { phase: "idle" | "building" | "ready" | "unavailable"; progress: { indexedCount: number; providerTotal: number | null } | null; refreshing: boolean };
type LiveRow = { licenseId?: string | null; leased?: boolean | null; bound?: boolean | null; flagged?: boolean | null };
type GroupOverrideDraft = LicensePassLeaseTerms & { groupId: string };

export function createGroupOverrideDraft(groupId: string, walletDefaults: LicensePassLeaseTerms | null | undefined): GroupOverrideDraft | null {
  if (!groupId || !walletDefaults) return null;
  return {
    groupId,
    sharePercentage: walletDefaults.sharePercentage,
    durationMonths: walletDefaults.durationMonths,
    minUptimePercentage: walletDefaults.minUptimePercentage,
    marketplaceOn: walletDefaults.marketplaceOn,
  };
}

function groupOverrideDrafts(config: LicensePassConfigData | null): GroupOverrideDraft[] {
  const defaults = config?.walletOptions?.defaults ?? config?.terms ?? { sharePercentage: 45, durationMonths: 2, minUptimePercentage: 30, marketplaceOn: false };
  return (config?.widget?.groupOverrides ?? []).map((override: LicensePassWalletGroupOverride) => ({
    groupId: override.groupId,
    sharePercentage: override.leaseTerms.sharePercentage ?? defaults.sharePercentage,
    durationMonths: override.leaseTerms.durationMonths ?? defaults.durationMonths,
    minUptimePercentage: override.leaseTerms.minUptimePercentage ?? defaults.minUptimePercentage,
    marketplaceOn: override.leaseTerms.marketplaceOn ?? defaults.marketplaceOn,
  }));
}

export type DispenserWorkspaceProps = {
  snapshot: SnapshotResource;
  snapshotStatus: SnapshotStatus;
  handoff?: LicensePassHandoff | null;
  onRemoveLicenseId?: (id: string) => void;
  onSelectionChange?: (licenseIds: string[]) => void;
  terms?: unknown;
  performance?: LiveRow[];
  performanceUnavailable?: boolean;
  performanceLoading?: boolean;
  missing?: string[];
  historyContext?: HistoryContext;
};

const shortId = (value: string) => value.length > 20 ? `${value.slice(0, 9)}…${value.slice(-7)}` : value;
const errorText = (error: unknown, operation: "load" | "save" = "save") => {
  if (error instanceof LicensePassApiError) {
    if (error.code === "LICENSE_PASS_WRITES_FROZEN") return "License issuance is temporarily paused. You can still configure a paused pass and copy integration details.";
    if (error.code === "LICENSE_PASS_OVERLAP_CONFLICT") return "The overlap credential changed. Refresh the pass to see its current state.";
    if (error.code === "LICENSE_PASS_EDIT_CONFLICT") return "This pass changed in another tab. Refresh it before saving again.";
    if (error.code === "LICENSE_PASS_DOMAINS_INVALID") return "Enter exact HTTPS site origins, one per line, without paths or wildcards.";
    if (error.code === "LICENSE_PASS_HARD_LIMIT_INVALID") return "The hard limit must be a whole number from 0 to 10,000.";
    if (error.code.includes("SHARE") || error.code.includes("SPLIT")) return "Shares must be whole percentages from 0 to 100. The provider requires at least 50% UNO share for marketplace visibility (ULO at most 50%).";
    if (error.code === "LICENSE_PASS_RATE_LIMITED") return "Too many configuration requests. Wait a moment and try again.";
    if (error.code === "LICENSE_PASS_TARGET_READ_UNAVAILABLE") return "NodeHub could not recheck those licenses. Refresh the inventory and try again.";
    if (error.code === "LICENSE_PASS_GENERATION_DISABLED") return "Issuing is not enabled on this deployment yet. Pool configuration is still saved safely.";
    if (error.code === "LICENSE_PASS_INVENTORY_INDEXING" || error.code === "LICENSE_PASS_INVENTORY_SNAPSHOT_UNAVAILABLE") return `Wallet inventory is still indexing. Retry this change in a moment. Nothing was saved. (${error.code})`;
    if (error.code === "LICENSE_PASS_INVENTORY_READ_UNAVAILABLE" || error.code === "LICENSE_PASS_INVENTORY_LOCKS_UNAVAILABLE") return `NodeHub could not read this wallet's license inventory. Try again in a moment. (${error.code})`;
    if (error.code === "LICENSE_PASS_WALLET_DEFAULTS_UNAVAILABLE") return `Wallet lease defaults are unavailable, so the dispenser was not created. (${error.code})`;
    if (error.code === "LICENSE_PASS_GROUP_MEMBERSHIP_UNAVAILABLE" || error.code === "LICENSE_PASS_GROUP_OVERRIDE_NOT_OWNED") return `That license group is not available on this wallet, so the dispenser was not saved. (${error.code})`;
    return operation === "load"
      ? `NodeHub could not load License Pass controls. Refresh the pass to retry. (${error.code})`
      : `NodeHub could not save this dispenser change. ${error.code}`;
  }
  return "NodeHub could not load the dispenser controls right now.";
};

/**
 * A machine code at the end of an error stays available, but as small
 * secondary text under a plain sentence.
 */
function ErrorNotice({ text }: { text: string }) {
  const match = text.match(/^(.*?)\s*(?:\(([A-Z][A-Z0-9]*_[A-Z0-9_]+)\)|\s([A-Z][A-Z0-9]*_[A-Z0-9_]+))\s*$/s);
  const code = match ? match[2] ?? match[3] : null;
  const sentence = match ? match[1] : text;
  return <p className="license-pass-note is-alert" role="alert"><span>{sentence}</span>{code ? <span className="license-pass-error-code">{code}</span> : null}</p>;
}

function PassSettingsFrame({ operator, note, children }: { operator: boolean; note: string; children: ReactNode }) {
  if (!operator) return <section aria-label="Pass configuration" className="license-pass-settings-section">{children}</section>;
  return <details className="license-pass-settings-drawer">
    <summary className="license-pass-settings-summary"><span>Advanced settings</span><span className="panel-note">{note}</span></summary>
    <div className="license-pass-settings-body">{children}</div>
  </details>;
}

function StateBadge({ state }: { state: string }) {
  const variant = state === "issued" || state === "available" ? "success" : state === "ambiguous" ? "warning" : state === "reserved" ? "info" : "muted";
  return <Badge variant={variant}>{state.replaceAll("_", " ")}</Badge>;
}

function HandoffRow({ id, license, eligibility, onRemove }: { id: string; license: LicenseRecord | null; eligibility: LicensePassEligibility; onRemove?: () => void }) {
  return <div className={`license-pass-handoff-row${eligibility.ready ? "" : " is-flagged"}`} role="listitem">
    {eligibility.ready ? <Check size={16} aria-hidden="true" /> : <AlertTriangle size={16} aria-hidden="true" />}
    <div className="min-w-0"><p className="license-pass-license-name">{license ? license.alias || "Unnamed license" : "License not in current inventory"}</p><p className="license-pass-license-subline" title={id}>{shortId(id)}</p></div>
    <Badge variant={eligibility.tone}>{eligibility.label}</Badge>
    <p className="license-pass-row-reason">{eligibility.detail}</p>
    {onRemove ? <Button variant="ghost" size="sm" onClick={onRemove} aria-label={`Remove ${license?.alias || shortId(id)} from this handoff`}>Remove</Button> : <span className="panel-note">Selected</span>}
  </div>;
}

function PoolRow({ license, configured, selected, allocatable, state, onToggle }: { license: LicenseRecord; configured: boolean; selected: boolean; allocatable: boolean; state?: string; onToggle: () => void }) {
  const eligibility = licensePassEligibility(license);
  const canSelect = selected || (!configured ? eligibility.ready : state === "available" || state === "disabled");
  const reason = configured
    ? state === "assigned" ? "Issued locally; it cannot be removed from the pool." : state === "reserved" ? "Reserved by a public request; it cannot be removed until released." : allocatable ? "Configured and currently allocatable." : "Configured, but provider state is not allocatable."
    : eligibility.ready ? "Eligible to add to the dispenser pool." : eligibility.detail;
  return <div className={`license-pass-pool-row${configured ? " is-configured" : ""}${selected ? " is-selected" : ""}`} role="listitem">
    <label className="license-pass-check"><input type="checkbox" checked={selected} disabled={!canSelect} onChange={onToggle} aria-describedby={`license-pass-pool-reason-${license.id}`} aria-label={`${selected ? "Deselect" : "Select"} ${license.alias || shortId(license.id)} for pool configuration`} /><span className="sr-only">{selected ? "Selected" : "Select"}</span></label>
    <div className="min-w-0"><p className="license-pass-license-name">{license.alias || "Unnamed license"}</p><p className="license-pass-license-subline" title={license.id}>{shortId(license.id)}</p></div>
    <Badge variant={configured ? "info" : eligibility.tone}>{configured ? "Configured in pool" : eligibility.label}</Badge>
    <div className="license-pass-row-fact"><span>Allocatability</span><strong>{configured ? allocatable ? "Currently allocatable" : state === "assigned" ? "Issued" : state === "reserved" ? "Reserved" : "Not allocatable" : eligibility.ready ? "Available to configure" : "Blocked"}</strong></div>
    <p id={`license-pass-pool-reason-${license.id}`} className="license-pass-row-reason">{reason}</p>
  </div>;
}

export function DispenserWorkspace({ snapshot, snapshotStatus, handoff = null, onRemoveLicenseId, onSelectionChange, performance = [], missing = [], historyContext }: DispenserWorkspaceProps) {
  const identity = historyContext?.identity ?? "signed-out";
  const epoch = useRef(0);
  const activityEpoch = useRef(0);
  const activityWidgetId = useRef<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [allowedOrigins, setAllowedOrigins] = useState("");
  const [hardLimit, setHardLimit] = useState(0);
  const [passExpiry, setPassExpiry] = useState("");
  const [walletMode, setWalletMode] = useState(false);
  const [walletOptIn, setWalletOptIn] = useState(false);
  const [inventoryLimit, setInventoryLimit] = useState(1000);
  const [readyLeaseLimit, setReadyLeaseLimit] = useState(1000);
  const [groupOverrides, setGroupOverrides] = useState<GroupOverrideDraft[]>([]);
  const [groupToAdd, setGroupToAdd] = useState("");
  const [config, setConfig] = useState<LicensePassConfigData | null>(null);
  const [activity, setActivity] = useState<LicensePassActivityData | null>(null);
  const [query, setQuery] = useState("");
  const [directoryPage, setDirectoryPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set(handoff?.identity === identity ? handoff.licenseIds : []));
  const [name, setName] = useState("");
  const [publicTerms, setPublicTerms] = useState("Each successful request issues one lease code. Keep it private and redeem it in the official Unetwork app.");
  const [leaseTerms, setLeaseTerms] = useState({ sharePercentage: 45, durationMonths: 2, minUptimePercentage: 30, marketplaceOn: false });
  const [oneTimeToken, setOneTimeToken] = useState<string | null>(null);
  const [overlapCredential, setOverlapCredential] = useState<string | null>(null);
  const [bindTokenDraft, setBindTokenDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityLoaded, setActivityLoaded] = useState(false);
  const [working, setWorking] = useState(false);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [poolNotice, setPoolNotice] = useState<string | null>(null);
  const [activityNotice, setActivityNotice] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Pool selections belong to the account-scoped Licenses handoff, not the
  // settings draft. Only an account boundary or explicit selection/pool action
  // clears them; a late configuration read must not discard that handoff.
  const resetEditor = (next: LicensePassConfigData | null) => {
    // The activity scope moves only with an authoritative pass read or an
    // explicit draft/reset. A failed pass switch keeps the prior config and
    // scope together so visible controls can never target a missing pass.
    activityWidgetId.current = next?.widget?.widgetId ?? null;
    activityEpoch.current += 1;
    setName(next?.widget?.name ?? "");
    setPublicTerms(next?.widget?.terms ?? "Each successful request issues one lease code. Keep it private and redeem it in the official Unetwork app.");
    setLeaseTerms(next?.terms ?? { sharePercentage: 45, durationMonths: 2, minUptimePercentage: 30, marketplaceOn: false });
    setAllowedOrigins(next?.widget?.allowedOrigins?.join("\n") ?? "");
    setHardLimit(next?.widget?.hardLimit ?? 0);
    setPassExpiry(next?.widget?.passExpiresAt?.slice(0, 16) ?? "");
    setWalletMode(next?.widget?.scalableMode === true);
    setWalletOptIn(next?.widget?.explicitOptIn === true);
    setInventoryLimit(next?.widget?.inventoryLimit ?? 1000);
    setReadyLeaseLimit(next?.widget?.readyLeaseLimit ?? 1000);
    setGroupOverrides(groupOverrideDrafts(next));
    setGroupToAdd("");
    setOneTimeToken(null);
    setOverlapCredential(null);
    setCopied(false);
    setPoolNotice(null);
    setActivity(null);
    setActivityLoaded(false);
    setActivityLoading(false);
    setCreating(false);
  };
  const load = async (widgetId?: string): Promise<boolean> => {
    const generation = ++epoch.current;
    setLoading(true);
    setError(null);
    try {
      const nextConfig = await getLicensePasses(widgetId);
      if (generation !== epoch.current) return false;
      const preferred = widgetId ? null : preferredWalletDispenserPass(nextConfig.passes);
      if (preferred && nextConfig.widget?.widgetId !== preferred.widgetId) {
        const selected = await load(preferred.widgetId);
        if (!selected && generation === epoch.current) {
          // The dispenser read failed. Show the returned pass in the settings
          // editor instead of an empty shell.
          setConfig(nextConfig);
          resetEditor(nextConfig);
          setRefreshRequired(false);
        }
        return selected;
      }
      setConfig(nextConfig);
      resetEditor(nextConfig);
      if (typeof nextConfig.token === "string" && nextConfig.token.startsWith("demo-fake-not-a-real-secret-")) setOneTimeToken(nextConfig.token);
      setRefreshRequired(false);
      return true;
    } catch (cause) {
      if (generation === epoch.current) setError(errorText(cause, "load"));
      return false;
    } finally {
      if (generation === epoch.current) setLoading(false);
    }
  };

  const loadActivity = async () => {
    const widgetId = activityWidgetId.current;
    if (!widgetId || working) return;
    const generation = ++activityEpoch.current;
    setActivityLoading(true);
    setActivityError(null);
    try {
      const next = await getLicensePassActivity(widgetId);
      if (generation !== activityEpoch.current || widgetId !== activityWidgetId.current) return;
      setActivity(next);
      setActivityLoaded(true);
    } catch (cause) {
      if (generation === activityEpoch.current && widgetId === activityWidgetId.current) {
        setActivityError(errorText(cause, "load"));
        setActivity(null);
        setActivityLoaded(false);
      }
    } finally {
      if (generation === activityEpoch.current && widgetId === activityWidgetId.current) setActivityLoading(false);
    }
  };

  useEffect(() => {
    resetEditor(null);
    setSelectedIds(new Set());
    setWorking(false);
    setRefreshRequired(false);
    setConfig(null);
    setActivity(null);
    setActivityError(null);
    setActivityNotice(null);
    setActivityLoaded(false);
    void load();
    return () => { epoch.current += 1; };
  }, [identity]);
  const snapshotData = snapshot?.data ?? null;
  const snapshotAvailable = snapshotData !== null && isCompleteLicenseSnapshot(snapshotData.coverage);
  const phase = snapshotStatus?.phase ?? (snapshot?.loading ? "building" : snapshotData ? "ready" : "idle");
  const directoryEnabled = Boolean(!snapshotAvailable && historyContext?.identity && query.trim());
  const directory = useLicenseDirectorySearch({ query, page: directoryPage, identity: historyContext?.identity, revision: historyContext?.revision, enabled: directoryEnabled, onUnauthorized: historyContext?.onUnauthorized });
  const directoryRows = directory?.data?.licenses ?? [];

  useEffect(() => {
    if (handoff?.identity !== identity) {
      setSelectedIds(new Set());
      return;
    }
    const next = new Set(handoff?.licenseIds ?? []);
    setSelectedIds(next);
    onSelectionChange?.([...next]);
  }, [handoff?.identity, handoff?.licenseIds.join(","), identity]);

  const liveById = useMemo(() => new Map(performance.filter(row => row.licenseId).map(row => [row.licenseId!, row])), [performance]);
  const inventory = useMemo(() => (snapshotData?.licenses ?? []).map(row => {
    const live = liveById.get(row.id);
    return live ? { ...row, isLeased: live.leased ?? row.isLeased, isBound: live.bound ?? row.isBound, flagged: live.flagged ?? row.flagged } : row;
  }), [liveById, snapshotData?.licenses]);
  const rows = useMemo(() => {
    const loaded = snapshotAvailable ? inventory : directoryRows;
    const known = new Set(loaded.map(row => row.id));
    return [...loaded, ...(config?.poolEntries ?? []).filter(entry => !known.has(entry.licenseId)).map(entry => ({ id: entry.licenseId, alias: entry.alias, deviceName: null, nodeId: null }))];
  }, [directoryRows, inventory, snapshotAvailable, config?.poolEntries]);
  const resolution = useMemo(() => resolveLicensePassHandoff({ handoff, identity, licenses: snapshotAvailable ? inventory : [] }), [handoff, identity, inventory, snapshotAvailable]);
  const handoffNeedsSnapshot = Boolean(handoff?.licenseIds.length) && resolution.accountScoped && !snapshotAvailable;
  const poolByLicense = useMemo(() => new Map((config?.poolEntries ?? []).map(entry => [entry.licenseId, entry])), [config?.poolEntries]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return rows.filter(row => !needle || `${row.alias ?? ""} ${row.id} ${row.deviceName ?? ""} ${row.nodeId ?? ""}`.toLocaleLowerCase().includes(needle));
  }, [query, rows]);
  const selected = [...selectedIds];
  const ordered = useMemo(() => filtered.slice().sort((left, right) => {
    const leftSelected = selectedIds.has(left.id);
    const rightSelected = selectedIds.has(right.id);
    if (leftSelected !== rightSelected) return leftSelected ? -1 : 1;
    return (left.alias ?? "").localeCompare(right.alias ?? "") || left.id.localeCompare(right.id);
  }), [filtered, selectedIds]);
  const configuredIds = selected.filter(id => poolByLicense.has(id));
  const addIds = selected.filter(id => !poolByLicense.has(id));
  const eligibilityById = useMemo(() => {
    const verdicts = new Map<string, LicensePassEligibility>();
    for (const row of rows) verdicts.set(row.id, licensePassEligibility(row));
    for (const selection of resolution.selections) verdicts.set(selection.id, selection.eligibility);
    return verdicts;
  }, [resolution.selections, rows]);
  const addableIds = addIds.filter(id => eligibilityById.get(id)?.ready === true);
  const blockedAddCount = addIds.length - addableIds.length;
  const removableIds = configuredIds.filter(id => {
    const state = poolByLicense.get(id)?.state;
    return state === "available" || state === "disabled";
  });
  const eligibleCount = rows.filter(row => licensePassEligibility(row).ready).length;
  const ambiguous = activity?.allocations.filter(row => (row.state === "ambiguous" || row.canReconcile === true)) ?? [];
  const missingHandoffSelections = snapshotAvailable ? resolution.selections.filter(selection => !selection.license) : [];
  const snippetOrigin = typeof window === "undefined" ? "" : window.location.origin;
  const snippet = !creating && snippetOrigin && oneTimeToken
    ? config?.widget?.scalableMode === true
      ? `<div data-nodehub-license-pass data-token="${oneTimeToken}" data-theme="dark"></div>\n<script src="${snippetOrigin}/widget.js" async></script>`
      : config?.widget?.widgetId
        ? `<div data-nodehub-license-pass data-widget="${config.widget.widgetId}" data-token="${oneTimeToken}" data-theme="dark"></div>\n<script src="${snippetOrigin}/widget.js" async></script>`
        : ""
    : "";
  const signedIn = Boolean(historyContext?.identity && historyContext.identity !== "signed-out");
  const walletDispenserSelected = hasWalletDispenserPass(config) && config?.widget?.scalableMode === true;
  const showWalletCreate = config?.walletModeEnabled === true && !hasWalletDispenserPass(config) && !creating;
  const showOperator = config?.walletModeEnabled === true && walletDispenserSelected && !creating;
  const showPassEditor = !showWalletCreate;
  const preferredDispenser = preferredWalletDispenserPass(config?.passes);
  const showReturn = Boolean(preferredDispenser && (creating || config?.widget?.widgetId !== preferredDispenser.widgetId));
  const showPassPicker = (config?.passes?.length ?? 0) > 1 || creating;
  const advancedNote = showOperator
    ? ((config?.passes?.length ?? 0) > 1 ? "Name, other passes, and activity" : "Name, origins, and activity")
    : ((config?.passes?.length ?? 0) > 1 ? "Name, guidance, and other passes" : "Name, visitor guidance, and origins");
  const walletDefaults = config?.walletOptions?.defaults ?? null;
  const walletGroups = config?.walletOptions?.groups ?? [];
  const scalableConfigured = config?.widget?.scalableMode === true;
  const scalableControls = walletMode && (creating || scalableConfigured);
  const inventoryStatus = config?.inventory ?? null;

  const mutate = async (body: object) => {
    if (!config) return;
    if (working || refreshRequired) return;
    const generation = epoch.current;
    setWorking(true);
    setError(null);
    setPoolNotice(null);
    setActivityNotice(null);
    const action = "action" in body ? body.action : null;
    if (action === "publish" || action === "promote-secondary") setOneTimeToken(null);
    if (action === "issue-overlap" || action === "promote-secondary" || action === "drop-secondary") setOverlapCredential(null);
    try {
      const next = await updateScopedLicensePass({ ...body, ...(creating || !config?.widget ? {} : { widgetId: config.widget.widgetId, expectedRevision: config.widget.revision }) });
      if (generation !== epoch.current) return;
      setConfig(next);
      setCreating(false);
      setName(next.widget?.name ?? "");
      setPublicTerms(next.widget?.terms ?? "");
      if (action === "issue-overlap") setOverlapCredential(next.token ?? null);
      else if (next.token) setOneTimeToken(next.token);
      if (body && "action" in body && body.action === "bind-token" && "token" in body && typeof body.token === "string" && body.token.length > 0) {
        setOneTimeToken(body.token);
        setBindTokenDraft("");
      }
      if (body && "action" in body && (body.action === "add-pool" || body.action === "remove-pool")) {
        setSelectedIds(new Set());
        onSelectionChange?.([]);
      }
      setLeaseTerms(next.terms);
      setAllowedOrigins(next.widget?.allowedOrigins?.join("\n") ?? "");
      setHardLimit(next.widget?.hardLimit ?? 0);
      setPassExpiry(next.widget?.passExpiresAt?.slice(0, 16) ?? "");
      setWalletMode(next.widget?.scalableMode === true);
      setWalletOptIn(next.widget?.explicitOptIn === true);
      setInventoryLimit(next.widget?.inventoryLimit ?? 1000);
      setReadyLeaseLimit(next.widget?.readyLeaseLimit ?? 1000);
      setGroupOverrides(groupOverrideDrafts(next));
      setGroupToAdd("");
      if (body && "action" in body && body.action === "add-pool") {
        const conflicts = next.rejected?.filter(row => row.reason === "POOL_CONFLICT").length ?? 0;
        setPoolNotice(next.rejected?.length ? `${next.rejected.length} selected license${next.rejected.length === 1 ? " was" : "s were"} not added. ${conflicts ? `${conflicts} already belong to another pass or remain locked by an issued or uncertain allocation.` : "Provider state or ownership could not be verified."}` : "Selected licenses are now configured in the durable pool.");
      } else if (body && "action" in body && body.action === "remove-pool") {
        setPoolNotice("Selected pool membership was updated.");
      } else if (body && "action" in body && body.action === "stock-existing") {
        setPoolNotice(`${next.stockResult?.imported ?? 0} existing codes stocked; ${next.stockResult?.verified ?? 0} already stocked codes verified. ${next.rejected?.length ?? 0} could not be imported. No leases were created or changed.`);
      }
    } catch (cause) {
      if (generation === epoch.current) {
        const frozen = cause instanceof LicensePassApiError && cause.code === "LICENSE_PASS_WRITES_FROZEN";
        if (frozen) setConfig(previous => previous ? { ...previous, maintenance: { passWritesFrozen: true, issuingPaused: true } } : previous);
        const uncertain = !(cause instanceof LicensePassApiError) || cause.code === "LICENSE_PASS_EDIT_CONFLICT";
        setRefreshRequired(uncertain);
        const detail = uncertain ? "This change could not be confirmed. Refresh the pass to read its saved state before making another change." : errorText(cause);
        setError(cause instanceof LicensePassApiError && !detail.includes(cause.code) ? `${detail} (${cause.code})` : detail);
      }
    } finally {
      if (generation === epoch.current) setWorking(false);
    }
  };

  const togglePool = (licenseId: string) => {
    const next = new Set(selectedIds);
    if (next.has(licenseId)) next.delete(licenseId); else next.add(licenseId);
    setSelectedIds(next);
    onSelectionChange?.([...next]);
  };
  const removeHandoff = (licenseId: string) => {
    const next = new Set(selectedIds);
    next.delete(licenseId);
    setSelectedIds(next);
    onSelectionChange?.([...next]);
    onRemoveLicenseId?.(licenseId);
  };

  const policy = { allowedOrigins: allowedOrigins.split(/\r?\n/).map(value => value.trim()).filter(Boolean), hardLimit, passExpiresAt: passExpiry ? new Date(`${passExpiry}:00.000Z`).toISOString() : null };
  const serializedGroupOverrides = groupOverrides.map(({ groupId, sharePercentage, durationMonths, minUptimePercentage, marketplaceOn }) => ({ groupId, leaseTerms: { sharePercentage, durationMonths, minUptimePercentage, marketplaceOn } }));
  const createWalletDispenser = () => void mutate({
    action: "wallet-create",
    explicitOptIn: true,
    inventoryLimit: 1000,
    groupOverrides: [],
    policy: { hardLimit: 0, allowedOrigins: [], passExpiresAt: null },
    name: "License dispenser",
    terms: DEFAULT_VISITOR_TERMS,
  });
  const saveConfig = () => void mutate(walletMode
    ? creating || !config?.widget
      ? { action: "wallet-create", explicitOptIn: walletOptIn, inventoryLimit, readyLeaseLimit, groupOverrides: serializedGroupOverrides, policy: { ...policy, hardLimit: 0, passExpiresAt: passExpiry ? policy.passExpiresAt : null }, name: name.trim() || "Wallet license dispenser", terms: publicTerms.trim() }
      : { action: "wallet-configure", explicitOptIn: walletOptIn, inventoryLimit, readyLeaseLimit, groupOverrides: serializedGroupOverrides, policy: { ...policy, hardLimit: 0, passExpiresAt: passExpiry ? policy.passExpiresAt : null }, name: name.trim() || "Wallet license dispenser", terms: publicTerms.trim() }
    : { action: creating || !config?.widget ? "create" : "save", policy, name: name.trim() || "License dispenser", terms: publicTerms.trim(), leaseTerms });
  const issueToken = () => void mutate(walletMode
    ? { action: "publish", name: name.trim() || "Wallet license dispenser", terms: publicTerms.trim() }
    : { action: "publish", policy, name: name.trim() || "License dispenser", terms: publicTerms.trim(), leaseTerms });
  const updateOverlap = (action: DispenserOverlapAction) => void mutate({ action });
  const bindExistingToken = () => {
    const token = bindTokenDraft.trim();
    if (!token) return;
    void mutate({ action: "bind-token", token });
  };
  const addToPool = () => void mutate({ action: "add-pool", licenseIds: addableIds });
  const removeFromPool = () => void mutate({ action: "remove-pool", entryIds: removableIds.map(id => poolByLicense.get(id)?.entryId).filter((id): id is string => Boolean(id)) });
  const setState = () => void mutate({ action: config?.widget?.state === "open" ? "close" : "open" });
  const refreshWalletInventory = () => void mutate({ action: "refresh-pool" });
  const addGroupOverride = () => {
    if (!walletDefaults || groupOverrides.some(override => override.groupId === groupToAdd)) return;
    const draft = createGroupOverrideDraft(groupToAdd, walletDefaults);
    if (!draft) return;
    setGroupOverrides([...groupOverrides, draft]);
    setGroupToAdd("");
  };
  const issuingPaused = config?.maintenance?.issuingPaused === true || config?.maintenance?.passWritesFrozen === true;
  const mutationBlocked = working || refreshRequired || config === null;
  const issuingMutationBlocked = mutationBlocked || issuingPaused;

  const copySnippet = async () => {
    if (!snippet || !navigator.clipboard) return;
    await navigator.clipboard.writeText(snippet);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const reconcile = async (reservationId: string) => {
    const widgetId = activityWidgetId.current;
    if (!config || !widgetId || issuingPaused || working || activityLoading || refreshRequired) return;
    const generation = epoch.current;
    const activityGeneration = ++activityEpoch.current;
    setWorking(true);
    setActivityLoading(false);
    setActivityError(null);
    try {
      await reconcileLicensePass(reservationId);
      const next = await getLicensePassActivity(widgetId);
      if (generation !== epoch.current || activityGeneration !== activityEpoch.current || widgetId !== activityWidgetId.current) return;
      setActivity(next);
      setActivityLoaded(true);
      setActivityNotice("Reconciliation completed and activity was refreshed.");
    } catch (cause) {
      if (generation === epoch.current && activityGeneration === activityEpoch.current) setActivityError(errorText(cause));
    } finally {
      // Activity reads have their own epoch and cannot strand this operation.
      if (generation === epoch.current) setWorking(false);
    }
  };

  const directorySearching = directoryEnabled && Boolean(!directory || directory.loading || directory.data?.coverage.state === "building");
  const directoryUnavailable = directoryEnabled && Boolean(directory?.error && !directory.data);
  const inventoryUnavailable = missing.includes("licenses.inventory") || missing.includes("licenses.list");
  const directoryProgress = directory?.data?.coverage.state === "building"
    ? licenseInventoryProgressLabel({ indexedCount: directory.data.coverage.indexedCount, providerTotal: directory.data.coverage.providerTotal }, { snapshotOnScreen: false })
    : null;
  const activityPanel = showPassEditor && !creating && config?.widget ? (
  <details className="license-pass-activity-disclosure" onToggle={event => {
          if (event.currentTarget.open && !working && !activityLoaded && !activityLoading && activityWidgetId.current) void loadActivity();
        }}>
          <summary className="license-pass-activity-summary">
            <span>Dispenser activity and recovery</span>
            {ambiguous.length > 0 ? <Badge variant="warning">{ambiguous.length} needs review</Badge> : <span className="panel-note">Optional</span>}
          </summary>
          <div className="license-pass-activity-content">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <p className="panel-note">Safe operational history only. Lease codes are never shown in this list.</p>
              <Button size="sm" variant="ghost" onClick={() => void loadActivity()} disabled={working || activityLoading || !activityWidgetId.current}><RefreshCw size={14} aria-hidden="true" className={activityLoading ? "animate-spin" : ""} />Refresh activity</Button>
            </div>
            {activityError && <p className="license-pass-note is-alert mt-3" role="alert">{activityError}</p>}
            {activityNotice && <p className="license-pass-handoff-note mt-3" role="status" aria-live="polite"><Check size={14} aria-hidden="true" />{activityNotice}</p>}
            {activityLoading && !activity && <p className="loading-line mt-3" role="status"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading activity…</p>}
        {config?.adminToolsEnabled && activity?.reservations.map(row => <LicensePassAdminTools key={row.passId} licenseId={row.license.id} alias={row.license.alias} reservationId={row.allocation?.state === "issued" ? row.allocation.reservationId : undefined} defaults={config.terms} onUnauthorized={historyContext?.onUnauthorized} />)}
        {activity && <>{ambiguous.length > 0 && <p className="license-pass-handoff-note mt-3" role="alert"><AlertTriangle size={14} aria-hidden="true" />{ambiguous.length} allocation{ambiguous.length === 1 ? " needs" : "s need"} investigation. Reconciliation performs one read-only provider check and never creates a second lease.</p>}<div className="license-pass-activity-list mt-3" role="list" aria-label="Dispenser activity">{activity.allocations.length ? activity.allocations.map(row => <div className="license-pass-activity-row" role="listitem" key={row.reservationId}><div><strong>{shortId(row.reservationId)}</strong><span>{formatTimestampUtc(row.createdAt)}</span></div><StateBadge state={row.state} /><div className="license-pass-row-fact"><span>Lease end</span><strong>{formatTimestampUtc(row.leaseEndsAt)}</strong></div><div className="license-pass-row-fact"><span>Reason</span><strong>{row.reason ?? "—"}</strong></div>{(row.state === "ambiguous" || row.canReconcile === true) && <Button size="sm" variant="outline" onClick={() => void reconcile(row.reservationId)} disabled={mutationBlocked || activityLoading}>Reconcile</Button>}</div>) : <div className="license-pass-empty" role="listitem">No public requests have been recorded yet.</div>}</div></>}
          </div>
        </details>
  ) : null;

  return <div className="space-y-5">
    {error && <ErrorNotice text={error} />}
    {issuingPaused && <p className="license-pass-note" role="status">License issuance is temporarily paused. You can create and configure a paused pass, manage integration tokens, and pause dispensing. Visitor claims, requests, and go-live stay off until issuance gates are reviewed.</p>}
    {loading && <p className="loading-line" role="status"><LoaderCircle size={16} className="animate-spin" aria-hidden="true" />Loading durable dispenser configuration…</p>}
    {!loading && <>
      {showWalletCreate ? <div className="license-pass-onboarding" aria-label="License Pass onboarding"><DispenserOnboardingStepCreate signedIn={signedIn} working={working} mutationBlocked={mutationBlocked} walletModeEnabled={config?.walletModeEnabled === true} onCreate={createWalletDispenser} /></div> : null}
      {showReturn && preferredDispenser ? <p className="license-pass-return"><button type="button" onClick={() => void load(preferredDispenser.widgetId)}>Return to {preferredDispenser.name}</button></p> : null}
      {showOperator && config?.widget ? <DispenserOperator
        config={config}
        token={oneTimeToken}
        overlapCredential={overlapCredential}
        working={working}
        liveDisabled={(config.widget.state === "open" ? mutationBlocked : issuingMutationBlocked) || !walletOptIn || config.walletModeEnabled !== true || !config.widget.hasToken}
        rotateDisabled={mutationBlocked || !name.trim() || config.walletModeEnabled !== true || !walletOptIn}
        refreshDisabled={issuingMutationBlocked || config.walletModeEnabled !== true || !walletOptIn}
        bindDisabled={mutationBlocked || !bindTokenDraft.trim() || config.walletModeEnabled !== true || !walletOptIn}
        bindToken={bindTokenDraft}
        onBindTokenChange={setBindTokenDraft}
        onPauseOrResume={setState}
        onRotate={issueToken}
        overlapDisabled={mutationBlocked}
        onOverlapAction={updateOverlap}
        onRefreshInventory={refreshWalletInventory}
        onStockExisting={licenseIds => void mutate({ action: "stock-existing", licenseIds, exclusiveStock: true })}
        onRefreshPass={() => void load(config.widget?.widgetId)}
        onBindToken={bindExistingToken}
      /> : null}
      {showOperator && poolNotice ? <p className="license-pass-handoff-note" role="status" aria-live="polite">{poolNotice}</p> : null}
      {showPassEditor && <PassSettingsFrame operator={showOperator} note={advancedNote}>
      <div className="license-pass-pass-bar">
        {showPassPicker ? <label className="license-pass-field" htmlFor="license-pass-select"><span className="ui-label">Your License Passes</span><select id="license-pass-select" className="ui-field" value={creating ? "new" : config?.widget?.widgetId ?? ""} disabled={working} onChange={event => void load(event.target.value)}>
          {!config?.passes?.length && <option value="">No passes created</option>}
          {creating && <option value="new">New pass draft</option>}
          {config?.passes?.map(pass => <option value={pass.widgetId} key={pass.widgetId}>{pass.name} · UNO {pass.unoSharePercentage}% / ULO {pass.uloSharePercentage}% · {pass.state === "open" ? "Live" : "Paused"}</option>)}
        </select></label> : null}
        <Button variant="outline" disabled={mutationBlocked || creating || (config?.passes?.length ?? 0) >= 20} onClick={() => { resetEditor(null); setWalletMode(false); setWalletOptIn(false); setInventoryLimit(1000); setGroupOverrides([]); setCreating(true); }}>New License Pass</Button>
        {!showOperator ? <Button variant="ghost" disabled={working} onClick={() => void load(creating ? undefined : config?.widget?.widgetId)}><RefreshCw size={16} aria-hidden="true" />Refresh pass</Button> : null}
      </div>
      <Card className="license-pass-panel"><CardHeader className="license-pass-panel-header"><div><CardTitle>{creating ? "New License Pass" : "Pass settings"}</CardTitle><p className="panel-note mt-1">Each pass has its own terms, token and exclusive license pool. Save a paused draft, then review its integration settings.</p></div><span className={`license-pass-state${config?.widget?.state === "open" ? " is-live" : ""}`}>{creating ? "Draft" : config?.widget?.state === "open" ? "Live" : config?.widget ? "Paused" : "Not configured"}</span></CardHeader><CardContent>
        {creating && <fieldset className="license-pass-terms">
          <legend className="ui-label">Inventory model</legend>
          <div className="license-pass-term-inputs">
            <label className="license-pass-checkbox" htmlFor="license-pass-mode-manual"><input id="license-pass-mode-manual" type="radio" name="license-pass-inventory-mode" checked={!walletMode} onChange={() => setWalletMode(false)} />Manual pool</label>
            <label className="license-pass-checkbox" htmlFor="license-pass-mode-wallet"><input id="license-pass-mode-wallet" type="radio" name="license-pass-inventory-mode" checked={walletMode} disabled={config?.walletModeEnabled !== true} onChange={() => { setWalletMode(true); setHardLimit(0); setPassExpiry(""); setWalletOptIn(false); }} />Authenticated wallet inventory</label>
          </div>
          <p className="panel-note">Wallet inventory is available only when this deployment has enabled the feature. It uses a fresh, complete inventory for the signed-in wallet and never accepts license IDs from this form.</p>
        </fieldset>}
        {creating && walletMode && <div className="license-pass-optin" role="group" aria-label="Wallet mode opt-in">
          <label className="license-pass-checkbox !p-0" htmlFor="license-pass-wallet-opt-in"><input id="license-pass-wallet-opt-in" type="checkbox" checked={walletOptIn} onChange={event => setWalletOptIn(event.target.checked)} />I explicitly opt this tenant in to the authenticated wallet inventory dispenser.</label>
          <p className="panel-note">The pass is created paused with no expiry by default. Creating or opening it does not allocate a license or create a lease; each valid claim reserves one eligible item.</p>
        </div>}
        {scalableConfigured && <div className="license-pass-optin" role="group" aria-label="Wallet mode opt-in">
          <label className="license-pass-checkbox !p-0" htmlFor="license-pass-wallet-opt-in"><input id="license-pass-wallet-opt-in" type="checkbox" checked={walletOptIn} onChange={event => setWalletOptIn(event.target.checked)} />Explicit tenant opt-in to wallet inventory</label>
          <p className="panel-note">Turning opt-in off closes this pass. It does not remove reserved, issued or ambiguous inventory records.</p>
        </div>}
        {scalableConfigured && config?.walletModeEnabled !== true && <p className="license-pass-note" role="status">Wallet-mode controls are unavailable because this deployment has the scalable feature switch off. The saved pass remains unchanged.</p>}

        <div className="license-pass-config-grid">
          <label className="license-pass-field" htmlFor="license-pass-name"><span className="ui-label">Pass name</span><Input id="license-pass-name" name="dispenser-name" value={name} maxLength={80} onChange={event => setName(event.target.value)} placeholder="Partner license dispenser" /></label>
          <label className="license-pass-field" htmlFor="license-pass-terms"><span className="ui-label">Visitor guidance</span><textarea id="license-pass-terms" name="visitor-guidance" className="ui-field license-pass-textarea" rows={3} maxLength={2000} value={publicTerms} onChange={event => setPublicTerms(event.target.value)} placeholder="One pass per visitor…" /></label>
          {!scalableControls && <div className="license-pass-terms"><div className="license-pass-terms-head"><span className="ui-label">Lease terms written at issuance</span><span className="panel-note">Provider contract</span></div><div className="license-pass-term-inputs">
            <label htmlFor="license-pass-share"><span>ULO share % / UNO {leaseTerms.sharePercentage}%</span><Input id="license-pass-share" name="ulo-share" inputMode="numeric" type="number" min={100 - (config?.termBounds.sharePercentage.max ?? 100)} max={100 - (config?.termBounds.sharePercentage.min ?? 0)} value={100 - leaseTerms.sharePercentage} onChange={event => setLeaseTerms({ ...leaseTerms, sharePercentage: 100 - Number(event.target.value) })} /></label>
            <label htmlFor="license-pass-duration"><span>Duration months</span><Input id="license-pass-duration" name="duration-months" inputMode="numeric" type="number" min={config?.termBounds.durationMonths.min ?? 1} max={config?.termBounds.durationMonths.max ?? 12} value={leaseTerms.durationMonths} onChange={event => setLeaseTerms({ ...leaseTerms, durationMonths: Number(event.target.value) })} /></label>
            <label htmlFor="license-pass-uptime"><span>Minimum uptime %</span><Input id="license-pass-uptime" name="minimum-uptime" inputMode="numeric" type="number" min={config?.termBounds.minUptimePercentage.min ?? 0} max={config?.termBounds.minUptimePercentage.max ?? 100} value={leaseTerms.minUptimePercentage} onChange={event => setLeaseTerms({ ...leaseTerms, minUptimePercentage: Number(event.target.value) })} /></label>
            <label className="license-pass-checkbox" htmlFor="license-pass-marketplace"><input id="license-pass-marketplace" name="marketplace-visible" type="checkbox" checked={leaseTerms.marketplaceOn} onChange={event => setLeaseTerms({ ...leaseTerms, marketplaceOn: event.target.checked })} />Marketplace visible</label>
          </div><p className="panel-note">UNO {leaseTerms.sharePercentage}% / ULO {100 - leaseTerms.sharePercentage}%. The provider stores UNO share; marketplace visibility requires UNO at least 50%. Edits apply to future reservations; existing issued leases keep their terms.</p></div>}
          {scalableControls && <div className="license-pass-terms"><div className="license-pass-terms-head"><span className="ui-label">Authenticated wallet defaults</span><span className="panel-note">Base terms</span></div>
            {walletDefaults ? <dl className="license-pass-terms-list"><div><dt>UNO / ULO split</dt><dd>{walletDefaults.sharePercentage}% / {100 - walletDefaults.sharePercentage}%</dd></div><div><dt>Duration</dt><dd>{walletDefaults.durationMonths} months</dd></div><div><dt>Minimum uptime</dt><dd>{walletDefaults.minUptimePercentage}%</dd></div><div><dt>Marketplace</dt><dd>{walletDefaults.marketplaceOn ? "Visible" : "Hidden"}</dd></div></dl> : <p className="license-pass-note" role="status">Wallet defaults are not currently available. Refresh the owner data before saving wallet-mode settings.</p>}
            {config?.walletOptions?.defaults && config?.widget?.scalableMode && <p className="panel-note">These values are read from the signed-in wallet settings. New claims inherit them unless a selected same-wallet group override applies.</p>}
          </div>}
          <details className="license-pass-advanced-disclosure">
            <summary className="license-pass-advanced-summary"><span>Advanced</span><span className="panel-note">Origins, groups, inventory, and ready lease pool</span></summary>
            <div className="license-pass-advanced-content">
          <label className="license-pass-field" htmlFor="license-pass-origins"><span className="ui-label">Allowed site origins (optional)</span><textarea id="license-pass-origins" className="ui-field license-pass-textarea" rows={3} value={allowedOrigins} onChange={event => setAllowedOrigins(event.target.value)} placeholder="https://partner.example" /><span className="panel-note">One exact HTTPS origin per line. Leave empty to skip browser origin checks.</span></label>
          {scalableControls && <>
            <label className="license-pass-field" htmlFor="license-pass-inventory-limit"><span className="ui-label">Current inventory ceiling</span><Input id="license-pass-inventory-limit" type="number" min={1} max={1000} step={1} value={inventoryLimit} onChange={event => setInventoryLimit(Number(event.target.value))} /><span className="panel-note">Selects up to this many currently eligible wallet-owned licenses. It is not a lifetime issuance cap; new eligible inventory can refill the pool.</span></label>
            {config?.existingCodesOnly ? <p className="panel-note">Only verified existing codes are delivered. Use More → Stock existing codes to prepare inventory. Codes and lease terms are preserved; visitors do not create new leases.</p> : <label className="license-pass-field" htmlFor="license-pass-ready-lease-limit"><span className="ui-label">Ready lease pool</span><Input id="license-pass-ready-lease-limit" type="number" min={0} max={1000} step={1} value={readyLeaseLimit} onChange={event => setReadyLeaseLimit(Number(event.target.value))} /><span className="panel-note">How many lease codes to keep ready for this pass. Default 1000. The provider starts the one-year term when the code is created, so a visitor receives the time left on that code. Set 0 to create a code only when someone asks.</span></label>}
            <div className="license-pass-terms"><div className="license-pass-terms-head"><span className="ui-label">Same-wallet group overrides</span><span className="panel-note">Optional</span></div>
              {groupOverrides.map((override, index) => {
                const selectedGroup = walletGroups.find(group => group.groupId === override.groupId);
                return <div className="license-pass-terms" key={override.groupId}>
                  <div className="license-pass-terms-head"><label className="license-pass-field" htmlFor={`wallet-group-${index}`}><span className="ui-label">Owned group</span><select id={`wallet-group-${index}`} className="ui-field" value={override.groupId} onChange={event => setGroupOverrides(groupOverrides.map((row, rowIndex) => rowIndex === index ? { ...row, groupId: event.target.value } : row))}>
                    {!selectedGroup && <option value={override.groupId}>{`Unavailable group (${shortId(override.groupId)})`}</option>}
                    {walletGroups.map(group => <option value={group.groupId} key={group.groupId}>{group.name} · {group.licenseCount} licenses</option>)}
                  </select></label><Button type="button" size="sm" variant="ghost" onClick={() => setGroupOverrides(groupOverrides.filter((_, rowIndex) => rowIndex !== index))}>Remove override</Button></div>
                  <div className="license-pass-term-inputs">
                    <label htmlFor={`wallet-group-${index}-uno`}><span>UNO share %</span><Input id={`wallet-group-${index}-uno`} type="number" min={config?.termBounds.sharePercentage.min ?? 0} max={config?.termBounds.sharePercentage.max ?? 100} value={override.sharePercentage} onChange={event => setGroupOverrides(groupOverrides.map((row, rowIndex) => rowIndex === index ? { ...row, sharePercentage: Number(event.target.value) } : row))} /></label>
                    <label htmlFor={`wallet-group-${index}-duration`}><span>Duration months</span><Input id={`wallet-group-${index}-duration`} type="number" min={config?.termBounds.durationMonths.min ?? 1} max={config?.termBounds.durationMonths.max ?? 12} value={override.durationMonths} onChange={event => setGroupOverrides(groupOverrides.map((row, rowIndex) => rowIndex === index ? { ...row, durationMonths: Number(event.target.value) } : row))} /></label>
                    <label htmlFor={`wallet-group-${index}-uptime`}><span>Minimum uptime %</span><Input id={`wallet-group-${index}-uptime`} type="number" min={config?.termBounds.minUptimePercentage.min ?? 0} max={config?.termBounds.minUptimePercentage.max ?? 100} value={override.minUptimePercentage} onChange={event => setGroupOverrides(groupOverrides.map((row, rowIndex) => rowIndex === index ? { ...row, minUptimePercentage: Number(event.target.value) } : row))} /></label>
                    <label className="license-pass-checkbox" htmlFor={`wallet-group-${index}-marketplace`}><input id={`wallet-group-${index}-marketplace`} type="checkbox" checked={override.marketplaceOn} onChange={event => setGroupOverrides(groupOverrides.map((row, rowIndex) => rowIndex === index ? { ...row, marketplaceOn: event.target.checked } : row))} />Marketplace visible</label>
                  </div>
                  <p className="panel-note">{selectedGroup ? `${selectedGroup.licenseCount} current wallet licenses are in this group.` : "This group is not in the latest authenticated group list. Remove or replace it before saving."}</p>
                </div>;
              })}
              <div className="license-pass-config-actions">
                <label className="license-pass-field" htmlFor="wallet-group-add"><span className="ui-label">Add a wallet-owned group</span><select id="wallet-group-add" className="ui-field" value={groupToAdd} onChange={event => setGroupToAdd(event.target.value)} disabled={!config?.walletOptions?.available}>
                  <option value="">Select a group</option>{walletGroups.filter(group => !groupOverrides.some(override => override.groupId === group.groupId)).map(group => <option value={group.groupId} key={group.groupId}>{group.name} · {group.licenseCount} licenses</option>)}
                </select></label>
                <Button type="button" size="sm" variant="outline" onClick={addGroupOverride} disabled={!groupToAdd || !walletDefaults}>Add group override</Button>
              </div>
              {!config?.walletOptions?.available && <p className="license-pass-note" role="status">Current wallet group choices and defaults are unavailable. Group overrides cannot be added until the authenticated read succeeds.</p>}
            </div>
          </>}
          {!scalableControls && <label className="license-pass-field" htmlFor="license-pass-limit"><span className="ui-label">Lifetime hard issuance limit</span><Input id="license-pass-limit" type="number" min={0} max={10000} step={1} value={hardLimit} onChange={event => setHardLimit(Number(event.target.value))} /><span className="panel-note">{config?.admissions ?? 0} claims admitted. Every admitted claim counts, including expired or uncertain attempts. Zero blocks new claims.</span></label>}
            </div>
          </details>
          <label className="license-pass-field" htmlFor="license-pass-expiry"><span className="ui-label">Stop new requests at (UTC, optional)</span><Input id="license-pass-expiry" type="datetime-local" value={passExpiry} onChange={event => setPassExpiry(event.target.value)} /><span className="panel-note">Wallet-mode passes have no expiry by default. Pausing or expiring a pass does not expire or revoke issued provider codes.</span></label>
        </div>
        <div className="license-pass-config-actions">
          <Button onClick={saveConfig} disabled={mutationBlocked || !name.trim() || !publicTerms.trim() || (scalableControls && (config?.walletModeEnabled !== true || !config?.walletOptions?.available || !walletOptIn))}>{working ? <LoaderCircle size={16} className="animate-spin" aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}{creating || !config?.widget ? scalableControls ? "Create paused wallet pass" : "Create paused pass" : scalableControls ? "Save wallet configuration" : "Save configuration"}</Button>
          {!showOperator && <Button variant="outline" onClick={issueToken} disabled={mutationBlocked || creating || !config?.widget || !name.trim() || (scalableControls && (config?.walletModeEnabled !== true || !walletOptIn))}>{config?.widget?.hasToken ? "Rotate integration token" : "Create integration token"}</Button>}
          {!showOperator && !creating && config?.widget && <DispenserOverlapActions widget={config.widget} disabled={mutationBlocked || working} onAction={updateOverlap} />}
          {!showOperator && !creating && config?.widget && scalableControls && <label className="license-pass-field license-pass-bind-token" htmlFor="license-pass-bind-token-settings"><span className="ui-label">Saved integration token</span><Input id="license-pass-bind-token-settings" name="integration-token-bind-settings" type="password" autoComplete="off" spellCheck={false} value={bindTokenDraft} onChange={event => setBindTokenDraft(event.target.value)} placeholder="Paste a saved token" /><Button variant="outline" type="button" onClick={bindExistingToken} disabled={mutationBlocked || !bindTokenDraft.trim() || config?.walletModeEnabled !== true || !walletOptIn}>Bind token</Button></label>}
          {!showOperator && !creating && config?.widget && <Button variant="outline" onClick={setState} disabled={(config.widget.state === "open" ? mutationBlocked : issuingMutationBlocked) || (scalableControls && (!walletOptIn || config?.walletModeEnabled !== true))}>{config.widget.state === "open" ? "Pause pass" : "Resume pass"}</Button>}
          {!showOperator && !creating && config?.widget && scalableControls && <Button variant="outline" onClick={refreshWalletInventory} disabled={issuingMutationBlocked || config?.walletModeEnabled !== true || !walletOptIn}><RefreshCw size={16} aria-hidden="true" />Refresh wallet inventory</Button>}
          <Button variant="outline" disabled={working} onClick={() => resetEditor(config)}>Cancel edits</Button>
        </div>
        {config?.writeGate && !config.writeGate.enabled && <p className="license-pass-note license-pass-gate-note" role="status">Pool membership and settings save durably. Issuing remains disabled until the provider write gate, deployment switches and one-owner pilot are reviewed. A valid owner session is still required; unattended refresh is an activation blocker.</p>}
        {!showOperator && overlapCredential && <DispenserOverlapCredential credential={overlapCredential} />}
        {!showOperator && oneTimeToken && <div className="license-pass-token-callout" role="status"><div><strong>Copy this integration token now</strong><p className="panel-note">It is shown once. This browser integration token is visible to visitors. Keep it out of analytics. It authorizes only this pass; domain checks are an additional restriction.</p><code>{oneTimeToken}</code></div></div>}
        {!showOperator && (snippet ? <div className="license-pass-snippet"><div><strong>Website embed</strong><p className="panel-note">Paste this where the dispenser should appear. A visitor requests a lease code and the code is shown in the frame.</p></div><Button variant="outline" onClick={copySnippet}><Clipboard size={16} aria-hidden="true" />{copied ? "Copied" : "Copy snippet"}</Button><pre>{snippet}</pre></div> : config?.widget?.hasToken && <p className="panel-note license-pass-snippet-note" role="status">The integration snippet is hidden after the token was issued. Rotate the integration token to generate a replacement snippet.</p>)}
      </CardContent></Card>
      {showOperator ? activityPanel : null}
      </PassSettingsFrame>}

      {showPassEditor && !showOperator && scalableControls && creating && <Card className="license-pass-inventory-panel"><CardHeader><CardTitle>Current wallet inventory</CardTitle></CardHeader><CardContent>
        <p className="panel-note">The first complete fresh wallet snapshot is read during the paused save. No pool admission, provider allocation, or lease creation occurs until a valid public claim.</p>
        {!config?.walletOptions?.available && <p className="license-pass-note mt-3" role="status">Wallet groups and current defaults are unavailable from the authenticated read. Refresh owner data before adding group overrides.</p>}
      </CardContent></Card>}
      {showPassEditor && !showOperator && scalableControls && !creating && <Card className="license-pass-inventory-panel"><CardHeader className="license-pass-panel-header"><div><CardTitle>Dynamic wallet inventory</CardTitle><p className="panel-note mt-1">The service selects at most {inventoryStatus?.limit ?? inventoryLimit} currently eligible licenses owned by the authenticated wallet. It does not use a lifetime claim limit. Reserved, issued and ambiguous rows remain locked during refresh.</p></div><Button size="sm" variant="outline" onClick={refreshWalletInventory} disabled={issuingMutationBlocked || config?.walletModeEnabled !== true || !walletOptIn}><RefreshCw size={14} aria-hidden="true" />Refresh inventory</Button></CardHeader><CardContent>
        <div className="license-pass-config-actions"><Badge variant={inventoryStatus?.ready ? "success" : "warning"}>{inventoryStatus?.ready ? "Up to date" : "Not loaded"}</Badge><span className="panel-note">{inventoryStatus?.ready ? `${inventoryStatus.availableCount.toLocaleString()} currently available of a ${inventoryStatus.limit.toLocaleString()} item ceiling` : "No current inventory is advertised until a complete fresh wallet read succeeds."}</span></div>
        <div className="license-pass-config-actions"><span className="panel-note">Available {config?.pool.available ?? 0} · Reserved {config?.pool.reserved ?? 0} · Issued {config?.pool.assigned ?? 0} · Locked/disabled {config?.pool.disabled ?? 0}</span>{inventoryStatus?.refreshedAt && <span className="panel-note">Last snapshot: {formatTimestampUtc(inventoryStatus.refreshedAt)}</span>}</div>
        {poolNotice && <p className="license-pass-handoff-note" role="status" aria-live="polite"><Check size={14} aria-hidden="true" />{poolNotice}</p>}
        {!config?.walletOptions?.available && <p className="license-pass-note" role="status">Current wallet group list and live defaults are unavailable. New override selections stay disabled until the authenticated read succeeds.</p>}
      </CardContent></Card>}
      {showPassEditor && !scalableControls && <Card className="license-pass-inventory-panel"><CardHeader className="license-pass-panel-header"><div><CardTitle>Pool inventory</CardTitle><p className="panel-note mt-1">Pools are exclusive. A license already in another pass is rejected. Removing an available license releases its pool membership. Reserved, issued and uncertain licenses remain locked. Eligibility is rechecked immediately before issuance.</p></div><div className="license-pass-pool-actions"><Button size="sm" onClick={addToPool} disabled={issuingMutationBlocked || creating || !config?.widget || handoffNeedsSnapshot || addableIds.length === 0}>Add selected to pool</Button><Button size="sm" variant="outline" onClick={removeFromPool} disabled={issuingMutationBlocked || removableIds.length === 0}>Remove selected</Button></div></CardHeader><CardContent>
        {Boolean(handoff?.licenseIds.length) && !resolution.accountScoped && <p role="alert" className="license-pass-note is-alert">These selected licenses came from a different account and were dropped. Select licenses from this account instead.</p>}
        {handoffNeedsSnapshot && <p role="status" className="license-pass-note">The complete account inventory is still being built, so these selections have not been rechecked. Search the provider directory below; no pool change is made until the snapshot is complete.</p>}
        {Boolean(handoff?.licenseIds.length) && resolution.accountScoped && !handoffNeedsSnapshot && <p role="status" className="license-pass-handoff-note"><Check size={14} aria-hidden="true" />{resolution.readyCount} of {resolution.selections.length} selected from Licenses are eligible. Their rows are selected below.</p>}
        {!config?.widget && selected.length > 0 && <p role="status" className="panel-note">Save the dispenser configuration before adding selected licenses to the pool.</p>}
        <div className="license-pass-filter-row"><label className="license-pass-search" htmlFor="license-pass-search"><span className="sr-only">Search pool inventory</span><Input id="license-pass-search" name="pool-search" aria-label="Search pool inventory" type="search" autoComplete="off" value={query} onChange={event => { setQuery(event.target.value); setDirectoryPage(1); }} placeholder="Search by alias or license ID…" /></label><span className="panel-note">{snapshotAvailable ? `${filtered.length.toLocaleString()} of ${inventory.length.toLocaleString()} loaded` : directorySearching ? "Preparing search…" : query.trim() ? `${filtered.length.toLocaleString()} of ${directory?.data?.pagination.totalCount?.toLocaleString() ?? "—"} directory matches` : "Search the provider directory to inspect licenses"} · {eligibleCount.toLocaleString()} eligible now · {snapshotAvailable ? "complete snapshot" : `inventory ${phase}`}</span></div>
        {missing.length > 0 && <p className="license-pass-note" role="status">Some provider sources are unavailable. Unknown lease/bind state stays non-allocatable until a fresh read completes.</p>}
        {inventoryUnavailable && !snapshotAvailable && !directoryEnabled && <p className="license-pass-note" role="status">The account inventory is unavailable right now. Search the provider directory while it rebuilds.</p>}
        {directoryProgress && <p role="status" className="loading-line">{directoryProgress}</p>}
        {directoryUnavailable && <p role="alert" className="license-pass-note is-alert">Directory search is unavailable right now. Refresh the complete inventory to search the whole account instead.</p>}
        {poolNotice && <p className="license-pass-handoff-note" role="status" aria-live="polite"><Check size={14} aria-hidden="true" />{poolNotice}</p>}
        <div className="license-pass-selection-summary" aria-live="polite"><strong>{selected.length.toLocaleString()} selected</strong><span className="panel-note">{addableIds.length.toLocaleString()} to add · {removableIds.length.toLocaleString()} to remove{blockedAddCount > 0 ? ` · ${blockedAddCount.toLocaleString()} blocked` : ""}</span><Button size="sm" variant="ghost" onClick={() => { setSelectedIds(new Set()); onSelectionChange?.([]); }} disabled={working || selected.length === 0}>Clear selection</Button></div>
        <div className="license-pass-inventory-list" role="list" aria-label="Dispenser pool inventory">{directorySearching ? <div className="license-pass-empty" role="listitem">Searching the provider directory…</div> : directoryUnavailable ? <div className="license-pass-empty" role="listitem">Search is unavailable. Refresh the complete inventory to try again.</div> : ordered.length || missingHandoffSelections.length ? <>{missingHandoffSelections.map(selection => <HandoffRow key={selection.id} id={selection.id} license={selection.license} eligibility={selection.eligibility} onRemove={() => removeHandoff(selection.id)} />)}{ordered.slice(0, 10000).map(license => { const entry = poolByLicense.get(license.id); return <PoolRow key={license.id} license={license} configured={Boolean(entry)} selected={selectedIds.has(license.id)} allocatable={Boolean(entry?.allocatable)} state={entry?.state} onToggle={() => togglePool(license.id)} />; })}</> : <div className="license-pass-empty" role="listitem">{query ? "No licenses match this search." : snapshotAvailable ? "No licenses returned in the complete account snapshot." : "Search the provider directory to inspect a license before configuring the pool."}</div>}</div>
        {!snapshotAvailable && directoryEnabled ? <LicenseDirectoryPagination label="Pool inventory search" info={directory?.data?.pagination} loading={Boolean(directory?.loading)} onChange={setDirectoryPage} /> : null}
      </CardContent></Card>}

      {!showOperator ? activityPanel : null}
    </>}
  </div>;
}
