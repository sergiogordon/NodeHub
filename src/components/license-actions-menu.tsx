import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Ban, FolderPlus, KeyRound, Radar, Settings2, Tag } from "lucide-react";

/**
 * The operator-facing license action surface.
 *
 * Two shapes share one action model: the selection toolbar above the inventory
 * table and the context menu a row opens on right-click, Shift+F10, or the
 * context-menu key. Both render the same items with the same availability
 * decision, so a row and a selection cannot disagree about what an action does
 * or whether it is allowed.
 *
 * Availability is derived from provider-reported facts only. `undefined` and
 * `null` both mean "the provider did not report this", which is never treated
 * as permission to act: a license whose lease state is unreported is gated with
 * a reason that says so instead of being silently offered a lease write.
 */

export type LicenseActionId = "settings" | "alias" | "group" | "evaluate" | "create" | "revoke";

/** The provider-reported facts one availability decision reads. */
export type LicenseActionFacts = {
  id: string;
  alias?: string | null;
  isLeased?: boolean | null;
  isBound?: boolean | null;
  flagged?: boolean | null;
  inTransit?: boolean | null;
};

export type LicenseActionItem = {
  id: LicenseActionId;
  /** Plain action name, without a count. */
  label: string;
  /** One-line description of what the action does. */
  detail: string;
  /** Rows in scope this action applies to, or null when it applies to every row. */
  count: number | null;
  enabled: boolean;
  /** Why the action is unavailable. Every gated item carries one. */
  reason: string | null;
  destructive: boolean;
};

/**
 * The bounded command behind each action. An action with no adapter is gated
 * even when the row would otherwise allow it, because a menu entry that cannot
 * reach a reviewed command is a promise the console cannot keep.
 */
export type LicenseActionAdapter = {
  /** Module that owns the bounded command. */
  owner: string;
  /** Read-only commands need no write gate. */
  readOnly: boolean;
  /** The provider write behind the command is live-accepted. */
  liveAccepted: boolean;
};

export const LICENSE_ACTION_ADAPTERS: Readonly<Partial<Record<LicenseActionId, LicenseActionAdapter>>> = Object.freeze({
  alias: Object.freeze({ owner: "src/lib/license-alias.ts", readOnly: false, liveAccepted: false }),
  settings: Object.freeze({ owner: "src/lib/lease-actions.ts", readOnly: false, liveAccepted: false }),
  revoke: Object.freeze({ owner: "src/lib/lease-actions.ts", readOnly: false, liveAccepted: false }),
  group: Object.freeze({ owner: "src/lib/license-groups.ts", readOnly: false, liveAccepted: false }),
  evaluate: Object.freeze({ owner: "src/lib/license-evaluate.ts", readOnly: true, liveAccepted: true }),
  // No reviewed create-lease command ships in this build: `licenses.create-lease`
  // is still a source-observed route with no NodeHub adapter, so the item stays
  // gated rather than offering a write the console cannot verify.
});

export const LICENSE_ACTION_ORDER: readonly LicenseActionId[] = Object.freeze(["settings", "alias", "group", "evaluate", "create", "revoke"]);

const ACTION_META: Readonly<Record<LicenseActionId, { label: string; detail: string; destructive: boolean }>> = Object.freeze({
  settings: { label: "Edit settings", detail: "Review future lease defaults and marketplace visibility.", destructive: false },
  alias: { label: "Set alias", detail: "Rename this license for the operator view and Unetwork.", destructive: false },
  group: { label: "Add to group", detail: "File this license under a provider group.", destructive: false },
  evaluate: { label: "Evaluate holders", detail: "Read the holder address and whether it is on a proxy.", destructive: false },
  create: { label: "Create leases", detail: "Start a lease for unleased, unbound licenses.", destructive: false },
  revoke: { label: "Revoke leases", detail: "End the active lease so the license returns to the pool.", destructive: true },
});

const ICONS: Readonly<Record<LicenseActionId, typeof Tag>> = Object.freeze({ settings: Settings2, alias: Tag, group: FolderPlus, evaluate: Radar, create: KeyRound, revoke: Ban });

export function licenseActionIcon(id: LicenseActionId) {
  return ICONS[id];
}

/** U-Dash's Evaluate rule: only a license that is both leased and bound. */
export function isEvaluateEligible(facts: LicenseActionFacts) {
  return facts.isLeased === true && facts.isBound === true;
}

/** U-Dash's Create rule: unleased, unbound, and neither flagged nor in transit. */
export function isCreateEligible(facts: LicenseActionFacts) {
  return facts.isLeased === false && facts.isBound === false && facts.flagged !== true && facts.inTransit !== true;
}

/** U-Dash's Revoke rule: any license the provider reports as leased. */
export function isRevokeEligible(facts: LicenseActionFacts) {
  return facts.isLeased === true;
}

