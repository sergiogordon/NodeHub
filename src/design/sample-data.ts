// Representative, realistic sample data for the signed-in revamp concepts.
// Not wired to the BFF — these prototypes render without authentication so the
// design direction can be evaluated on its own.

export type NavItem = { name: string; hint: string };

export const WORKSPACES: NavItem[] = [
  { name: "Overview", hint: "Fleet + rewards at a glance" },
  { name: "Nodes", hint: "License-level performance" },
  { name: "Rewards", hint: "Earnings, allocations, payouts" },
  { name: "Trends", hint: "Rewards & uptime over time" },
  { name: "Insights", hint: "Signals from your fleet" },
  { name: "Tasks", hint: "Allocation coverage" },
  { name: "Dispenser", hint: "License distribution" },
  { name: "Messages", hint: "Account messaging" },
  { name: "Network Incentives", hint: "Hourly incentives" },
  { name: "Bridge", hint: "Cross-chain transfers" },
  { name: "Licenses", hint: "Inventory & credits" },
  { name: "Security", hint: "Verification & sessions" },
  { name: "Settings", hint: "Leasing preferences" },
];

export const account = {
  wallet: "0x8F2c…A91b",
  chain: "Unetwork Mainnet",
  verified: "Verified · Tier 2",
};

export const balances = {
  available: 12480.55,
  pending: 842.1,
  lifetime: 58213.9,
  today: 612.44,
  week: 4201.88,
  month: 17905.2,
};

export const fleet = {
  bound: 128,
  available: 42,
  leased: 74,
  flagged: 6,
  total: 176,
  avgUptime: 0.992,
  bestUptime: 0.9998,
  worstUptime: 0.913,
  rewards24h: 612.44,
  rewards7d: 4201.88,
  rewards30d: 17905.2,
};

// 30-day daily reward series (USD).
export const dailyRewards: number[] = [
  388, 401, 372, 430, 455, 441, 468, 452, 489, 501, 478, 522, 540, 515, 559,
  571, 548, 603, 588, 612, 634, 601, 655, 672, 640, 688, 701, 669, 612, 724,
];

// 30-day fleet uptime (%) series.
export const dailyUptime: number[] = [
  99.1, 99.3, 99.0, 98.7, 99.2, 99.4, 99.5, 99.1, 98.9, 99.3, 99.6, 99.4, 99.2,
  99.5, 99.7, 99.3, 99.1, 99.4, 99.6, 99.2, 99.5, 99.8, 99.4, 99.2, 99.6, 99.7,
  99.3, 99.5, 99.2, 99.4,
];

// Hourly incentive intensity (24 buckets, 0..1).
export const hourlyIncentive: number[] = [
  0.42, 0.38, 0.31, 0.28, 0.24, 0.22, 0.3, 0.44, 0.61, 0.72, 0.81, 0.88, 0.92,
  0.9, 0.85, 0.79, 0.83, 0.91, 0.97, 0.94, 0.86, 0.71, 0.58, 0.49,
];

export type FleetRow = {
  alias: string;
  license: string;
  node: string;
  stage: "Bound" | "Leased" | "Flagged" | "Available";
  uptime: number;
  r24h: number;
  r7d: number;
  r30d: number;
};

