"use client";

import "./path-routing";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { usePathname, useRouter } from "next/navigation";
import { WorkspaceBoundary } from "../../src/components/workspace-boundary";
import { navigateWorkspace, notifyWorkspaceLocation, pathToWorkspaceHash, setWorkspaceNavigator } from "../../src/lib/workspace-location";
import { LEGACY_SECTIONS, WORKSPACE_SECTIONS } from "./workspace-sections";

const SECTIONS = new Set([...WORKSPACE_SECTIONS, ...Object.keys(LEGACY_SECTIONS)]);

function workspaceRouteForLink(anchor: HTMLAnchorElement): string | null {
  const raw = anchor.getAttribute("href") ?? "";
  // Literal `#/...` links inside the workspace components are route strings.
  if (raw.startsWith("#/")) return raw;
  const url = new URL(anchor.href);
  if (url.origin !== window.location.origin || !SECTIONS.has(url.pathname.slice(1))) return null;
  return pathToWorkspaceHash(url.pathname, url.search) || null;
}

// A failed chunk load renders the boundary's own fallback.
function WorkspaceLoadFailed(): never {
  throw new Error("WORKSPACE_BUNDLE_UNAVAILABLE");
}

/**
 * Hosts the existing client workspace (src/App.tsx) inside the shared
 * workspace layout, so it stays mounted while the route segment changes.
 * Until its bundle has loaded, the prerendered frame is shown.
 */
export function WorkspaceApp({ frame }: { frame: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const [App, setApp] = useState<ComponentType | null>(null);

  useEffect(() => {
    setWorkspaceNavigator((url, { replace }) => (replace ? router.replace(url, { scroll: false }) : router.push(url, { scroll: false })));
    return () => setWorkspaceNavigator(null);
  }, [router]);

  useEffect(() => {
    let live = true;
    void import("../../src/theme-bootstrap")
      .then(() => import("../../src/App"))
      .then(module => { if (live) setApp(() => module.App); })
      .catch(() => { if (live) setApp(() => WorkspaceLoadFailed); });
    return () => { live = false; };
  }, []);

  // A route-segment change (Next.js navigation) is a workspace location change.
  useEffect(() => { notifyWorkspaceLocation(); }, [pathname]);

  useEffect(() => {
    // Same-tab clicks on workspace links stay in the client workspace instead
    // of reloading the document. Modified clicks, other targets and downloads
    // keep the browser's behaviour.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const route = workspaceRouteForLink(anchor);
      if (!route) return;
      event.preventDefault();
      navigateWorkspace(route);
    };
    // Anything that still sets a `#/...` hash is moved to its path, replacing the entry.
    const onHashChange = () => {
      if (window.location.hash.startsWith("#/")) navigateWorkspace(window.location.hash, { replace: true });
    };
    document.addEventListener("click", onClick);
    window.addEventListener("hashchange", onHashChange);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("hashchange", onHashChange);
    };
  }, []);

  if (!App) return frame;
  return <WorkspaceBoundary><App /></WorkspaceBoundary>;
}