export function licenseActionFacts(license: LicenseActionFacts): LicenseActionFacts {
  return { id: license.id, alias: license.alias ?? null, isLeased: license.isLeased ?? null, isBound: license.isBound ?? null, flagged: license.flagged ?? null, inTransit: license.inTransit ?? null };
}

function evaluateReason(facts: LicenseActionFacts, single: boolean) {
  if (!single) return "No selected license is both leased and bound to a device.";
  if (facts.isLeased === false) return "This license has no active lease.";
  if (facts.isBound === false) return "This license is not bound to a device.";
  return "The provider did not report this license as leased and bound.";
}

function createReason(facts: LicenseActionFacts, single: boolean) {
  if (!single) return "No selected license is unleased, unbound, and free of flags.";
  if (facts.flagged === true) return "A flagged license cannot start a new lease.";
  if (facts.inTransit === true) return "A license in transit cannot start a new lease.";
  if (facts.isLeased === true) return "This license already has an active lease.";
  if (facts.isBound === true) return "This license is bound to a device, so it cannot start a new lease.";
  return "The provider did not report this license as unleased and unbound.";
}

function revokeReason(facts: LicenseActionFacts, single: boolean) {
  if (!single) return "No selected license has an active lease.";
  if (facts.isLeased === false) return "This license has no active lease.";
  return "The provider did not report an active lease for this license.";
}

/**
 * The one availability decision both menu shapes render. `count` is the number
 * of rows in scope the action applies to, so a selection label can read
 * "Evaluate 4" while only four of seven selected rows are eligible.
 */
export function licenseActionItems(rows: readonly LicenseActionFacts[]): LicenseActionItem[] {
  const single = rows.length === 1;
  const empty = rows.length === 0;
  const evaluateCount = rows.filter(isEvaluateEligible).length;
  const createCount = rows.filter(isCreateEligible).length;
  const revokeCount = rows.filter(isRevokeEligible).length;
  const only = rows[0];

  return LICENSE_ACTION_ORDER.map(id => {
    const meta = ACTION_META[id];
    const adapter = LICENSE_ACTION_ADAPTERS[id];
    let count: number | null = null;
    let available = true;
    let reason: string | null = null;

    if (empty) {
      available = false;
      reason = "Select at least one license to use this action.";
    } else if (id === "evaluate") {
      count = evaluateCount;
      available = evaluateCount > 0;
      reason = available ? null : evaluateReason(only!, single);
    } else if (id === "create") {
      count = createCount;
      available = createCount > 0;
      reason = available ? null : createReason(only!, single);
    } else if (id === "revoke") {
      count = revokeCount;
      available = revokeCount > 0;
      reason = available ? null : revokeReason(only!, single);
    }

    // A row-state pass is not permission to offer an action with no reviewed
    // command behind it, so the adapter gate is reported separately from the
    // eligibility gate and the operator can see which one stopped them.
    const enabled = available && adapter != null;
    if (available && !adapter) reason = `No reviewed ${meta.label.toLowerCase()} command ships in this build.`;

    return { id, label: meta.label, detail: meta.detail, count, enabled, reason, destructive: meta.destructive } satisfies LicenseActionItem;
  });
}

/** The toolbar shows counts so a partially eligible selection stays legible. */
export function licenseActionLabel(item: LicenseActionItem, scope: "single" | "selection") {
  if (scope === "single" || item.count == null) return item.label;
  if (item.id === "evaluate") return `Evaluate ${item.count}`;
  if (item.id === "create") return `Create ${item.count} ${item.count === 1 ? "lease" : "leases"}`;
  if (item.id === "revoke") return `Revoke ${item.count} ${item.count === 1 ? "lease" : "leases"}`;
  return item.label;
}

/**
 * The horizontal selection variant. Every action renders inline, matching the
 * operator console's flat chrome, and the row wraps at narrow widths so a
 * 375px viewport keeps each control reachable without horizontal scrolling.
 */
export function LicenseActionsToolbar({ items, busy = false, onSelect }: { items: readonly LicenseActionItem[]; busy?: boolean; onSelect: (id: LicenseActionId) => void }) {
  return <div className="license-action-toolbar" role="group" aria-label="Selected license actions">
    {items.map(item => {
      const Icon = licenseActionIcon(item.id);
      const label = licenseActionLabel(item, "selection");
      return <button key={item.id} type="button" className={`license-action-toolbar-item${item.destructive ? " is-destructive" : ""}`} disabled={!item.enabled || busy} title={item.reason ?? item.detail} aria-label={item.enabled ? `${label}. ${item.detail}` : `${label} unavailable. ${item.reason ?? item.detail}`} onClick={() => onSelect(item.id)}>
        <Icon size={14} aria-hidden="true" />{label}
      </button>;
    })}
  </div>;
}

export type LicenseMenuPosition = { x: number; y: number };

/**
 * The per-row variant. It is a real `role="menu"` with roving focus: arrows move
 * between items, Home/End jump, Escape closes, and closing returns focus to the
 * control that opened it. An outside press, a resize, or a scroll dismisses it.
 */