export const fleetRows: FleetRow[] = [
  { alias: "atlas-01", license: "LIC-0x41…9c", node: "nd-7788", stage: "Leased", uptime: 0.9998, r24h: 6.42, r7d: 44.8, r30d: 192.4 },
  { alias: "atlas-02", license: "LIC-0x41…a2", node: "nd-7791", stage: "Leased", uptime: 0.9991, r24h: 6.31, r7d: 43.9, r30d: 188.1 },
  { alias: "orion-north", license: "LIC-0x77…3d", node: "nd-8014", stage: "Bound", uptime: 0.9987, r24h: 5.98, r7d: 42.1, r30d: 180.6 },
  { alias: "orion-south", license: "LIC-0x77…3e", node: "nd-8015", stage: "Bound", uptime: 0.9975, r24h: 5.76, r7d: 40.7, r30d: 174.9 },
  { alias: "vega-relay", license: "LIC-0x0b…11", node: "nd-6620", stage: "Leased", uptime: 0.9962, r24h: 5.55, r7d: 39.2, r30d: 168.3 },
  { alias: "lyra-edge", license: "LIC-0x0b…12", node: "nd-6621", stage: "Bound", uptime: 0.9948, r24h: 5.31, r7d: 37.8, r30d: 161.2 },
  { alias: "draco-gw", license: "LIC-0x9a…54", node: "nd-5540", stage: "Flagged", uptime: 0.913, r24h: 1.12, r7d: 12.4, r30d: 71.5 },
  { alias: "cygnus-7", license: "LIC-0x9a…55", node: "nd-5541", stage: "Bound", uptime: 0.9931, r24h: 5.12, r7d: 36.1, r30d: 154.8 },
  { alias: "polaris-hub", license: "LIC-0x2f…88", node: "nd-4402", stage: "Leased", uptime: 0.9925, r24h: 5.02, r7d: 35.4, r30d: 151.0 },
  { alias: "rigel-cache", license: "LIC-0x2f…89", node: "—", stage: "Available", uptime: 0, r24h: 0, r7d: 0, r30d: 0 },
];

export type Payout = { date: string; amount: number; source: string; status: "Completed" | "Processing" };

export const payouts: Payout[] = [
  { date: "2026-09-12", amount: 1204.5, source: "Reward payout", status: "Completed" },
  { date: "2026-09-05", amount: 1188.2, source: "Reward payout", status: "Completed" },
  { date: "2026-08-29", amount: 1032.9, source: "Reward payout", status: "Completed" },
  { date: "2026-08-22", amount: 998.4, source: "Reward payout", status: "Completed" },
  { date: "2026-09-13", amount: 842.1, source: "Reward payout", status: "Processing" },
];

export type Allocation = { created: string; type: string; amount: number; available: string };

export const allocations: Allocation[] = [
  { created: "2026-09-13", type: "Daily reward", amount: 612.44, available: "2026-09-20" },
  { created: "2026-09-12", type: "Daily reward", amount: 601.02, available: "2026-09-19" },
  { created: "2026-09-11", type: "Bonus incentive", amount: 88.5, available: "2026-09-18" },
  { created: "2026-09-11", type: "Daily reward", amount: 588.31, available: "2026-09-18" },
];

export type BridgeReq = { id: string; route: string; asset: string; licenses: number; status: "Completed" | "In transit" };

export const bridgeReqs: BridgeReq[] = [
  { id: "BR-4821", route: "Unetwork → Base", asset: "UNO", licenses: 12, status: "Completed" },
  { id: "BR-4822", route: "Unetwork → Arbitrum", asset: "UNO", licenses: 4, status: "In transit" },
  { id: "BR-4823", route: "Base → Unetwork", asset: "UNO", licenses: 8, status: "Completed" },
];

export const insights: { title: string; body: string; tone: "good" | "watch" | "info" }[] = [
  { title: "Uptime holding above target", body: "Fleet average is 99.2% over 30 days, 0.4pt above your 98.8% SLA floor.", tone: "good" },
  { title: "1 license needs attention", body: "draco-gw dropped to 91.3% uptime and was flagged 2 days ago.", tone: "watch" },
  { title: "Peak incentive window", body: "Hourly incentives peak 17:00–19:00 UTC. 92% of your fleet is active then.", tone: "info" },
];

export const usd = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const usd0 = (n: number) =>
  n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const pct = (n: number) => (n * 100).toFixed(n >= 0.999 ? 2 : 1) + "%";
export const num = (n: number) => n.toLocaleString("en-US");
