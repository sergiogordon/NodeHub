"use client";

import "./path-routing";
import { useSelectedLayoutSegment } from "next/navigation";
import { Brand, NavigationLinks } from "../../src/components/dashboard-shell";
import { DASHBOARD_PAGES } from "../../src/lib/dashboard-pages";
import { DEFAULT_OPERATOR_CONTEXT } from "../../src/lib/operator-context";
import { pageForSection } from "./workspace-sections";

/**
 * The prerendered workspace frame: the console's navigation (real links to
 * every section) and the section heading, drawn with the shell's own classes
 * while the client workspace loads and checks the account session. It is
 * replaced by the live DashboardShell once the workspace mounts.
 */
export function WorkspaceFrame() {
  const active = pageForSection(useSelectedLayoutSegment());
  const page = DASHBOARD_PAGES.find(entry => entry.name === active)!;
  return <div className="app-shell min-h-screen text-[var(--text)]" data-workspace-frame="">
    <div className="shell-layout flex min-h-screen">
      <aside className="nav-rail sticky top-0 hidden h-dvh shrink-0 flex-col overflow-y-auto border-r lg:flex">
        <div className="sidebar-brand-row"><Brand /></div>
        <div className="sidebar-links"><NavigationLinks active={active} context={DEFAULT_OPERATOR_CONTEXT} /></div>
      </aside>
      <div className="min-w-0 flex-1">
        <header className="topbar flex min-h-16 items-center justify-between gap-3 border-b px-5 md:px-8">
          <p className="topbar-context hidden md:flex">Node operator console</p>
        </header>
        <main id="main-content" className="main-content mx-auto p-5 md:p-8" aria-busy="true">
          <div className="page-intro mb-6">
            <h1 className="page-heading">{active}</h1>
            <p className="page-description mt-2">{page.description}</p>
          </div>
          <p role="status" className="text-sm text-[var(--text-muted)]">Checking your account session…</p>
        </main>
      </div>
    </div>
  </div>;
}
