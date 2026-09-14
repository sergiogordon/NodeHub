import { useEffect, useState } from "react";
import { isValidOperatorContextQuery } from "./operator-context.ts";

export const DASHBOARD_PAGES = [
  { name: "Overview", href: "#/overview", description: "Your rewards and network participation at a glance." },
  { name: "Nodes", href: "#/nodes", description: "License-level fleet performance and earnings." },
  { name: "Rewards", href: "#/rewards", description: "Your earnings, allocations, and payout history." },
  { name: "Trends", href: "#/trends", description: "Compare rewards, uptime, and earning-license activity." },
  { name: "Insights", href: "#/insights", description: "Turn returned rewards and fleet data into useful signals." },
  { name: "Tasks", href: "#/tasks", description: "Inspect provider-reported task allocations and coverage." },
  { name: "Dispenser", href: "#/dispenser", description: "Prepare license distribution workflows from your inventory." },
  { name: "Messages", href: "#/messages", description: "Review account messaging status and unread activity." },
  { name: "Network Incentives", href: "#/network-incentives", description: "Explore hourly incentives, withdrawals, and network context." },
  { name: "Bridge", href: "#/bridge", description: "Transfers and assets moving between networks." },
  { name: "Licenses", href: "#/licenses", description: "Your license inventory, groups, and activation credits." },
  { name: "Security", href: "#/security", description: "Verification status and account messages." },
  { name: "Settings", href: "#/settings", description: "Your current leasing and marketplace preferences." },
] as const;

export type DashboardPage = typeof DASHBOARD_PAGES[number]["name"];

export function pageFromHash(hash: string): DashboardPage {
  if (!isValidOperatorContextQuery(hash)) return "Overview";
  const route = hash.split("?")[0];
  return DASHBOARD_PAGES.find(page => page.href === route)?.name ?? "Overview";
}

export function useDashboardPage() {
  const [page, setPage] = useState<DashboardPage>(() => pageFromHash(typeof window === "undefined" ? "" : window.location.hash));
  useEffect(() => {
    const update = () => setPage(pageFromHash(window.location.hash));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  useEffect(() => { document.title = `${page} · NodeHub`; }, [page]);
  return page;
}