export function LicenseActionsContextMenu({ items, position, label, returnFocusTo, onSelect, onClose }: { items: readonly LicenseActionItem[]; position: LicenseMenuPosition; label: string; returnFocusTo?: HTMLElement | null; onSelect: (id: LicenseActionId) => void; onClose: () => void }) {
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [point, setPoint] = useState(position);
  const enabledIndexes = items.reduce<number[]>((indexes, item, index) => { if (item.enabled) indexes.push(index); return indexes; }, []);
  const [activeIndex, setActiveIndex] = useState(() => enabledIndexes[0] ?? -1);

  const restoreFocus = useCallback(() => {
    const target = returnFocusTo;
    if (target && typeof target.focus === "function" && target.isConnected) target.focus({ preventScroll: true });
  }, [returnFocusTo]);

  // Clamp inside the viewport so a row near the right or bottom edge still opens
  // a fully visible menu, on desktop and on a 375px phone alike.
  useEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const margin = 8;
    const maxX = Math.max(margin, window.innerWidth - rect.width - margin);
    const maxY = Math.max(margin, window.innerHeight - rect.height - margin);
    setPoint({ x: Math.min(Math.max(margin, position.x), maxX), y: Math.min(Math.max(margin, position.y), maxY) });
  }, [position.x, position.y]);

  useEffect(() => {
    if (activeIndex >= 0) itemRefs.current[activeIndex]?.focus({ preventScroll: true });
  }, [activeIndex]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => { if (!menuRef.current?.contains(event.target as Node)) onClose(); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === "Escape") { event.stopPropagation(); onClose(); } };
    const onViewport = () => onClose();
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onViewport);
    window.addEventListener("scroll", onViewport, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onViewport);
      window.removeEventListener("scroll", onViewport, true);
      restoreFocus();
    };
  }, [onClose, restoreFocus]);

  const move = (delta: number) => {
    if (!enabledIndexes.length) return;
    const current = enabledIndexes.indexOf(activeIndex);
    const next = current === -1 ? (delta > 0 ? 0 : enabledIndexes.length - 1) : (current + delta + enabledIndexes.length) % enabledIndexes.length;
    setActiveIndex(enabledIndexes[next]);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") { event.preventDefault(); move(1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); move(-1); }
    else if (event.key === "Home") { event.preventDefault(); if (enabledIndexes.length) setActiveIndex(enabledIndexes[0]); }
    else if (event.key === "End") { event.preventDefault(); if (enabledIndexes.length) setActiveIndex(enabledIndexes[enabledIndexes.length - 1]); }
    else if (event.key === "Tab") { event.preventDefault(); onClose(); }
  };

  return <div ref={menuRef} className="license-action-menu" role="menu" aria-label={label} style={{ left: point.x, top: point.y }} data-testid="license-action-menu" onKeyDown={onKeyDown}>
    {items.map((item, index) => {
      const Icon = licenseActionIcon(item.id);
      return <button key={item.id} ref={element => { itemRefs.current[index] = element; }} type="button" role="menuitem" tabIndex={index === activeIndex ? 0 : -1} className={`license-action-menu-item${item.destructive ? " is-destructive" : ""}`} disabled={!item.enabled} title={item.reason ?? item.detail} aria-label={item.enabled ? `${item.label}. ${item.detail}` : `${item.label} unavailable. ${item.reason ?? item.detail}`} onMouseEnter={() => { if (item.enabled) setActiveIndex(index); }} onClick={() => { onSelect(item.id); }}>
        <Icon size={15} aria-hidden="true" />
        <span className="license-action-menu-copy"><span className="license-action-menu-label">{item.label}</span><span className="license-action-menu-detail">{item.enabled ? item.detail : item.reason ?? item.detail}</span></span>
      </button>;
    })}
  </div>;
}

/**
 * Positions the row menu. A pointer gesture supplies its own coordinates; a
 * keyboard gesture supplies none, so the menu anchors to the element that
 * opened it.
 */
export function licenseMenuPositionFromEvent(event: { clientX?: number; clientY?: number }, fallback: HTMLElement | null): LicenseMenuPosition {
  const x = typeof event.clientX === "number" ? event.clientX : 0;
  const y = typeof event.clientY === "number" ? event.clientY : 0;
  if (x !== 0 || y !== 0) return { x, y };
  const rect = fallback?.getBoundingClientRect();
  if (!rect) return { x: 0, y: 0 };
  return { x: rect.left + Math.min(rect.width, 24), y: rect.top + Math.min(rect.height, 24) };
}

/** True for the keyboard gestures that must open a row menu. */
export function isContextMenuKey(event: { key: string; shiftKey?: boolean }) {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey === true);
}

/** The inline status line the inventory shows after an action is dispatched. */
export function LicenseActionNotice({ tone, children }: { tone: "status" | "alert"; children: string }) {
  return <p role={tone} className="state-callout mb-3 p-3 text-sm">{children}</p>;
}
