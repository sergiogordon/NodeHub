"use client";

import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { WorkspaceBoundary, WorkspaceOpening } from "../src/components/workspace-boundary";
import { isWorkspaceHash } from "../src/lib/public-entry";
import { HOME_METADATA } from "../src/lib/public-metadata";

// The workspace bundle loads only when a `#/...` hash asks for it.
const Workspace = lazy(() => import("../src/theme-bootstrap").then(() => import("../src/App")).then(module => ({ default: module.App })));

/**
 * The home path serves two things: the server-rendered landing page and, for a
 * `#/...` hash, the client-only workspace (the hash never reaches the server).
 * The first render always matches the server's landing page; the head script
 * in app/layout.tsx hides it before paint when a workspace hash is present.
 */
export function HashWorkspaceGate({ children }: { children: ReactNode }) {
  const [workspace, setWorkspace] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    let wasWorkspace = false;
    const sync = () => {
      const next = isWorkspaceHash(window.location.hash);
      if (next) root.dataset.workspace = "hash";
      else delete root.dataset.workspace;
      // The workspace retitles the document per section; leaving it restores the home title.
      if (wasWorkspace && !next) document.title = HOME_METADATA.title;
      wasWorkspace = next;
      setWorkspace(next);
    };
    sync();
    window.addEventListener("hashchange", sync);
    return () => window.removeEventListener("hashchange", sync);
  }, []);
  if (!workspace) return children;
  return <WorkspaceBoundary><Suspense fallback={<WorkspaceOpening />}><Workspace /></Suspense></WorkspaceBoundary>;
}
