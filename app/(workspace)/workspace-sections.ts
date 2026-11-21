import type { Metadata } from "next";
import { DASHBOARD_PAGES, type DashboardPage } from "../../src/lib/dashboard-pages.ts";

/** Every workspace route, one App Router page each (`/overview`, `/nodes`, …). */
export const WORKSPACE_SECTIONS = DASHBOARD_PAGES.map(page => page.href.slice(2));

/** Old routes the workspace canonicalizes client-side, as the hash build does. */
export const LEGACY_SECTIONS: Record<string, DashboardPage> = { dispenser: "License Pass", "network-incentives": "Insights" };

export function pageForSection(section: string | null): DashboardPage {
  if (section && section in LEGACY_SECTIONS) return LEGACY_SECTIONS[section];
  return DASHBOARD_PAGES.find(page => page.href === `#/${section}`)?.name ?? "Overview";
}

/**
 * Workspace pages are account views behind sign-in: titled like the client
 * sets them (`Overview · NodeHub`) and kept out of search indexes.
 */
export function sectionMetadata(section: string): Metadata {
  const page = DASHBOARD_PAGES.find(entry => entry.href === `#/${section}`);
  return {
    title: `${pageForSection(section)} · NodeHub`,
    description: page?.description,
    robots: { index: false, follow: false },
  };
}
