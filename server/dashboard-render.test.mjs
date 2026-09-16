import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { connectionPresentation } from "../src/lib/connection-state.ts";

// Compile the actual TSX views in memory. Synthetic inputs are confined to
// this test; no fake session or dataset is added to the running application.
const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8") + "\nexport { buildFleetAnalytics } from './lib/fleet-analytics';\nexport { LicenseHistoryContent, UptimeTrend } from './components/license-history';\nexport { LicenseDetail } from './components/license-detail';\nexport { LicenseManagement } from './components/license-management';\nexport { EarningLicenses } from './components/earning-licenses';\nexport { EarningLicenseChart } from './components/earning-license-chart';\nexport { LicensePerformanceChart } from './components/license-performance-chart';\nexport { Trends } from './components/trends-workspace';\nexport { FleetPerformanceScan } from './components/fleet-performance-scan';\nexport { InsightsWorkspace } from './components/insights-workspace';\nexport { TaskAllocationView } from './components/tasks-workspace';\nexport { DispenserWorkspace } from './components/dispenser-workspace';\nexport { MessagesWorkspace } from './components/messages-workspace';\nexport { NetworkIncentivesWorkspace } from './components/network-incentives-workspace';";
const sourceWithRewardAnalytics = source + "\nexport { LicenseMessaging } from './components/license-messaging';\nexport { RewardAnalytics } from './components/reward-analytics';\nexport { buildRewardAnalytics } from './lib/reward-analytics';";
const shellSource = readFileSync(new URL("../src/components/dashboard-shell.tsx", import.meta.url), "utf8");
const themeSource = readFileSync(new URL("../src/lib/theme.ts", import.meta.url), "utf8");
const bootstrapSource = readFileSync(new URL("../src/theme-bootstrap.ts", import.meta.url), "utf8");
const indexSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bundle = await build({
  stdin: { contents: sourceWithRewardAnalytics + "\nexport { DataTable, Pagination, RecordDetails, Rewards, Licenses, Nodes, Bridge, Account, Surface, ConnectAccountCard, startResourceRead, DashboardShell };\nexport { Trend } from './components/earnings-trend';\nexport { Overview } from './components/overview-dashboard';\nexport { LicenseHistory } from './components/license-history';\nexport { LicenseInventory } from './components/license-inventory';\nexport { NetworkAnalytics } from './components/network-analytics';\nexport { WorkspaceActions } from './components/workspace-actions';\nexport { SettingsWorkspace } from './components/settings-workspace';\nexport { AccountPlanSummary } from './components/account-plan-summary';\nexport { ConnectionStatus } from './components/account-connection';\nexport { BffClientError } from './lib/bff-client';\nexport { ThemeToggle } from './components/theme-toggle';", loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
globalThis.__NODEHUB_SYNC_COMPONENTS__ = {
  Overview: compiled.exports.Overview,
  Trend: compiled.exports.Trend,
  RewardAnalytics: compiled.exports.RewardAnalytics,
  LicenseHistory: compiled.exports.LicenseHistory,
  LicenseDetail: compiled.exports.LicenseDetail,
  LicenseInventory: compiled.exports.LicenseInventory,
  NetworkAnalytics: compiled.exports.NetworkAnalytics,
  WorkspaceActions: compiled.exports.WorkspaceActions,
  SettingsWorkspace: compiled.exports.SettingsWorkspace,
  AccountPlanSummary: compiled.exports.AccountPlanSummary,
};
const views = compiled.exports;
const render = (view, props) => renderToStaticMarkup(createElement(views[view], props));

// The Licenses page renders one complete cached catalog plus a live overlay, so
// every synthetic render here has to hand it both halves and a snapshot phase.
const inventoryProps = ({ licenses = [], groups = [], providerTotal = licenses.length, indexedAt = null, data, loading = false, error = null, phase = "ready", progress = null, refreshing = false, ...rest } = {}) => ({
  snapshot: { data: data === undefined ? { licenses, groups, providerTotal, indexedAt } : data, loading, error },
  snapshotStatus: { phase, progress, refreshing },
  onRefreshInventory() {},
  ...rest,
});

test("connected-wallet UI shows two explicit steps and one sign-in action", () => {
  const state = connectionPresentation({ authenticated: false, walletReady: true, checking: false, busy: false });
  const header = render("ConnectionStatus", { state });
  const sidebar = render("ConnectionStatus", { state });
  assert.equal(header, sidebar);
  assert.match(header, /Sign-in required/);
  const card = render("ConnectAccountCard", { state, onSignIn() {} });
  assert.match(card, /Unetwork sign-in required/);
  assert.match(card, /Complete · Wallet ready/);
  assert.match(card, /Required · Account access/);
  assert.equal((card.match(/<button\b/g) ?? []).length, 1);
  assert.doesNotMatch(card, /Sign in with wallet|Account not signed in/);
  assert.equal((shellSource.match(/<ConnectionStatus state=\{connection\}/g) ?? []).length, 2);
  assert.doesNotMatch(source, /Account not signed in|\? "Wallet connected"/);
});

test("sign-in progress exposes a cancellation action", () => {
  const state = connectionPresentation({ authenticated: false, walletReady: true, checking: false, busy: true });
  const card = render("ConnectAccountCard", { state, onSignIn() {}, onCancel() {} });
  assert.match(card, /Signing in…/);
  assert.match(card, /Cancel sign-in/);
});

test("URL-blocked UI explains the actual restriction without redirecting away from NodeHub", () => {
  const state = connectionPresentation({ authenticated: false, walletReady: true, checking: false, busy: false, errorCode: "UNETWORK_ORIGIN_NOT_ALLOWED" });
  const card = render("ConnectAccountCard", { state, onSignIn() {} });
  assert.match(card, /Unetwork sign-in is blocked/);
  assert.match(card, /Complete · Wallet ready/);
  assert.match(card, /Authentication failed · Retry available/);
  assert.match(card, /Retry sign-in/);
  assert.match(card, /unitynodes.io/);
  assert.doesNotMatch(card, /administrator needs to approve/);
  assert.match(card, /role="alert"/);
  assert.match(card, /Unetwork rejected the authentication audience/);
  assert.doesNotMatch(card, /href="https:|Open Unetwork portal/);
  assert.doesNotMatch(card, /<button[^>]*>Sign in to Unetwork/);
});

test("a browser without a wallet gets recovery guidance instead of a dead-end sign-in button", () => {
  const state = connectionPresentation({ authenticated: false, walletReady: false, checking: false, busy: false, walletAvailable: false });
  assert.equal(state.phase, "unsupported");
  assert.equal(state.label, "Wallet not detected");
  const card = render("ConnectAccountCard", { state, onSignIn() {} });
  assert.match(card, /A browser wallet is needed/);
  assert.match(card, /where your wallet extension is enabled/);
  assert.doesNotMatch(card, /<button|Account connection steps|Please try again/);
  assert.match(card, /Your dashboard stays in NodeHub/);
  assert.doesNotMatch(card, /href="https:|Open Unetwork portal/);
});

test("a wallet provider read failure tells the user how to recover", () => {
  const state = connectionPresentation({ authenticated: false, walletReady: false, checking: false, busy: false, walletError: true });
  const card = render("ConnectAccountCard", { state, walletMessage: "The wallet did not respond.", onSignIn() {} });
  assert.match(card, /Wallet connection needs attention/);
  assert.match(card, /The wallet did not respond/);
  assert.match(card, /Needs attention · Try again/);
  assert.match(card, /Try wallet again/);
  assert.doesNotMatch(card, /Wallet not connected/);
});

test("a wallet signature timeout shares the wallet-attention state", () => {
  const state = connectionPresentation({ authenticated: false, walletReady: true, checking: false, busy: false, errorCode: "WALLET_REQUEST_TIMEOUT", walletError: true });
  assert.equal(state.phase, "wallet-error");
  assert.equal(state.label, "Wallet connection issue");
  const card = render("ConnectAccountCard", { state, walletMessage: "The wallet request timed out. The signature prompt may still be open in your wallet extension; finish or dismiss it before trying again.", onSignIn() {} });
  assert.match(card, /Wallet connection needs attention/);
  assert.match(card, /signature prompt may still be open/);
  assert.match(card, /Try wallet again/);
  assert.match(card, /Needs attention · Try again/);
});

test("dashboard shell uses real section links, a skip link and a closed native mobile dialog", () => {
  const connection = connectionPresentation({ authenticated: false, walletReady: true, checking: false, busy: false });
  const html = render("DashboardShell", { active: "Rewards", connection, walletLabel: "Wallet ready", authenticated: false, busy: false, loading: false, onLogout() {}, async onRefresh() {}, children: createElement("p", null, "Account content") });
  assert.match(html, /Skip to content/);
  assert.match(html, /id="main-content"/);
  assert.match(html, /Your earnings, allocations, and payout history/);
  for (const page of ["overview", "nodes", "rewards", "trends", "bridge", "licenses", "security", "settings"]) assert.ok(html.includes('href="#/' + page + '"'));
  assert.equal((html.match(/aria-current="page"/g) ?? []).length, 2); // desktop and closed mobile copy
  assert.match(html, /<dialog[^>]*aria-label="Navigation"/);
  assert.doesNotMatch(html, /<dialog[^>]*\sopen(?:=|\s|>)/);
  assert.match(html, /aria-haspopup="dialog" aria-expanded="false"/);
  assert.doesNotMatch(html, /<button[^>]*>Rewards/);
});

test("demo shell labels synthetic data and provides an exit action", () => {
  const connection = connectionPresentation({ authenticated: true, demo: true, walletReady: false, checking: false, busy: false });
  const html = render("DashboardShell", { active: "Overview", connection, walletLabel: "Demo wallet · Local chain", authenticated: true, busy: false, loading: false, demoMode: true, lastUpdated: new Date("2026-09-13T12:00:00Z"), onLogout() {}, onConnect() {}, async onRefresh() {}, children: createElement("p", null, "Demo content") });
  assert.match(html, /Demo data/);
  assert.match(html, /Demo session/);
  assert.match(html, /Synthetic fixture data · Local demo/);
  assert.match(html, /aria-label="Exit demo session"/);
});

test("theme toggle has an explicit accessible state and a no-flash bootstrap", () => {
  const toggle = render("ThemeToggle");
  assert.match(toggle, /data-theme-toggle="true"/);
  assert.match(toggle, /aria-label="Switch to dark theme"/);
  assert.match(toggle, /aria-pressed="false"/);
  assert.match(themeSource, /localStorage\.setItem\(THEME_STORAGE_KEY, theme\)/);
  assert.match(themeSource, /prefers-color-scheme: dark/);
  assert.match(bootstrapSource, /localStorage\.getItem\(THEME_STORAGE_KEY\)/);
  assert.match(bootstrapSource, /document\.documentElement\.dataset\.theme = theme/);
  assert.match(indexSource, /src="\/src\/theme-bootstrap\.ts"/);
  assert.doesNotMatch(indexSource, /localStorage\.getItem/);
});

test("primary button and muted-copy colors meet normal-text contrast on their surfaces", () => {
  const luminance = hex => hex.match(/[\da-f]{2}/gi).map(x => parseInt(x, 16) / 255).map(x => x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4).reduce((sum, x, i) => sum + x * [0.2126, 0.7152, 0.0722][i], 0);
  const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
  const button = readFileSync(new URL("../src/components/ui/button.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  assert.match(button, /default: "bg-\[var\(--button-bg\)\] text-\[var\(--accent-ink\)\]/);
  const token = (source, name) => source.match(new RegExp(`--${name}: #([\\da-f]+);`))?.[1];
  const themes = [css.split(':root[data-theme="dark"]')[0], css.split(':root[data-theme="dark"]')[1]];
  for (const theme of themes) {
    const buttonColor = token(theme, "button-bg");
    const buttonInk = token(theme, "accent-ink");
    const mutedColor = token(theme, "text-muted");
    const surfaceColor = token(theme, "surface");
    assert.ok(buttonColor && buttonInk && contrast(buttonColor, buttonInk) >= 4.5);
    assert.ok(mutedColor && surfaceColor && contrast(mutedColor, surfaceColor) >= 4.5);
  }
  assert.doesNotMatch(shellSource, /text-slate-400/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.match(css, /:focus-visible/);
});

test("failed tables and earnings history render unavailable, not empty activity", () => {
  const table = render("DataTable", { headers: ["Rewards"], rows: [], unavailable: true, empty: "No payouts returned." });
  assert.match(table, /temporarily unavailable/);
  assert.doesNotMatch(table, /No payouts returned/);
  const chart = render("Trend", { daily: [], unavailable: true });
  assert.match(chart, /Earnings history is temporarily unavailable/);
  assert.doesNotMatch(chart, /No earnings recorded|<svg/);
});

test("earnings render rounded dollars, meaningful sub-cent axes and accessible controls", () => {
  const today = new Date().toISOString().slice(0, 10);
  const chart = render("Trend", { daily: [{ date: today, amountMicros: "1" }] });
  assert.match(chart, /\$0\.00 rewards<\/title>/);
  assert.match(chart, />\$0\.01<\/text>/); // the axis spans at least one cent
  assert.match(chart, /aria-label="Earnings view"/);
  assert.match(chart, /aria-label="Chart period"/);
  assert.match(chart, /UTC dates/);
  assert.match(chart, /View earnings data/);
  assert.doesNotMatch(chart, /<table/); // collapsed details are lazy, not thousands of hidden rows
  assert.match(chart, /<h2/); assert.doesNotMatch(chart, /<h3/);
  const overlay = render("Trend", { daily: [{ date: today, amountMicros: "1000000" }], earningHistory: [{ date: today, observedAt: today + "T12:00:00.000Z", totalLicenses: 3, last24h: 2, last7Days: 2, last30Days: 2 }] });
  assert.match(overlay, /Earnings &amp; earning licenses/);
  assert.match(overlay, /Licenses earning/);
  assert.match(overlay, /Latest licenses earning/);
  assert.match(overlay, /data-chart-day="/);
  assert.match(overlay, /Earning licenses \(24H\): 2/);
  const table = render("DataTable", { label: "Payout history", headers: ["Date", "Rewards"], rows: [[today, "0.000001"]] });
  assert.match(table, /aria-label="Payout history"/);
  assert.equal((table.match(/scope="col"/g) ?? []).length, 2);
});

test("complete fleet analytics pairs positive earning counts with exact reward totals", () => {
  const rows = [
    { ups24hMicros: 1500000, ups7dMicros: 3000000, ups30dMicros: 5000000, upsAllMicros: 9000000 },
    { ups24hMicros: 0, ups7dMicros: -1000000, ups30dMicros: 2000000, upsAllMicros: 2000000 },
    { ups24hMicros: 2500000, ups7dMicros: 4000000, ups30dMicros: 6000000, upsAllMicros: 10000000 },
  ];
  const analytics = views.buildFleetAnalytics(rows);
  assert.deepEqual(analytics.map(({ key, earningLicenses, totalRewardsMicros }) => ({ key, earningLicenses, totalRewardsMicros: totalRewardsMicros?.toString() ?? null })), [
    { key: "24H", earningLicenses: 2, totalRewardsMicros: "4000000" },
    { key: "7D", earningLicenses: 2, totalRewardsMicros: "6000000" },
    { key: "30D", earningLicenses: 3, totalRewardsMicros: "13000000" },
    { key: "All", earningLicenses: 3, totalRewardsMicros: "21000000" },
  ]);
  const incomplete = views.buildFleetAnalytics([{ ...rows[0], ups7dMicros: Number.NaN }]);
  assert.equal(incomplete[1].earningLicenses, null);
  assert.equal(incomplete[1].totalRewardsMicros, null);
});

test("reward performance profile derives truthful daily rollups and preserves gaps", () => {
  const analytics = views.buildRewardAnalytics([
    { date: "2026-09-10", amountMicros: "1000000", allocationCount: 2 },
    { date: "2026-09-11", amountMicros: "2500000", allocationCount: 3 },
    { date: "2026-09-13", amountMicros: "500000", allocationCount: 1 },
  ]);
  assert.equal(analytics.observedDays, 3);
  assert.equal(analytics.days.length, 3);
  assert.equal(analytics.earningDays, 3);
  assert.equal(analytics.totalRewardsMicros?.toString(), "4000000");
  assert.equal(analytics.averagePerObservedDayMicros?.toString(), "1333333");
  assert.equal(analytics.bestDay?.date, "2026-09-11");
  assert.equal(analytics.longestEarningStreak, 2);
  assert.equal(analytics.currentEarningStreak, 1);
  assert.equal(analytics.totalAllocations, 6);
  assert.equal(analytics.weekdays[4].observedDays, 1); // Thursday, 2026-09-10
  assert.equal(analytics.weekdays[4].totalRewardsMicros?.toString(), "1000000");
  assert.equal(analytics.weekdays[5].observedDays, 1); // Friday, 2026-09-11
  assert.equal(analytics.weekdays[0].observedDays, 1); // Sunday, 2026-09-13
  const html = render("RewardAnalytics", { daily: [{ date: "2026-09-10", amountMicros: "1000000", allocationCount: 2 }, { date: "2026-09-12", amountMicros: "500000", allocationCount: 1 }] });
  assert.match(html, /Reward performance profile/);
  assert.match(html, /Average \/ observed day/);
  assert.match(html, /Allocations loaded/);
  assert.match(html, /Missing reward days/);
  assert.match(html, /Daily activity coverage/);
  assert.match(html, /By day of week/);
  assert.match(html, /no record returned/);
  const incomplete = views.buildRewardAnalytics([{ date: "2026-09-10", amountMicros: null, allocationCount: null }]);
  assert.equal(incomplete.totalRewardsMicros, null);
  assert.equal(incomplete.currentEarningStreak, null);
  assert.equal(incomplete.totalAllocations, null);
});

test("license workspace separates concise operational facts from technical IDs and history", () => {
  const license = { id: "owned-full-license-identifier", alias: "My device", nodeId: "owned-full-node-identifier", isOnline: false, isBound: true, isLeased: false, uptime: 0.975, flagged: false, deviceName: "Phone", activationStartAt: null };
  const detail = render("LicenseDetail", { license, onBack() {} });
  for (const text of ["Back to inventory", "My device", "Offline", "97.50%", "Lease &amp; activation", "Device &amp; validation", "Identifiers", "Rewards &amp; uptime"]) assert.ok(detail.includes(text), text);
  assert.doesNotMatch(detail, /owned-full-node-identifier|<details|Loading license history/);
  const editable = render("LicenseDetail", { license, onBack() {}, onAliasSaved() {}, historyContext: { identity: "test-account", revision: 0, onUnauthorized() {} } });
  assert.match(editable, /Edit alias/);
  assert.match(editable, /Review only/);
  assert.doesNotMatch(editable, /Confirm alias change|Alias saved/); // no write or success before user interaction
  assert.match(readFileSync(new URL("../src/components/license-alias-editor.tsx", import.meta.url), "utf8"), /Live save unavailable/);
  const inventory = render("LicenseInventory", inventoryProps({ licenses: [license] }));
  assert.match(inventory, /Open license My device/);
  assert.match(inventory, /role="table"/);
  assert.equal((inventory.match(/role="columnheader"/g) ?? []).length, 10);
  assert.equal((inventory.match(/role="cell"/g) ?? []).length, 10);
  assert.match(inventory, /name="license-search"/);
  assert.doesNotMatch(inventory, /<details|Activation start|Node ID/);
  const leased = render("LicenseDetail", { license: { ...license, isLeased: true, leaseTo: "2028-09-01T12:00:00.000Z" }, onBack() {}, historyContext: { identity: "test-account", revision: 0, onUnauthorized() {} } });
  assert.match(leased, /Message ULO/);
  assert.match(leased, />Messages</);
  const messaging = render("LicenseMessaging", { licenseId: license.id, page: 1, licenseAlias: license.alias, identity: "test-account", revision: 0, onUnauthorized() {} });
  assert.match(messaging, /Loading license messaging/);
});

test("the complete license inventory renders every snapshot row and takes stage from the live overlay", () => {
  const rows = Array.from({ length: 12 }, (_, index) => ({ id: `license-${index}`, alias: `Inventory ${index}`, isBound: true, isLeased: false, validationLastSuccessAt: "2026-09-14T04:00:00.000Z" }));
  const live = [
    { licenseId: "license-0", leased: true, bound: true, flagged: false, uptime7d: 0.5, ups24hMicros: 1000000, ups7dMicros: 7000000, ups30dMicros: 13000000, upsAllMicros: 20000000 },
    { licenseId: "license-1", leased: false, bound: true, flagged: true, uptime7d: 0.25, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0 },
  ];
  const ready = render("LicenseInventory", inventoryProps({ licenses: rows, indexedAt: "2026-09-14T04:00:00.000Z", performance: live }));
  // Every catalog row is on screen, with the header row counted for assistive tech.
  assert.equal((ready.match(/role="row"/g) ?? []).length, rows.length + 1);
  assert.match(ready, /aria-rowcount="13"/);
  assert.match(ready, /aria-colcount="10"/);
  assert.match(ready, /aria-rowindex="13"/);
  assert.doesNotMatch(ready, /aria-busy/);
  assert.match(ready, /12 of 12 licenses shown/);
  assert.match(ready, /Select all 12 licenses matching the current filters/);
  assert.match(ready, /The inventory scrolls inside its own frame/);
  assert.doesNotMatch(ready, /aria-label="Licenses pagination"/);
  // Live leased/flagged values, not the snapshot's, drive counts and badges.
  assert.match(ready, /Leased<span class="license-chip-count">1<\/span>/);
  assert.match(ready, /Flagged<span class="license-chip-count">1<\/span>/);
  assert.match(ready, />Flagged</);
  // Uptime and last check-in keep telling the reader where they came from.
  assert.match(ready, /50\.00%/);
  assert.match(ready, />snapshot</);
  assert.match(ready, /Last check-in \(snapshot\)/);
  const building = render("LicenseInventory", inventoryProps({ licenses: rows, phase: "building", refreshing: true, progress: { indexedCount: 40, providerTotal: 5005 } }));
  assert.match(building, /aria-busy="true"/);
  assert.match(building, /Indexing 40 of 5,005 licenses/);
  assert.equal((building.match(/role="row"/g) ?? []).length, rows.length + 1);
  // A failed rebuild behind a complete snapshot keeps the snapshot; only a read
  // that left nothing behind it may say the inventory is unavailable.
  const stale = render("LicenseInventory", inventoryProps({ licenses: rows, phase: "ready", error: "Nope" }));
  assert.equal((stale.match(/role="row"/g) ?? []).length, rows.length + 1);
  assert.match(stale, /Showing the previous complete snapshot/);
  for (const [props, expected] of [
    [inventoryProps({ data: null, phase: "unavailable", error: "Nope" }), /unavailable right now/],
    [inventoryProps({ data: null, phase: "building" }), /Loading the complete account inventory/],
  ]) {
    const html = render("Licenses", props);
    assert.match(html, expected);
    assert.doesNotMatch(html, /No licenses returned/);
    assert.doesNotMatch(html, /NaN|undefined|Invalid Date/);
  }
});

test("license workspace reports lease details and never turns missing booleans into facts", () => {
  const license = { id: "owned-full-license-identifier", alias: "My device", isOnline: true, isBound: true, isLeased: false };
  const html = render("LicenseManagement", {
    licenseId: license.id,
    page: 1,
    identity: "test-account",
    revision: 0,
    onUnauthorized() {},
  });
  assert.match(html, /Loading lease details/);
  const sourceText = readFileSync(new URL("../src/components/license-management.tsx", import.meta.url), "utf8");
  assert.match(sourceText, /data\?\.isLeased == null \? "Not reported"/);
  assert.match(sourceText, /settings\?\.marketplaceOn == null \? "Not reported"/);
  assert.match(sourceText, /current\.partial \|\| current\.error/);
  assert.match(sourceText, /ManagementActions/);
  assert.match(sourceText, /Verification pending/);
  assert.match(sourceText, /Lease extension duration/);
  assert.match(sourceText, /min="0" max="100" step="1"/);
  assert.match(sourceText, /min="1" max="12" step="1"/);
  assert.match(sourceText, /Review settings change/);
  assert.match(sourceText, /Current and proposed lease settings/);
  assert.match(sourceText, />Current<\/th>/);
  assert.match(sourceText, />Proposed<\/th>/);
  assert.match(sourceText, /Review only/);
  assert.match(sourceText, /leaseActionsAvailable = isLeased === true/);
  assert.match(sourceText, /Revoke lease/);
  assert.match(sourceText, /Review revoke-lease action/);
  assert.match(sourceText, /No active lease to revoke/);
  assert.match(sourceText, /No active lease to extend/);
  assert.match(sourceText, /Time remaining/);
  assert.match(sourceText, /formatLeaseRemaining/);
  assert.match(sourceText, /Uptime status/);
  assert.match(sourceText, /formatUptimeCompliance/);
  assert.match(sourceText, /No request was sent/);
  assert.match(sourceText, /Final action unavailable/);
  assert.doesNotMatch(sourceText, /leaseCode/);
});

test("Rewards includes real earning-license counts and a truthful combined comparison", () => {
  assert.match(source, /\[\"Overview\", \"Rewards\", \"Nodes\", \"Insights\", \"Network Incentives\"\]\.includes\(active\)/);
  assert.match(readFileSync(new URL("../src/components/trends-workspace.tsx", import.meta.url), "utf8"), /<EarningLicenses/);
  const html = render("EarningLicenses", { identity: "test-account", revision: 0, onUnauthorized() {} });
  assert.match(html, /Earning licenses/);
  assert.match(html, /Past 24 hours/);
  assert.match(html, /Past 7 days/);
  assert.match(html, /Counts appear only when complete account coverage is verified/);
  assert.doesNotMatch(html, /0 licenses|Projected|sample/);
  const comparison = render("EarningLicenseChart", { daily: null });
  assert.match(comparison, /Earnings &amp; earning licenses/);
  assert.match(comparison, /does not draw a guessed license trend/);
  assert.match(comparison, /Earning-license chart window/);
  assert.match(comparison, /Earning-license chart type/);
  const populated = render("EarningLicenseChart", {
    daily: [{ date: "2026-09-12", amountMicros: "1234567" }],
    rewardWindows: { todayMicros: "1234567", last7DaysMicros: "1234567" },
    counts: { last24h: 2, last7Days: 3, last30Days: 4, history: [{ date: "2026-09-12", observedAt: "2026-09-12T12:00:00.000Z", totalLicenses: 10, last24h: 2, last7Days: 3, last30Days: 4 }] },
  });
  assert.match(populated, /Rewards \(USD\)/);
  assert.match(populated, /Earning licenses/);
  assert.match(populated, /24H · UTC day/);
  assert.match(populated, /earning licenses/);
  assert.match(populated, /Observed earning-license trend/);
  assert.match(populated, /View scan observations/);
  assert.match(populated, /3 7D earning licenses/);
  const huge = render("EarningLicenseChart", {
    daily: [{ date: "2026-09-12", amountMicros: "9007199254740993123456" }],
    rewardWindows: { todayMicros: "9007199254740993123456", last7DaysMicros: "9007199254740993123456" },
    counts: { last24h: 1, last7Days: 1, last30Days: 1 },
  });
  assert.match(huge, /\$9,007,199,254,740,993\.12/);
  assert.doesNotMatch(huge, /NaN|Infinity|9007199254740993000000/);
  assert.match(source, /initialCounts=\{earningCounts\}/);
});

test("new operator workspaces reuse verified reads and expose explicit coverage boundaries", () => {
  const today = new Date().toISOString().slice(0, 10);
  const summary = {
    rewardWindows: { todayMicros: "1000000", last7DaysMicros: "7000000" },
    daily: [{ date: today, amountMicros: "1000000", allocationCount: 2 }],
  };
  const statistics = {
    source: "upstream", fleetSummary: [{ avgUptime: 0.975 }], incentivesByHour: [{ hourUtc: 3, sumMicros: 1250000, allocationCount: 2 }], withdrawalsSummary: [],
    licensePerformance: [{ licenseId: "owned-license", alias: "Primary node", uptime7d: 0.975, ups7dMicros: 7000000, ups24hMicros: 1000000, ups30dMicros: 12000000, upsAllMicros: 15000000, leased: true, bound: true, flagged: false }],
  };
  const insights = render("InsightsWorkspace", { summary, summaryMissing: [], statistics, earningCounts: { totalLicenses: 1, last24h: 1, last7Days: 1, last30Days: 1, fetchedAt: today + "T12:00:00.000Z" }, earningHistory: [] });
  for (const label of ["Insights summary", "Signal coverage", "Attribution boundary", "OS and device-family mix", "Fleet performance highlights"]) assert.match(insights, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(insights, /279|3691|Android|iOS/);

  const taskData = { source: "upstream", allocations: [{ id: "allocation-1", type: "node_reward", taskKey: "telemetry", description: "Telemetry", createdAt: today, amountMicros: "1200000", completedAt: today + "T12:00:00.000Z", availableAt: null }], pagination: { page: 1, pageSize: 20, returnedCount: 1, totalCount: 1, nextPage: null, unavailable: false } };
  const tasks = render("TaskAllocationView", { data: taskData, page: 1, onPageChange() {}, partial: false });
  assert.match(tasks, /Task families/); assert.match(tasks, /telemetry/); assert.match(tasks, /Page sample/); assert.match(tasks, /Aggregate task analytics is intentionally gated/);
  const noTask = render("TaskAllocationView", { data: { ...taskData, allocations: [{ ...taskData.allocations[0], taskKey: undefined, description: undefined }] }, page: 1, onPageChange() {}, partial: false });
  assert.match(noTask, /Task-family totals are unavailable/); assert.doesNotMatch(noTask, /whole-account ranking/);
  const taskSource = readFileSync(new URL("../src/components/tasks-workspace.tsx", import.meta.url), "utf8");
  assert.match(taskSource, /Retry allocation records/);
  assert.match(source, /onLoadingChange=\{setTaskLoading\}/);

  const dispenser = render("DispenserWorkspace", { data: { source: "upstream", summary: { totalLicensesCount: 2, leasedLicensesCount: 1 }, licenses: [{ id: "license-1", alias: "Primary", isLeased: false, isBound: true }, { id: "license-2", alias: "Leased", isLeased: true }], groups: [] }, missing: [] });
  assert.match(dispenser, /Public distribution/); assert.match(dispenser, /No URL generated/); assert.match(dispenser, /Prepare draft/); assert.match(dispenser, /Nothing is published or changed/);
  assert.match(readFileSync(new URL("../src/components/dispenser-workspace.tsx", import.meta.url), "utf8"), /No provider request was sent/);
  assert.match(readFileSync(new URL("../src/components/messages-workspace.tsx", import.meta.url), "utf8"), /aria-controls=\"message-target-results\"/);

  const messages = render("MessagesWorkspace", { data: { messaging: { conversationCount: 2, unreadCount: 1, lastMessageAt: today + "T12:00:00.000Z" }, optedIn: true }, missing: [] });
  assert.match(messages, /Your next conversation starts here/); assert.match(messages, /Operators/); assert.match(messages, /Search all licenses by alias or ID/); assert.match(messages, /Nothing sends automatically/);
  assert.doesNotMatch(messages, /Open account inbox|Message counts are unavailable|Messaging status/);
  const targetedMessages = render("MessagesWorkspace", { data: { messaging: { conversationCount: 2, unreadCount: 1, lastMessageAt: today + "T12:00:00.000Z" }, optedIn: true }, missing: [], licenses: { source: "upstream", groups: [], licenses: [{ id: "license-1", alias: "Leased node", isLeased: true, leaseTo: "2028-09-01" }], pagination: { page: 1, pageSize: 20, returnedCount: 1, totalCount: 1, nextPage: null, unavailable: false } }, historyContext: { identity: "wallet-a", revision: 1, onUnauthorized() {} } });
  assert.match(targetedMessages, /Leased node/); assert.match(targetedMessages, /Leased/); assert.match(targetedMessages, /Search all licenses by alias or ID/);
  assert.match(targetedMessages, /Draft queue/); assert.match(targetedMessages, /Prepare drafts for this page/); assert.match(targetedMessages, /Current page · max 12/); assert.match(targetedMessages, /does not scan thousands of licenses/);
  const messagingSource = readFileSync(new URL("../src/components/license-messaging.tsx", import.meta.url), "utf8");
  assert.match(messagingSource, /Suggest a reply/); assert.match(messagingSource, /Use this draft/); assert.match(messagingSource, /NodeHub never sends automatically/); assert.match(messagingSource, /autoAssist/);

  const incentives = render("NetworkIncentivesWorkspace", { summary, summaryMissing: [], statistics, statisticsMissing: [], earningCounts: null });
  assert.match(incentives, /Network incentives summary/); assert.match(incentives, /Hourly incentives/); assert.match(incentives, /Read-only by design/);
});

test("earning-license chart exposes date, reward, and earning-license hover labels", () => {
  const html = render("EarningLicenseChart", {
    daily: [{ date: "2026-09-12", amountMicros: "1234567" }],
    rewardWindows: { todayMicros: "1234567", last7DaysMicros: "1234567" },
    counts: { totalLicenses: 2, last24h: 1, last7Days: 2, last30Days: 2, history: [{ date: "2026-09-12", observedAt: "2026-09-12T12:00:00Z", totalLicenses: 2, last24h: 1, last7Days: 2, last30Days: 2 }] },
  });
  assert.match(html, /aria-label="24H · UTC day\. Earned \$1\.23\. 1 earning licenses\."/);
  assert.match(html, /2026-09-12: \$1\.23 · 2 7D earning licenses/); // native SVG title remains available to assistive/browser tooling
  assert.match(html, /role="img" aria-label="Sep 12, 2026 \(UTC\)\. Earned \$1\.23\. 2 7D earning licenses\."/);
});

test("Trends provides a native account-wide chart surface and per-license history picker", () => {
  const today = new Date().toISOString().slice(0, 10);
  const html = render("Trends", {
    summary: {
      rewardWindows: { todayMicros: "1250000", last7DaysMicros: "7000000" },
      daily: [{ date: today, amountMicros: "1250000" }],
    },
    summaryMissing: [],
    statistics: {
      fleetSummary: [{ avgUptime: 0.975, bestUptime: 1, worstUptime: 0 }],
      incentivesByHour: [],
      withdrawalsSummary: [],
      licensePerformance: [{ licenseId: "owned-license", alias: "Primary node", uptime7d: 0.975, ups7dMicros: 7000000 }],
    },
    historyContext: { identity: "test-account", revision: 0, onUnauthorized() {} },
  });
  assert.match(html, /Trend summary/);
  assert.match(html, /Fleet uptime snapshot/);
  assert.match(html, /Select a license for trend history/);
  assert.match(html, /Primary node/);
  assert.match(html, /Earnings trend/);
  assert.match(html, /Earning licenses/);
  assert.match(html, /Earning-license chart type/);
  assert.match(html, /Fleet performance highlights/);
  assert.match(html, /Top 7D rewards/);
  assert.match(html, /Lowest reported uptime/);
  assert.doesNotMatch(html, /manage\.unetwork\.io|NaN|undefined/);
  const trendsSource = readFileSync(new URL("../src/components/trends-workspace.tsx", import.meta.url), "utf8");
  assert.match(trendsSource, /onCountsChange=\{setEarningCounts\}/);
  assert.match(trendsSource, /earningCounts\.last7Days/);
  assert.match(trendsSource, /onData=\{setFleetScan\}/);
  assert.match(trendsSource, /fleetScan\?\.rows \?\? statistics\.licensePerformance/);
  assert.match(trendsSource, /complete=\{Boolean\(fleetScan\)\}/);
  assert.match(html, /Whole-fleet analytics/);
});

test("whole-fleet analytics stays on-demand and exposes complete-scan controls", () => {
  const html = render("FleetPerformanceScan", { identity: "test-account", revision: 0, onUnauthorized() {} });
  const sourceText = readFileSync(new URL("../src/components/fleet-performance-scan.tsx", import.meta.url), "utf8");
  assert.match(html, /Whole-fleet analytics/);
  assert.match(html, /Analyze all licenses/);
  assert.match(html, /NodeHub will not extrapolate from the current page/);
  for (const text of ["Search scanned fleet", "Filter scanned fleet by status", "Sort scanned fleet", "Highest lifetime rewards", "Inspect reward and uptime history", "Selected license analysis"]) assert.match(sourceText, new RegExp(text));
  assert.doesNotMatch(html, /Scan observed|View all scanned performance rows|NaN|undefined/);
});

test("partial rewards do not fabricate zero values or a successful empty history", () => {
  const result = render("Rewards", { missing: ["rewards.daily-statistics", "rewards.withdrawals"], data: {
    balanceMicros: null, pendingMicros: null, recordedMicros: null, daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: null },
  } });
  assert.match(result, /Earnings history is temporarily unavailable/);
  assert.doesNotMatch(result, /No payouts returned|No earnings recorded|>0\.00</);
});

test("Rewards surfaces every provider reward window without inventing values", () => {
  const html = render("Rewards", { missing: [], data: {
    balanceMicros: "340000000", pendingMicros: "2500000", recordedMicros: "440000000",
    rewardWindows: { todayMicros: "1000000", thisWeekMicros: "7000000", last7DaysMicros: "9000000" },
    daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: null },
  } });
  for (const label of ["Today (UTC)", "This week (UTC)", "Last 7 days", "Lifetime recorded"]) assert.match(html, new RegExp(label.replace(/[()]/g, "\\$&")));
  for (const amount of ["$1.00", "$7.00", "$9.00", "$440.00"]) assert.ok(html.includes(amount), amount);
  assert.match(html, /Lifetime recorded rewards/);
  assert.doesNotMatch(html, /NaN|undefined|manage\\.unetwork\\.io/);
});

test("pagination offers previous-page recovery and does not invent a total", () => {
  const failed = render("Pagination", { label: "Licenses", page: 2, loading: false, onChange() {}, info: { page: 2, pageSize: 20, unavailable: true, returnedCount: null, totalCount: null, nextPage: null } });
  assert.match(failed, /aria-label="Licenses pagination"/);
  assert.match(failed, /Page 2/);
  assert.doesNotMatch(failed, /0 total|0 returned/);
  const buttons = [...failed.matchAll(/<button([^>]*)>(.*?)<\/button>/g)];
  assert.equal(buttons[0][2], "Previous"); assert.doesNotMatch(buttons[0][1], /\sdisabled(?:=|\s|$)/);
  assert.equal(buttons[1][2], "Next"); assert.match(buttons[1][1], /\sdisabled(?:=|\s|$)/);
  const first = render("Pagination", { label: "Fleet", page: 1, loading: true, onChange() {} });
  assert.equal((first.match(/disabled=""/g) ?? []).length, 2);
});

test("every account page renders its populated read projection", () => {
  const today = new Date().toISOString().slice(0, 10);
  const summary = { balanceMicros: "340000000", pendingMicros: "2500000", recordedMicros: "440000000", rewardWindows: { todayMicros: "1000000", thisWeekMicros: "7000000", last7DaysMicros: "9000000" }, daily: [{ date: today, amountMicros: "1000000" }], withdrawals: [{ date: today, amountMicros: "100000000", source: "Rewards withdrawal", status: "Completed" }], licenseSummary: { totalLicensesCount: 3, boundLicensesCount: 2, leasedLicensesCount: 1 }, bridge: { transitAssetCount: 0 } };
  for (const page of ["Overview", "Rewards"]) {
    const html = render(page, { data: summary, missing: [] });
    assert.match(html, /340\.00/, page);
    assert.match(html, /Daily rewards for 30D/, page);
    assert.ok(html.includes("<title>" + today + ": $1.00 rewards</title>"), "Chart tooltips must contain accessible text");
    assert.match(html, /Completed/, page);
    assert.doesNotMatch(html, /NaN|undefined|Invalid Date|NDX/, page);
    assert.match(html, /USD reward value/);
    assert.doesNotMatch(html, /manage\.unetwork\.io/, page);
    for (const value of ["bar", "line", "area"]) assert.ok(html.includes('value="' + value + '"'));
    assert.match(html, />1D</);
  }
  const nodes = render("Nodes", { missing: [], data: { fleetSummary: [{ boundLicenses: 2, availableToLease: 1, ups7dMicros: 7000000 }], daily: summary.daily, licensePerformance: [{ alias: "Test license", nodeId: "test-node-1", bound: true, ups24hMicros: 1000000, ups7dMicros: 7000000, upsAllMicros: 12000000 }] } });
  assert.match(nodes, /Fleet performance/); assert.match(nodes, /Test license/); assert.match(nodes, /12\.00/);
  const licenses = render("LicenseInventory", inventoryProps({
    licenses: [
      { id: "test-license", alias: "Test inventory", isBound: true, isLeased: false, attested: true },
      { id: "test-license-2", alias: "Test inventory two", isBound: true, isLeased: true },
      { id: "test-license-3", alias: "Test inventory three", isLeased: false },
    ],
    groups: [{ name: "Test group", licenseCount: 3 }],
    providerTotal: 3,
    indexedAt: today + "T12:00:00.000Z",
  }));
  assert.match(licenses, /Test inventory/); assert.match(licenses, /Test group/); assert.match(licenses, /Search all 3 licenses by alias or last 4/); assert.match(licenses, /Filter licenses by status/); assert.match(licenses, /Sort licenses/); assert.match(licenses, /Highest uptime/);
  assert.match(licenses, /Refresh inventory/); assert.match(licenses, /Last check-in \(snapshot\)/); assert.match(licenses, /Snapshot captured/);
  const bridge = render("Bridge", { data: { configuredChainCount: 2, transitAssetCount: 0, requestCount: 1, requests: [{ createdAt: today, srcChainId: 1, dstChainId: 2, licenseCount: 1, status: "Completed" }] } });
  assert.match(bridge, /1 → 2/); assert.match(bridge, /Completed/);
  const data = { kyc: { status: "verified", verifiedAt: today }, wallet: { licenseLeaseDefaultSharePercentage: 45, licenseLeaseDefaultDurationMonths: 12, licenseLeaseDefaultMinUptimePercentage: 60, licenseMarketplaceOn: false }, messaging: { unreadCount: 2, conversationCount: 4 } };
  const security = render("Account", { data, settings: false });
  assert.match(security, /verified/); assert.match(security, /4 conversations/);
  const settings = render("Account", { data, settings: true });
  assert.match(settings, /45%/); assert.match(settings, /12 months/); assert.match(settings, /60%/); assert.match(settings, /Disabled/);
  assert.match(settings, /Preview changes · saving unavailable/);
});

test("empty account pages do not fabricate activity or balances", () => {
  const summary = { balanceMicros: null, pendingMicros: null, recordedMicros: null, daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: null } };
  const pages = [
    ["Rewards", { data: summary, missing: [] }, /No payouts returned/],
    ["Nodes", { data: { fleetSummary: [], daily: [], licensePerformance: [] }, missing: [] }, /No fleet performance records returned/],
    ["LicenseInventory", inventoryProps({ licenses: [] }), /No licenses returned/],
    ["Bridge", { data: { configuredChainCount: 2, transitAssetCount: 0, requestCount: 0, requests: [] } }, /No bridge requests returned/],
    ["Account", { data: { kyc: null, wallet: null, messaging: null }, settings: false }, /No verification status returned/],
    ["Account", { data: { wallet: null }, settings: true }, /Lease preferences/],
  ];
  for (const [view, props, expected] of pages) {
    const html = render(view, props);
    assert.match(html, expected);
    assert.doesNotMatch(html, /NaN|undefined|Invalid Date|>0\.00</);
  }
});

test("overview exposes provider reward windows and native drilldown links", () => {
  const html = render("Overview", { missing: [], data: {
    balanceMicros: "1250000", recordedMicros: "20000000", pendingMicros: "2000000",
    rewardWindows: { todayMicros: "1", thisWeekMicros: "5000000", last7DaysMicros: "7500000" },
    daily: [], withdrawals: [], bridge: { transitAssetCount: 0 },
    licenseSummary: { totalLicensesCount: 8, activeLicensesCount: 5, leasedLicensesCount: 4, boundLicensesCount: 3, recentlyValidLicensesCount: 2 },
  } });
  assert.match(html, /Today’s rewards/);
  for (const amount of ["$0.00", "$5.00", "$7.50"]) assert.ok(html.includes(amount));
  for (const page of ["nodes", "licenses", "rewards", "bridge"]) assert.ok(html.includes('href="#/' + page + '"'));
  assert.doesNotMatch(html, /manage\.unetwork\.io|Projected|Next 30|licenses earning each day/);
});

test("native node details retain full identifiers and format uptime fractions", () => {
  const html = render("Nodes", { missing: [], data: {
    fleetSummary: [{ avgUptime: 0.975, bestUptime: 1, worstUptime: 0, boundLicenses: 1 }], daily: [],
    licensePerformance: [{ licenseId: "owned-license-full-identifier", nodeId: "owned-node-full-identifier", alias: "My node", uptime7d: 0.75, bound: true, leased: false, flagged: false, ups30dMicros: 13000000 }],
  } });
  for (const text of ["97.50%", "100.00%", "0.00%", "75.00%", "owned-license-full-identifier", "owned-node-full-identifier", "13.00"]) assert.ok(html.includes(text), text);
  assert.match(html, /<details/);
  assert.match(html, /<summary[^>]*>My node/);
  assert.doesNotMatch(html, /href="https:|Full statistics/);
});

test("node analytics exposes returned hourly incentives and withdrawal summaries", () => {
  const html = render("Nodes", { missing: [], data: {
    incentivesByHour: [{ hourUtc: 3, sumMicros: 1250000, allocationCount: 2 }],
    withdrawalsSummary: [{ totalWithdrawnMicros: 4000000, withdrawalCount: 2, avgWithdrawalMicros: 2000000, pendingMicros: 500000, pendingCount: 1, lastWithdrawalAt: "2026-09-12", lastWithdrawalMicros: 2000000 }],
    fleetSummary: [{ boundLicenses: 1, availableToLease: 2, ups24hMicros: 1000000, ups7dMicros: 7000000, ups30dMicros: 30000000, flaggedLicenses: 0, avgUptime: null, bestUptime: null, worstUptime: null }],
    daily: [], licensePerformance: [],
  } });
  for (const text of ["Hourly incentives", "Withdrawal summary", "24-hour rewards", "30-day rewards", "$1.25", "$4.00"]) assert.ok(html.includes(text), text);
  assert.match(html, /View hourly incentive data/);
  assert.doesNotMatch(html, /NaN|undefined|Invalid Date/);
});

test("native license history renders real projections with common periods and exact amounts", () => {
  const today = new Date().toISOString().slice(0, 10);
  const data = { source: "upstream", licenseId: "owned-license", days: 7, startDate: today, endDate: today, daily: [{ date: today, uptime: 0.975, amountMicros: "1", allocationCount: 2, buckets: ["Proof of Work", "CLI / Caller-ID", "Proof of Work"] }] };
  const html = render("LicenseHistoryContent", { data });
  assert.match(html, /Daily license uptime/);
  assert.match(html, /Reward &amp; uptime correlation/);
  assert.match(html, /License performance chart type/);
  assert.match(html, /Rewards \(USD\)/);
  assert.match(html, /97\.50%/);
  assert.match(html, /\$0\.00/);
  assert.match(html, /License daily history/);
  assert.match(html, /Task mix/);
  assert.match(html, /Proof of Work · 1 day/);
  assert.match(html, /Task buckets/);
  assert.match(html, /Performance analytics/);
  assert.match(html, /Window comparison/);
  assert.match(html, /Load the 30-day history/);
  assert.match(html, /Current earning streak/);
  assert.match(html, /Uptime coverage/);
  assert.match(html, /View top earning days/);
  assert.match(readFileSync(new URL("../src/components/license-history.tsx", import.meta.url), "utf8"), /1 day \(UTC\)/);
  assert.doesNotMatch(html, /aria-label="Chart period"|href="https:|NaN|undefined/);
  const empty = render("LicenseHistoryContent", { data: { ...data, daily: [] } });
  assert.match(empty, /No reward or uptime records returned/);
  assert.match(empty, /No daily records returned/);
  assert.match(empty, /history-empty-state/);
  assert.doesNotMatch(empty, /Performance analytics|Window comparison|Reward &amp; uptime correlation/);
  assert.doesNotMatch(empty, /<svg|>0\.00</);
});

test("Security and Settings distinguish failed sources from missing account data", () => {
  const data = { kyc: null, wallet: null, messaging: null };
  const security = render("Account", { data, settings: false, missing: ["kyc.status", "messaging.conversations"] });
  assert.match(security, /Verification status is temporarily unavailable/);
  assert.match(security, /Message counts are temporarily unavailable/);
  assert.doesNotMatch(security, /No verification status returned|Last verified|unread|conversations<\//);
  const settings = render("Account", { data, settings: true, missing: ["wallet.settings"] });
  assert.match(settings, /temporarily unavailable/);
  assert.doesNotMatch(settings, /Default share|Disabled/);
  assert.match(source, /<Account data=\{data\} missing=\{missing\}/);
});

test("all shared page surfaces distinguish loading, failure and partial success", () => {
  const base = { identity: "test", data: null, loading: false, error: null, partial: false, missing: [] };
  const children = () => createElement("p", null, "Loaded account data");
  assert.match(render("Surface", { value: { ...base, loading: true }, children }), /Loading your account/);
  const failed = render("Surface", { value: { ...base, error: "Account read failed" }, children });
  assert.match(failed, /Account read failed/); assert.doesNotMatch(failed, /Loaded account data/);
  const partial = render("Surface", { value: { ...base, data: {}, partial: true, missing: ["rewards.balance"] }, children });
  assert.match(partial, /Some records are temporarily unavailable/); assert.match(partial, /Available rewards/); assert.match(partial, /Loaded account data/);
  assert.doesNotMatch(partial, /rewards\.balance/);
});

const flushReads = () => new Promise(resolve => setImmediate(resolve));
test("a current unauthorized account read clears data and invalidates displayed sign-in", async () => {
  const states = []; let invalidations = 0;
  views.startResourceRead("account-a", async () => { throw new views.BffClientError("SIGN_IN_REQUIRED", 401); }, s => states.push(s), () => { invalidations++; });
  await flushReads();
  assert.equal(states[0].loading, true);
  assert.equal(states.at(-1).data, null);
  assert.match(states.at(-1).error, /session has ended/);
  assert.equal(invalidations, 1);
  assert.match(source, /setSession\(signedOutSession\);\s+setAuthErrorCode\(null\)/);
  // Every account-scoped resource read binds the revision and the session
  // invalidation. Keep the exact count so a newly added read or a dropped
  // binding both require an intentional test update.
  assert.equal((source.match(/revision, expireSession\)/g) ?? []).length, 7);
  assert.match(source, /<History[^>]*onUnauthorized=\{expireSession\}/);
});

test("canceled account reads cannot restore data or invalidate a newer account", async () => {
  for (const fails of [false, true]) {
    let resolveRead, rejectRead, invalidations = 0;
    const result = new Promise((resolve, reject) => { resolveRead = resolve; rejectRead = reject; });
    const states = [];
    const cancel = views.startResourceRead("old-account", () => result, s => states.push(s), () => { invalidations++; });
    cancel();
    if (fails) rejectRead(new views.BffClientError("SIGN_IN_REQUIRED", 401));
    else resolveRead({ state: "ok", data: { old: true }, sources: [] });
    await flushReads();
    assert.equal(states.length, 1);
    assert.equal(invalidations, 0);
  }
});

test("temporary read failures do not sign out a user; partial responses retain valid data", async () => {
  let invalidations = 0; const failed = [], partial = [];
  views.startResourceRead("account", async () => { throw new views.BffClientError("PROVIDER_TIMEOUT", 504); }, s => failed.push(s), () => { invalidations++; });
  views.startResourceRead("account", async () => ({ state: "partial", data: { balanceMicros: "1000000" }, sources: [{ id: "rewards.balance", state: "ok" }, { id: "rewards.withdrawals", state: "error" }] }), s => partial.push(s));
  await flushReads();
  assert.equal(invalidations, 0); assert.equal(failed.at(-1).data, null);
  assert.equal(partial.at(-1).partial, true);
  assert.equal(partial.at(-1).data.balanceMicros, "1000000");
  assert.deepEqual(partial.at(-1).missing, ["rewards.withdrawals"]);
});

test("page cleanup cancels its request and timeouts present a recoverable error", async () => {
  let signal; const states = [];
  const cancel = views.startResourceRead("old-page", received => { signal = received; return new Promise(() => {}); }, () => {});
  await flushReads();
  assert.equal(signal.aborted, false);
  cancel(); assert.equal(signal.aborted, true);
  views.startResourceRead("current-page", async () => { throw new views.BffClientError("BFF_READ_TIMEOUT", 504); }, state => states.push(state));
  await flushReads();
  assert.match(states.at(-1).error, /took too long/);
  assert.equal(states.at(-1).loading, false);
});

test("large earnings chart axes stay exact while using compact two-decimal USD labels", () => {
  const chart = render("Trend", { daily: [{ date: "2026-09-12", amountMicros: "9007199254740993123456" }] });
  assert.match(chart, /\$9\.01Q/);
  assert.doesNotMatch(chart, /NaN|Infinity|9007199254740993000000/);
});
