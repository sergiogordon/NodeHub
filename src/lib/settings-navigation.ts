import { useEffect, useId } from "react";

export const SETTINGS_SECTIONS = [
  { id: "general", label: "General", description: "Make NodeHub feel like yours." },
  { id: "account", label: "Account and Plan", description: "Your membership, usage and account." },
  { id: "lease-preferences", label: "Lease Preferences", description: "Defaults for your next lease." },
  { id: "suggested-replies", label: "Suggested Replies", description: "AI drafts, with your review at every step." },
  { id: "support-knowledge", label: "Support Knowledge", description: "Private guidance for your support replies." },
  { id: "scheduled-automation", label: "Scheduled Automation", description: "Scheduled checks and their results." },
] as const;
export type SettingsSection = typeof SETTINGS_SECTIONS[number]["id"];

export function settingsSectionFromHash(hash: string): SettingsSection | null {
  const route = hash.split("?")[0];
  if (route === "#/settings" || route === "#/settings/") return "general";
  return SETTINGS_SECTIONS.find(section => route === `#/settings/${section.id}`)?.id ?? null;
}

const dirtyEditors = new Set<string>();
const pendingEditors = new Set<string>();
export function useSettingsDirty(dirty: boolean, pending = false) {
  const id = useId();
  useEffect(() => {
    if (dirty) dirtyEditors.add(id); else dirtyEditors.delete(id);
    if (pending) pendingEditors.add(id); else pendingEditors.delete(id);
    return () => { dirtyEditors.delete(id); pendingEditors.delete(id); };
  }, [dirty, pending, id]);
}

/** Keep the original history entry when a back/forward traversal is declined. */
export function installSettingsNavigationGuard() {
  const stateKey = "nodehubSettingsHistory";
  let index = typeof history.state?.[stateKey] === "number" ? history.state[stateKey] : 0;
  let acceptedUrl = location.href;
  let approvedUrl = "";
  let restoring = false;
  const stamp = () => history.replaceState({ ...history.state, [stateKey]: index }, "", location.href);
  stamp();
  const canLeave = () => {
    if (pendingEditors.size) { window.alert("A settings request is in progress. Wait for it to finish before leaving this page."); return false; }
    return !dirtyEditors.size || window.confirm("Leave this page? Unsaved edits will be discarded.");
  };
  const click = (event: MouseEvent) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element)?.closest<HTMLAnchorElement>("a[href]");
    if (!link || link.target || link.hasAttribute("download")) return;
    const url = new URL(link.href, location.href);
    if (url.href === location.href || !url.hash.startsWith("#/")) return;
    if (!canLeave()) { event.preventDefault(); event.stopPropagation(); }
    else approvedUrl = url.href;
  };
  const hash = (event: HashChangeEvent) => {
    if (restoring) { restoring = false; event.stopImmediatePropagation(); return; }
    const nextIndex = history.state?.[stateKey];
    if (location.href !== acceptedUrl && approvedUrl !== location.href && !canLeave()) {
      restoring = true;
      event.stopImmediatePropagation();
      history.go(typeof nextIndex === "number" ? index - nextIndex : -1);
      return;
    }
    approvedUrl = "";
    index = typeof nextIndex === "number" ? nextIndex : index + 1;
    acceptedUrl = location.href;
    stamp();
  };
  const unload = (event: BeforeUnloadEvent) => {
    if (!dirtyEditors.size && !pendingEditors.size) return;
    event.preventDefault(); event.returnValue = "";
  };
  document.addEventListener("click", click, true);
  window.addEventListener("hashchange", hash);
  window.addEventListener("beforeunload", unload);
  return () => {
    document.removeEventListener("click", click, true);
    window.removeEventListener("hashchange", hash);
    window.removeEventListener("beforeunload", unload);
  };
}
