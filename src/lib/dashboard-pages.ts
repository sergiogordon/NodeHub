// The workspace sections and their navigation groups. Hook-free, so Server
// Components (app/(workspace)) can import it; src/lib/navigation.ts re-exports it.

export type DashboardPage = "Overview" | "Nodes" | "Licenses" | "Insights" | "Trends" | "Rewards" | "Messages" | "Community Manager" | "License Pass" | "Tasks" | "Bridge" | "Account" | "Billing" | "Security" | "Settings";
export type DashboardPageDefinition = { name: DashboardPage; href: string; description: string };
export type DashboardNavigationGroup = { label: "Operate" | "Analyze" | "Support & distribution" | "System"; pages: readonly DashboardPageDefinition[] };

const OPERATE_PAGES = [
  { name: "Overview", href: "#/overview", description: "Your rewards and network participation at a glance." },
  { name: "Nodes", href: "#/nodes", description: "Compare earning-license rewards across your nodes." },
  { name: "Licenses", href: "#/licenses", description: "Your account-wide license inventory and distribution preparation." },
] as const satisfies readonly DashboardPageDefinition[];
const ANALYZE_PAGES = [
  { name: "Insights", href: "#/insights", description: "Turn returned rewards and fleet data into useful signals." },
  { name: "Trends", href: "#/trends", description: "Compare rewards, uptime, and earning-license activity." },
  { name: "Rewards", href: "#/rewards", description: "Your earnings, allocations, and payout history." },
] as const satisfies readonly DashboardPageDefinition[];
const SUPPORT_PAGES = [
  { name: "Community Manager", href: "#/community-manager", description: "NodeHub community care for your ULOs, with private cadence, protections and owner review." },
  { name: "Messages", href: "#/messages", description: "Review account messaging status and unread activity." },
  { name: "License Pass", href: "#/license-pass", description: "Hand a usable license to a new device as a link or a website embed." },
  { name: "Tasks", href: "#/tasks", description: "Inspect provider-reported task allocations and coverage." },
] as const satisfies readonly DashboardPageDefinition[];
const SYSTEM_PAGES = [
  { name: "Bridge", href: "#/bridge", description: "Transfers and assets moving between networks." },
  { name: "Account", href: "#/account", description: "Your NodeHub account, current plan, and usage." },
  { name: "Billing", href: "#/billing", description: "Subscription status, invoices, and secure billing actions." },
  { name: "Security", href: "#/security", description: "Your wallet session, sign out, and identity verification." },
  { name: "Settings", href: "#/settings", description: "Your current leasing and marketplace preferences." },
] as const satisfies readonly DashboardPageDefinition[];

export const DASHBOARD_NAVIGATION: readonly DashboardNavigationGroup[] = [
  { label: "Operate", pages: OPERATE_PAGES },
  { label: "Analyze", pages: ANALYZE_PAGES },
  { label: "Support & distribution", pages: SUPPORT_PAGES },
  { label: "System", pages: SYSTEM_PAGES },
];
export const DASHBOARD_PAGES: readonly DashboardPageDefinition[] = DASHBOARD_NAVIGATION.flatMap(group => group.pages);
