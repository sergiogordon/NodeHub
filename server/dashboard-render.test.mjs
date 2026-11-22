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
const source = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8") + "\nexport { buildFleetAnalytics } from './lib/fleet-analytics';\nexport { LicenseHistoryContent, UptimeTrend } from './components/license-history';\nexport { LicenseDetail } from './components/license-detail';\nexport { LicenseManagement } from './components/license-management';\nexport { EarningLicenses } from './components/earning-licenses';\nexport { EarningLicenseChart } from './components/earning-license-chart';\nexport { LicensePerformanceChart } from './components/license-performance-chart';\nexport { Trends } from './components/trends-workspace';\nexport { FleetPerformanceScan } from './components/fleet-performance-scan';\nexport { InsightsWorkspace } from './components/insights-workspace';\nexport { TaskAllocationView } from './components/tasks-workspace';\nexport { DispenserWorkspace } from './components/dispenser-workspace';\nexport { MessagesWorkspace } from './components/messages-workspace';\nexport { MessageBroadcastPanel } from './components/messages-broadcast';\nexport { NetworkIncentivesWorkspace } from './components/network-incentives-workspace';";
const groupOverrideBundle = await build({
  stdin: { contents: "export { createGroupOverrideDraft } from './components/dispenser-workspace';", loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", loader: { ".css": "empty" }, external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const groupOverrideCompiled = { exports: {} };
new Function("require", "module", "exports", groupOverrideBundle.outputFiles[0].text)(createRequire(import.meta.url), groupOverrideCompiled, groupOverrideCompiled.exports);
const sourceWithRewardAnalytics = source + "\nexport { CommunityManagerWorkspace } from './components/community-manager';\n" + "\nexport { LicenseMessaging } from './components/license-messaging';\nexport { RewardAnalytics } from './components/reward-analytics';\nexport { AutomationWorkspace } from './components/automation-workspace';\nexport { RewardReviewWorkspace } from './components/reward-review-workspace';\nexport { buildRewardAnalytics } from './lib/reward-analytics';\nexport { DailyAllocationsContext, DailyAllocationsProvider, DAILY_ALLOCATIONS_SURFACES, visibleDailyAllocations, settledDailyAllocations } from './components/daily-allocations-provider';\nexport { buildDailyAllocationSeries, parseDailyAllocations } from './lib/daily-allocations';";
const shellSource = readFileSync(new URL("../src/components/dashboard-shell.tsx", import.meta.url), "utf8");
const themeSource = readFileSync(new URL("../src/lib/theme.ts", import.meta.url), "utf8");
const bootstrapSource = readFileSync(new URL("../src/theme-bootstrap.ts", import.meta.url), "utf8");
const indexSource = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const bundle = await build({
  stdin: { contents: sourceWithRewardAnalytics + "\nexport { DataTable, Pagination, RecordDetails, Rewards, Licenses, Nodes, Bridge, Account, Surface, ConnectAccountCard, startResourceRead, DashboardShell };\nexport { Trend } from './components/earnings-trend';\nexport { Overview } from './components/overview-dashboard';\nexport { LicenseHistory } from './components/license-history';\nexport { LicenseInventory } from './components/license-inventory';\nexport { NetworkAnalytics } from './components/network-analytics';\nexport { WorkspaceActions } from './components/workspace-actions';\nexport { LunaSettings } from './components/luna-settings';\nexport { SettingsWorkspace } from './components/settings-workspace';\nexport { AccountPlanSummary } from './components/account-plan-summary';\nexport { ConnectionStatus } from './components/account-connection';\nexport { BffClientError } from './lib/bff-client';\nexport { ThemeToggle } from './components/theme-toggle';", loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", loader: { ".css": "empty" }, external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const policyBundle = await build({
  stdin: { contents: source, loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", loader: { ".css": "empty" }, external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const policyCompiled = { exports: {} };
new Function("require", "module", "exports", policyBundle.outputFiles[0].text)(createRequire(import.meta.url), policyCompiled, policyCompiled.exports);
const networkBundle = await build({
  stdin: { contents: source + "\nexport { NetworkIncentivesDetail } from './components/network-incentives-workspace';", loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", loader: { ".css": "empty" }, external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const networkCompiled = { exports: {} };
new Function("require", "module", "exports", networkBundle.outputFiles[0].text)(createRequire(import.meta.url), networkCompiled, networkCompiled.exports);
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
  LunaSettings: compiled.exports.LunaSettings,
  AutomationWorkspace: compiled.exports.AutomationWorkspace,
  RewardReviewWorkspace: compiled.exports.RewardReviewWorkspace,
  AccountPlanSummary: compiled.exports.AccountPlanSummary,
};
const views = compiled.exports;
const render = (view, props) => renderToStaticMarkup(createElement(views[view], props));

test("new wallet group overrides start from all authenticated wallet defaults", () => {
  const walletDefaults = { sharePercentage: 45, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false };
  const draft = groupOverrideCompiled.exports.createGroupOverrideDraft("owned-group", walletDefaults);
  assert.ok(draft);
  assert.deepEqual(draft, { groupId: "owned-group", ...walletDefaults });
  const ownerChangesOnlyShare = { ...draft, sharePercentage: 60 };
  assert.deepEqual(ownerChangesOnlyShare, { groupId: "owned-group", sharePercentage: 60, durationMonths: 12, minUptimePercentage: 50, marketplaceOn: false });
  assert.equal(groupOverrideCompiled.exports.createGroupOverrideDraft("owned-group", null), null);
});

// The Licenses page renders one complete cached catalog plus a live overlay, so
// every synthetic render here has to hand it both halves and a snapshot phase.
const inventoryProps = ({ licenses = [], groups = [], providerTotal = licenses.length, indexedAt = null, data, loading = false, error = null, phase = "ready", progress = null, refreshing = false, ...rest } = {}) => ({
  snapshot: { data: data === undefined ? { licenses, groups, providerTotal, indexedAt } : data, loading, error },
  snapshotStatus: { phase, progress, refreshing },
  onRefreshInventory() {},
  ...rest,
});

// License Pass reads the same authoritative catalog as Licenses instead of a
// second paginated provider page, so its synthetic renders share that shape.
const dispenserProps = ({ licenses = [], summary = null, providerTotal = licenses.length, indexedAt = null, data, loading = false, error = null, phase = "ready", progress = null, refreshing = false, ...rest } = {}) => ({
  snapshot: { data: data === undefined ? { licenses, summary, providerTotal, indexedAt } : data, loading, error },
  snapshotStatus: { phase, progress, refreshing },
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
  assert.equal((shellSource.match(/<ConnectionStatus state=\{connection\}/g) ?? []).length, 1); // header only; the sidebar copy was a duplicate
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
  // One demo indicator: the badge. The session label, wallet line and footer
  // no longer repeat it.
  assert.equal((html.match(/Demo data/g) ?? []).length, 1);
  assert.doesNotMatch(html, /Demo session|Synthetic fixture data|Local fixture/);
  assert.match(html, /aria-label="Exit demo session"/);
});

test("operator canvas shade follows the accent instead of a fixed green wash", () => {
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  const shellStart = css.indexOf(".app-shell {");
  const shellEnd = css.indexOf(".shell-layout {");
  const shell = css.slice(shellStart, shellEnd);
  assert.match(shell, /--canvas-shade:\s*color-mix\(in srgb, var\(--accent\) 8%, transparent\)/);
  assert.match(shell, /radial-gradient\(1200px 500px at 88% -10%, var\(--canvas-shade\), transparent 64%\)/);
  assert.match(shell, /--app-bg:\s*var\(--shell-canvas\)/);
  assert.doesNotMatch(shell, /#(?:0b8f4e|3fe08a|4ade80|050706|0a0d0b|eafff2)/i);
  assert.match(css, /--shell-canvas:\s*#f6f6f5;/);
  assert.match(css, /--shell-canvas:\s*#060606;/);
  assert.match(shell, /--text-strong:\s*#f4f4f4;/);
  assert.doesNotMatch(shellSource, /bg-\[var\(--app-bg\)\]/);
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
  // Without the account allocation read the chart falls back to the provider's
  // daily statistics. The rolling 24H license overlay is gone, and the missing
  // per-day count and pending split stay unavailable instead of becoming zero.
  const fallback = render("Trend", { daily: [{ date: today, amountMicros: "1000000" }] });
  assert.match(fallback, /Earnings trend/);
  assert.match(fallback, /Returned days/);
  assert.match(fallback, /data-chart-day="/);
  assert.match(fallback, /role="button"/);
  // The interactive chart is a group, not an image: role="img" would hide the
  // per-day buttons from the accessibility tree.
  assert.match(fallback, /role="group" aria-label="Daily rewards for [^"]*Each day is a selectable button\."/);
  assert.match(fallback, /Earning license count unavailable for this UTC day/);
  assert.doesNotMatch(fallback, /Earning licenses \(24H\)|Latest licenses earning|data-chart-pending=|Pending/);
  const table = render("DataTable", { label: "Payout history", headers: ["Date", "Rewards"], rows: [[today, "0.000001"]] });
  assert.match(table, /aria-label="Payout history"/);
  assert.equal((table.match(/scope="col"/g) ?? []).length, 2);
});

test("account allocation days stack pending on the unlocked bar and line the true UTC-day count", t => {
  // The chart reads its own `new Date()` for the "today so far" label, so a real
  // UTC midnight landing between building this fixture and rendering it would
  // flip that assertion. Freeze the clock for this test; node:test restores it
  // when the test finishes.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-06-15T12:00:00.000Z") });
  t.after(() => t.mock.timers.reset());
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(today + "T00:00:00.000Z") - 86400000).toISOString().slice(0, 10);
  const allocations = {
    source: "upstream",
    daily: [
      { date: yesterday, totalMicros: "3000000", unlockedMicros: "3000000", pendingMicros: "0", licenseCount: 12 },
      { date: today, totalMicros: "5000000", unlockedMicros: "2000000", pendingMicros: "3000000", licenseCount: 5 },
    ],
    coverage: { state: "complete", basis: "completedAt-utc-day", fetchedAt: today + "T03:00:00.000Z", firstDate: yesterday, lastDate: today, allocationCount: 40 },
  };
  const html = renderToStaticMarkup(createElement(views.DailyAllocationsContext.Provider, {
    value: { resource: { identity: "test-account", data: allocations, loading: false, error: null, partial: false, missing: [] }, refresh() {} },
  }, createElement(views.Trend, { daily: [] })));
  assert.match(html, /Earnings trend/);
  assert.doesNotMatch(html, /Earnings &amp; earning licenses/);
  assert.match(html, /chart-legend-swatch-pending/);
  assert.match(html, /Pending \$3\.00/);
  assert.match(html, new RegExp('data-chart-pending="' + today + '"'));
  assert.match(html, /Licenses earning/);
  assert.match(html, /Earning licenses \(UTC day\): 5/);
  assert.match(html, /today so far/);
  assert.match(html, /Daily totals with pending split out/);
  assert.doesNotMatch(html, /Unavailable|not stacked/);
});

test("the allocation read warms at sign-in and belongs to one account only", () => {
  assert.deepEqual([...views.DAILY_ALLOCATIONS_SURFACES].sort(), ["Insights", "Nodes", "Overview", "Trends"]);
  // These surfaces do not consume chart data directly; startup now warms it for navigation.
  for (const surface of ["Settings", "Security", "Messages", "Licenses", "Tasks", "License Pass", "Bridge"]) assert.equal(views.DAILY_ALLOCATIONS_SURFACES.has(surface), false);
  // The signed-in application owns warming independently of the active route.
  assert.match(readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8"), /enabled=\{authenticated\}/);
  // The provider still guards signed-out accounts and reuses settled data.
  assert.match(readFileSync(new URL("../src/components/daily-allocations-provider.tsx", import.meta.url), "utf8"), /if \(!scoped \|\| !enabled \|\| settled\) return;/);
});

test("a cached allocation result is keyed to its own account and revision", () => {
  const loaded = { identity: "account-a:3:0", data: { source: "upstream", daily: [], coverage: {} }, loading: false, error: null, partial: false, missing: [] };
  assert.equal(views.visibleDailyAllocations(loaded, "account-a:3:0", true), loaded);
  // A result for another account, another revision, or a signed-out session is
  // never shown as if it belonged to the current one.
  assert.equal(views.visibleDailyAllocations(loaded, "account-b:3:0", true), null);
  assert.equal(views.visibleDailyAllocations(loaded, "account-a:4:0", true), null);
  assert.equal(views.visibleDailyAllocations(loaded, "account-a:3:0", false), null);
  // A finished read is reused when the operator walks to Settings and back; a
  // failed, partial, or still-loading one is not.
  assert.equal(views.settledDailyAllocations(loaded, "account-a:3:0"), true);
  for (const override of [{ loading: true }, { error: "nope" }, { partial: true }, { data: null }]) {
    assert.equal(views.settledDailyAllocations({ ...loaded, ...override }, "account-a:3:0"), false);
  }
  assert.equal(views.settledDailyAllocations(loaded, "account-b:3:0"), false);
});

test("a signed allocation day keeps its numbers and is drawn as an unstacked outline", () => {
  const today = new Date().toISOString().slice(0, 10);
  const allocations = {
    source: "synthetic-fixture",
    daily: [{ date: today, totalMicros: "-500000", unlockedMicros: "-800000", pendingMicros: "300000", licenseCount: 3 }],
    coverage: { state: "complete", basis: "completedAt-utc-day", fetchedAt: today + "T03:00:00.000Z", firstDate: today, lastDate: today, allocationCount: 9 },
  };
  const html = renderToStaticMarkup(createElement(views.DailyAllocationsContext.Provider, {
    value: { resource: { identity: "test-account", data: allocations, loading: false, error: null, partial: false, missing: [] }, refresh() {} },
  }, createElement(views.Trend, { daily: [] })));
  assert.match(html, new RegExp('data-chart-pending-unstacked="' + today + '"'));
  assert.doesNotMatch(html, new RegExp('data-chart-pending="' + today + '"'));
  assert.match(html, /signed adjustment/);
  assert.match(html, /Earning licenses \(UTC day\): 3/);
});

test("an allocation read from an earlier day is a partial day at read, never today", () => {
  const today = new Date().toISOString().slice(0, 10);
  const past = new Date(Date.parse(today + "T00:00:00.000Z") - 3 * 86400000).toISOString().slice(0, 10);
  const allocations = {
    source: "upstream",
    daily: [{ date: past, totalMicros: "1000000", unlockedMicros: "1000000", pendingMicros: "0", licenseCount: 7 }],
    coverage: { state: "complete", basis: "completedAt-utc-day", fetchedAt: past + "T09:00:00.000Z", firstDate: past, lastDate: past, allocationCount: 7 },
  };
  const html = renderToStaticMarkup(createElement(views.DailyAllocationsContext.Provider, {
    value: { resource: { identity: "test-account", data: allocations, loading: false, error: null, partial: false, missing: [] }, refresh() {} },
  }, createElement(views.Trend, { daily: [] })));
  assert.match(html, /partial day at read/);
  assert.match(html, /still open when this read ran/);
  assert.doesNotMatch(html, /today so far/);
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
  assert.match(detail, /role="tablist"/);
  assert.equal((detail.match(/role="tab"/g) ?? []).length, 4);
  assert.equal((detail.match(/role="tabpanel"/g) ?? []).length, 4);
  assert.match(detail, /aria-selected="true"/);
  assert.match(detail, /aria-controls="license-detail-panel-overview"/);
  assert.doesNotMatch(detail, /aria-pressed="true"/);
  assert.match(detail, /Lease management/);
  assert.match(detail, /Workspace actions/);
  assert.match(detail, /owned-fu…tifier/);
  assert.doesNotMatch(detail, /owned-full-node-identifier|<details|Loading license history/);
  const detailSource = readFileSync(new URL("../src/components/license-detail.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(detailSource, /window\.addEventListener\(["']keydown/);
  assert.match(detailSource, /role="tab"/);
  assert.match(detailSource, /Masked display/);
  const editable = render("LicenseDetail", { license, onBack() {}, onAliasSaved() {}, historyContext: { identity: "test-account", revision: 0, onUnauthorized() {} } });
  assert.match(editable, /Edit alias/);
  assert.match(editable, /Guarded/);
  assert.match(editable, /license-alias-inline/);
  assert.doesNotMatch(editable, /license=owned-full-license-identifier/);
  assert.match(editable, /license=lr_[A-Za-z0-9]+/);
  assert.doesNotMatch(editable, /Confirm alias change|Alias saved/); // no write or success before user interaction
  assert.match(readFileSync(new URL("../src/components/license-alias-editor.tsx", import.meta.url), "utf8"), /Live save unavailable/);
  const inventory = render("LicenseInventory", inventoryProps({ licenses: [license] }));
  assert.match(inventory, /Open license My device/);
  assert.match(inventory, /Rewards · 24H/);
  assert.match(inventory, /aria-pressed="true">24H<\/button>/);
  assert.match(inventory, /role="table"/);
  // The default table is the reduced seven-column set: select, identity,
  // status, uptime/health, rewards, lease end, and open.
  assert.equal((inventory.match(/role="columnheader"/g) ?? []).length, 7);
  assert.equal((inventory.match(/role="cell"/g) ?? []).length, 7);
  for (const header of [">License<", ">Status<", ">Uptime / health<", ">Lease end<"]) assert.ok(inventory.includes(header), header);
  // Device metadata, the split, pending allocations, and provider identifiers
  // left the row for the full license workspace. The empty inspector and
  // unsupported action controls are gone from the default surface.
  assert.doesNotMatch(inventory, /Phone|UNO \/ ULO|>Pending<|Last check-in \(snapshot\)|Quick inspector|Set alias|Review lease|Message ULO|Evaluate|Create leases|Group actions|More filters|14D|90D/);
  assert.doesNotMatch(inventory, /Focused license inspector/);
  assert.match(inventory, /name="license-search"/);
  assert.doesNotMatch(inventory, /Add to pool/);
  assert.match(inventory, /Inventory data freshness/);
  const waitingForScan = render("LicenseInventory", inventoryProps({ licenses: [license], scan: { resource: null, data: null, requested: false, refresh() {}, cancel() {} } }));
  assert.match(waitingForScan, /Fleet scan/);
  assert.match(waitingForScan, /Full fleet rewards/);
  assert.match(waitingForScan, /Complete 24H, 7D, and 30D per-license report/);
  assert.match(waitingForScan, /The read-only scan runs alongside the catalog/);
  const unaliased = render("LicenseInventory", inventoryProps({ licenses: [{ ...license, id: "0x0123456789abcdef", alias: null }] }));
  assert.match(unaliased, /0x01…cdef/);
  assert.doesNotMatch(unaliased, /Unnamed License/);
  const report = {
    source: "upstream", totalLicenses: 1, coverage: "complete",
    startedAt: "2026-09-23T05:29:00.000Z", fetchedAt: "2026-09-23T05:30:00.000Z",
    rows: [{ licenseId: "0x0123456789abcdef", nodeId: "node-a", alias: null, leased: false, bound: true, flagged: false, uptime7d: 0.95, ups24hMicros: 1000000, ups7dMicros: 7000000, ups30dMicros: 30000000, upsAllMicros: 50000000, groups: null }],
  };
  const scan = { data: report, requested: true, refresh() {}, cancel() {}, resource: { identity: "test-account:0:fleet-performance", data: report, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] } };
  const reported = render("LicenseInventory", inventoryProps({ licenses: [{ ...license, id: "0x0123456789abcdef", alias: null }], scan }));
  assert.match(reported, /\$1\.00/);
  assert.match(reported, /Fleet scan · /);
  assert.match(reported, /Full fleet · received Sep 23, 2026, 5:30 AM UTC/);
  const selected30d = render("LicenseInventory", inventoryProps({ licenses: [{ ...license, id: "0x0123456789abcdef", alias: null }], scan, workingState: { query: "", sortBy: "alias", selectedIds: [], rewardWindow: "30d" } }));
  assert.match(selected30d, /Rewards · 30D/);
  assert.match(selected30d, /\$30\.00/);
  const rewardReport = {
    source: "upstream", totalLicenses: 2, coverage: "complete",
    startedAt: "2026-09-23T05:29:00.000Z", fetchedAt: "2026-09-23T05:30:00.000Z",
    rows: [
      { licenseId: "low-reward", alias: "Low reward", leased: false, bound: true, flagged: false, uptime7d: 0.9, ups24hMicros: 1000000, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0, groups: null },
      { licenseId: "high-reward", alias: "High reward", leased: false, bound: true, flagged: false, uptime7d: 0.2, ups24hMicros: 9000000, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0, groups: null },
    ],
  };
  const rewardScan = { data: rewardReport, requested: true, refresh() {}, cancel() {}, resource: { identity: "test-account:0:fleet-performance", data: rewardReport, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] } };
  const rewardOrder = render("LicenseInventory", inventoryProps({ licenses: [{ ...license, id: "low-reward", alias: "Low reward" }, { ...license, id: "high-reward", alias: "High reward" }], scan: rewardScan }));
  assert.ok(rewardOrder.indexOf("High reward") < rewardOrder.indexOf("Low reward"), "default order is highest 24H rewards first");
  assert.match(rewardOrder, /aria-sort="descending"/);
  assert.match(rewardOrder, /Sort by 24H rewards, lowest first/);
  assert.match(rewardOrder, /Highest 24H rewards/);
  const inspectorSource = readFileSync(new URL("../src/components/license-inspector.tsx", import.meta.url), "utf8");
  assert.match(inspectorSource, /aria-label="Focused license inspector"/);
  assert.doesNotMatch(inspectorSource, /Set alias|Review lease|Message ULO|Evaluate|Pending|UNO \/ ULO/);
  // Returning from License Pass re-seeds exactly the rows this account handed
  // off, and an ID the catalog no longer holds is dropped instead of selected.
  const returned = render("LicenseInventory", inventoryProps({ licenses: [license, { ...license, id: "other-license", alias: "Other device" }], initialSelectedIds: [license.id] }));
  // React 19 SSR emits the aria-* attribute before `checked`.
  assert.match(returned, /<input type="checkbox" aria-label="Select My device" checked=""\/>/);
  assert.match(returned, /1 selected/);
  assert.match(returned, /Add to pool/);
  assert.doesNotMatch(returned, /Focused license inspector/);
  const aliased = render("LicenseInventory", inventoryProps({ licenses: [license], verifiedAliases: { [license.id]: "Renamed device" } }));
  assert.match(aliased, /Renamed device/);
  assert.doesNotMatch(render("LicenseInventory", inventoryProps({ licenses: [license], initialSelectedIds: ["gone-license"] })), /checked=""/);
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
  assert.match(ready, /aria-colcount="7"/);
  assert.match(ready, /aria-rowindex="13"/);
  assert.doesNotMatch(ready, /aria-busy/);
  assert.match(ready, /12 of 12 licenses shown/);
  assert.match(ready, /Select all 12 licenses matching the current filters/);
  assert.match(ready, /The inventory scrolls inside its own frame/);
  assert.doesNotMatch(ready, /class="license-table-scroll-note"/);
  assert.doesNotMatch(ready, /aria-label="Licenses pagination"/);
  // Live leased/flagged values, not the snapshot's, drive counts and badges.
  // Available and Unassigned carry their own explicit counts beside them.
  assert.match(ready, /Available<span class="license-chip-count">0<\/span>/);
  assert.match(ready, /Unassigned<span class="license-chip-count">0<\/span>/);
  assert.match(ready, /Leased<span class="license-chip-count">1<\/span>/);
  assert.match(ready, /Flagged<span class="license-chip-count">1<\/span>/);
  assert.match(ready, />Flagged</);
  // Uptime and the check-in stay readable in their own column. Snapshot and
  // live-overlay provenance are disclosed once in the freshness row instead of
  // appending a collision-prone "snapshot" suffix to every check-in cell.
  assert.match(ready, /50\.00%/);
  assert.match(ready, /Check-in [^<]*<\/span><\/div>/);
  assert.doesNotMatch(ready, /Check-in [^<]*· snapshot/);
  assert.match(ready, /Inventory data freshness/);
  assert.match(ready, /Snapshot captured/);
  assert.match(ready, /Live overlay Live refresh/);
  const seeded = render("LicenseInventory", inventoryProps({
    data: {
      licenses: rows,
      groups: [],
      providerTotal: rows.length,
      indexedAt: "2026-09-14T04:00:00.000Z",
      coverage: { state: "complete", indexedCount: rows.length, providerTotal: rows.length, indexedAt: "2026-09-14T04:00:00.000Z", detailsComplete: false, indexing: { indexedCount: 0, providerTotal: rows.length } },
    },
    progress: { indexedCount: 0, providerTotal: rows.length },
    refreshing: true,
  }));
  assert.match(seeded, /License IDs remain visible while detailed health data finishes/);
  assert.match(seeded, /license IDs are loaded while detailed health and device metadata finishes indexing/);
  assert.ok((seeded.match(/disabled=""/g) ?? []).length >= 7);
  const building = render("LicenseInventory", inventoryProps({ licenses: rows, phase: "building", refreshing: true, progress: { indexedCount: 40, providerTotal: 5005 } }));
  assert.match(building, /aria-busy="true"/);
  assert.match(building, /Indexing 40 of 5,005 licenses/);
  assert.equal((building.match(/role="row"/g) ?? []).length, rows.length + 1);
  // A walked prefix paints its rows under a loading catalog. The single status
  // line names the walked count against the provider's own total, and the
  // freshness note says the loaded records - not a complete snapshot - stay
  // visible, so nothing on the page claims the account is whole.
  assert.match(building, /Indexing 40 of 5,005 licenses… The loaded records remain visible while it finishes\./);
  assert.doesNotMatch(building, /complete snapshot remains visible/);
  assert.match(building, /license-table-footer"><span>12 of 12 licenses shown so far<\/span>/);
  assert.match(building, /All returned<span class="license-chip-count">—<\/span>/);
  assert.match(building, /stat-rail-label">Total inventory<\/p><p class="stat-rail-value break-all tabular-nums">—<\/p>/);
  assert.match(building, /Snapshot still loading/);
  assert.doesNotMatch(building, /complete account catalog and check-ins are reused until rebuild/);
  assert.doesNotMatch(building, /Search all 12 licenses/);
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

test("large license inventories mount a bounded virtual window", () => {
  const rows = Array.from({ length: 5005 }, (_, index) => ({
    id: `license-${index}`,
    alias: `Inventory ${index}`,
    isBound: index % 2 === 0,
    isLeased: index % 3 === 0,
    validationLastSuccessAt: "2026-09-14T04:00:00.000Z",
  }));
  const html = render("LicenseInventory", inventoryProps({ licenses: rows, indexedAt: "2026-09-14T04:00:00.000Z" }));
  assert.match(html, /data-virtualized="true"/);
  assert.match(html, /aria-rowcount="5006"/);
  assert.match(html, /5,005 of 5,005 licenses shown/);
  const mountedRows = html.match(/role="row"/g) ?? [];
  assert.ok(mountedRows.length < 60, `virtualized render mounted ${mountedRows.length} rows`);
});

test("Licenses hands an account-scoped selection to License Pass without a second catalog read", () => {
  const inventorySource = readFileSync(new URL("../src/components/license-inventory.tsx", import.meta.url), "utf8");
  // The handoff lives in App state, is keyed by identity, and never survives a
  // reload; the same complete snapshot hook serves both routes.
  assert.ok(source.includes("const [handoffState, setHandoffState] = useState<DistributionHandoff>(() => ({ identity, sessionKey, licenseIds: [] }))"));
  assert.ok(source.includes("onSelectionChange={updateHandoffSelection}"));
  assert.ok(source.includes("const handoff = handoffState.identity === identity && handoffState.sessionKey === sessionKey ? handoffState : { identity, sessionKey, licenseIds: [] }"));
  assert.ok(source.includes("const inventoryActive = authenticated"));
  assert.ok(source.includes("enabled: inventoryActive"));
  // The 20-row paginated catalog is no longer read for License Pass.
  assert.ok(!source.includes("const licenses = useResource("), "Messages uses the paginated inbox, not a license catalog read");
  assert.ok(!source.includes('["License Pass", "Messages"].includes(active)'));
  assert.ok(source.includes("initialSelectedIds={handoff.licenseIds} onPrepareDistribution={prepareDistribution}"));
  assert.ok(source.includes("handoff={handoff} onRemoveLicenseId={removeHandoffLicense}"));
  assert.ok(source.includes("const fleet = useFleetPerformanceScan("));
  assert.ok(source.includes("const pendingRewardsReady = useDeferredRouteRead(pendingRewardsActive)"));
  assert.ok(source.includes("useResource(pendingRewardsReady, pendingLicenseRewardsLoader"));
  assert.doesNotMatch(source, /const fleetLoader = useCallback/);
  assert.ok(source.includes("licenseWorkingState"));
  assert.ok(source.includes("parseLicenseViewState"));
  assert.ok(source.includes("replaceLicenseViewState"));
  assert.match(inventorySource, /LICENSE_VIRTUALIZATION_THRESHOLD/);
  assert.match(inventorySource, /useInventoryVirtualWindow/);
  // The handoff is now an admin shortcut into durable pool configuration.
  assert.ok(inventorySource.includes("Add to pool"));
  assert.ok(inventorySource.includes("durable dispenser pool"));
  assert.doesNotMatch(inventorySource, /pendingRewards|evaluationByLicense|onEvaluate|ActionDialog|groupQuery|advancedOpen/);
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
  assert.match(sourceText, /function formatReportedDate/);
  assert.match(sourceText, /\["Lease start", formatReportedDate\(lease\?\.startAt\)\]/);
  assert.match(sourceText, /\["Lease end", formatReportedDate\(lease\?\.endAt\)\]/);
  assert.match(sourceText, /settings\?\.marketplaceOn == null \? "Not reported"/);
  assert.match(sourceText, /current\.partial \|\| current\.error/);
  assert.match(sourceText, /ManagementActions/);
  assert.match(sourceText, /<details open className="license-management-actions/);
  assert.match(sourceText, /Management actions: revoke, extend, settings/);
  assert.match(sourceText, /ChevronRight/);
  assert.match(sourceText, /Guarded/);
  assert.match(sourceText, /Lease extension duration/);
  assert.match(sourceText, /Owner action/);
  assert.match(sourceText, /Provider price/);
  assert.match(sourceText, /Extend lease now/);
  assert.match(sourceText, /I reviewed Unetwork’s pricing and terms outside NodeHub/);
  assert.match(sourceText, /provider’s committed expiry calculation was not available for read-only verification/);
  assert.match(sourceText, /contact Unetwork support before trying again/);
  assert.match(sourceText, /min="0" max="100" step="1"/);
  assert.match(sourceText, /min="1" max="12" step="1"/);
  assert.match(sourceText, /Review settings change/);
  assert.match(sourceText, /Current and proposed lease settings/);
  assert.match(sourceText, />Current<\/th>/);
  assert.match(sourceText, />Proposed<\/th>/);
  assert.match(sourceText, /Irreversible/);
  assert.match(sourceText, /Type REVOKE LEASE to confirm this irreversible revoke/);
  assert.match(sourceText, /Revoke lease now/);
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

test("earning-license observations stay with the fleet views and out of the Rewards records page", () => {
  // PR #3 removed the complete-fleet earning-license scan from Rewards, so the
  // account reward page no longer mounts it.
  assert.match(source, /shouldRenderDeferredEarningLicenses\(authenticated, active, insightsState\.view\)/);
  assert.doesNotMatch(source, /\[\"Rewards\", \"Nodes\", \"Network Incentives\"\]\.includes\(active\)/);
  // The complete-fleet earning-license scan stays in the fleet views. Trends
  // reads the same complete scan as an observation but never starts it.
  assert.match(source, /<DeferredEarningLicenses/);
  assert.doesNotMatch(readFileSync(new URL("../src/components/trends-workspace.tsx", import.meta.url), "utf8"), /<EarningLicenses/);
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

test("network Insights detail keeps only hourly and withdrawal evidence", () => {
  const policy = policyCompiled.exports.shouldRenderDeferredEarningLicenses;
  assert.equal(policy(true, "Insights", "network"), false);
  assert.equal(policy(true, "Insights", "overview"), true);
  assert.equal(policy(true, "Nodes", "network"), true);
  const html = renderToStaticMarkup(createElement(networkCompiled.exports.NetworkIncentivesDetail, {
    statistics: {
      source: "synthetic-fixture",
      fetchedAt: "2026-09-16T10:00:00.000Z",
      incentivesByHour: [{ hourUtc: 9, sumMicros: 1000000, allocationCount: 2 }],
      withdrawalsSummary: [{ totalWithdrawnMicros: 2000000, withdrawalCount: 1, avgWithdrawalMicros: 2000000, pendingMicros: 0, pendingCount: 0, lastWithdrawalAt: "2026-09-15T10:00:00.000Z", lastWithdrawalMicros: 2000000 }],
      fleetSummary: [], licenseDaily: [], daily: [], licensePerformance: [],
    },
  }));
  assert.match(html, /Hourly incentives/);
  assert.match(html, /Withdrawal summary/);
  assert.doesNotMatch(html, /Earning licenses|Earnings &amp; earning licenses|Reward patterns/);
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
  for (const label of ["Analysis summary", "What changed", "Data quality", "Fleet evidence", "Current snapshot only", "Open Nodes to run full fleet analysis"]) assert.match(insights, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(insights, /Analyze full fleet/);
  assert.match(insights, /Rewards · 7D/);
  assert.match(insights, /\$7\.00/); // The provider's current 7D window stays visible even when the prior comparison is withheld.
  for (const label of ["Signal coverage", "Attribution boundary", "Insight actions", "Fleet performance highlights"]) assert.doesNotMatch(insights, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(insights, /279|3691|Android|iOS/);
  const completeScan = { source: "upstream", totalLicenses: 3, coverage: "complete", startedAt: today + "T11:59:00.000Z", fetchedAt: today + "T12:00:00.000Z", rows: [
    { licenseId: "license-a", nodeId: "node-a", alias: "Alpha", uptime7d: 0.98, ups24hMicros: 1000000, ups7dMicros: 120000000, ups30dMicros: 200000000, upsAllMicros: 400000000, leased: true, bound: true, flagged: false },
    { licenseId: "license-b", nodeId: "node-b", alias: "Beta", uptime7d: 0.95, ups24hMicros: 500000, ups7dMicros: 60000000, ups30dMicros: 100000000, upsAllMicros: 200000000, leased: false, bound: true, flagged: false },
    { licenseId: "license-c", nodeId: "node-c", alias: "Gamma", uptime7d: 0.42, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 1000000, leased: true, bound: false, flagged: true },
  ] };
  const scannedInsights = render("InsightsWorkspace", { summary, summaryMissing: [], statistics, identity: "test-account", revision: 0, onUnauthorized() {}, scan: { resource: { identity: "test-account:0:fleet-performance", data: completeScan, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] }, data: completeScan, requested: true, refresh() {}, cancel() {} } });
  for (const label of ["Top contributors", "Needs investigation", "Alpha", "Gamma", "latest complete ownership-checked scan"]) assert.match(scannedInsights, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.doesNotMatch(scannedInsights, /href="#\/nodes\?license=license-[abc]/);
  const unknownScan = { ...completeScan, rows: [{ ...completeScan.rows[2], ups7dMicros: null }] };
  const unknownInsights = render("InsightsWorkspace", { summary, summaryMissing: [], scan: { data: unknownScan, requested: true, resource: null, refresh() {}, cancel() {} } });
  const exceptions = unknownInsights.split("Needs investigation")[1].split("</a>")[0];
  assert.match(exceptions, /Unavailable/);
  assert.doesNotMatch(exceptions, /\$0\.00/);
  assert.match(unknownInsights, /No usable 7D reward rows were returned/);
  assert.match(unknownInsights, /1 license has unavailable 7D rewards/);

  assert.match(scannedInsights, /href="#\/nodes\?license=lr_[A-Za-z0-9]+/);
  assert.doesNotMatch(scannedInsights, /Current returned performance page only/);

  // The two families the provider pays on today: Caller ID Testing, and the
  // baseline Telemetry family, which is what a row with no task key means.
  const taskRows = [{ id: "allocation-1", taskKey: "cli_task", licenseId: null, createdAt: today + "T12:00:00.000Z", amountMicros: "1200000", availableAt: null }, { id: "allocation-2", taskKey: null, licenseId: null, createdAt: today + "T12:00:00.000Z", amountMicros: "400000", availableAt: null }];
  const loadingTasks = render("TaskAllocationView", { range: "all", report: null, reportLoading: true, rows: [], page: 1, pageCount: 1, total: 0, listLoading: true, taskKey: "all", status: "all", query: "", masked: false, onRange() {}, onPage() {}, onTask() {}, onStatus() {}, onQuery() {}, onExport() {} });
  assert.match(loadingTasks, /Loading task totals/);
  assert.match(loadingTasks, /Current Central Time day/);
  assert.doesNotMatch(loadingTasks, /Unverified/);
  assert.doesNotMatch(loadingTasks, /filter this provider page/);
  const walked = render("TaskAllocationView", { range: "all", reportLoading: false, rows: taskRows, page: 1, pageCount: 1, total: 2, listLoading: false, taskKey: "all", status: "all", query: "", masked: false, onRange() {}, onPage() {}, onTask() {}, onStatus() {}, onQuery() {}, onExport() {}, report: { state: "ready", source: "upstream", timeZone: "America/Chicago", fetchedAt: today + "T12:00:00.000Z", chartNote: "Central Time weeks, Monday start", summary: { earnedMicros: "1600000", pendingMicros: "0", totalMicros: "1600000", allocationCount: 2, nextUnlockAt: null }, families: [{ key: "cli_task", label: "Caller ID Testing", allocationCount: 1, totalMicros: "1200000", pendingMicros: "0", earnedMicros: "1200000", licenseCount: 1 }, { key: "__telemetry__", label: "Extended Telemetry", allocationCount: 1, totalMicros: "400000", pendingMicros: "0", earnedMicros: "400000", licenseCount: 1 }], series: [{ key: "2026-10-19", label: "Week of Oct 19", stacks: [{ key: "cli_task", label: "Caller ID Testing", micros: "1200000" }, { key: "__telemetry__", label: "Extended Telemetry", micros: "400000" }] }] } });
  assert.match(walked, /Caller ID Testing/); assert.match(walked, /Extended Telemetry/);
  assert.match(walked, /title="Allocations in this Central Time window/);
  assert.match(walked, /tasks-share-track/);
  assert.match(walked, /\$1\.20/); assert.match(walked, /\$0\.40/);
  const pendingTasks = render("TaskAllocationView", { range: "all", reportLoading: false, page: 1, pageCount: 1, total: 1, listLoading: false, taskKey: "all", status: "all", query: "", masked: false, onRange() {}, onPage() {}, onTask() {}, onStatus() {}, onQuery() {}, onExport() {}, rows: [{ id: "allocation-pending", taskKey: null, licenseId: "license-1", createdAt: today + "T12:00:00.000Z", amountMicros: "340000", availableAt: "2099-01-02T00:00:00.000Z" }], report: { state: "ready", source: "upstream", timeZone: "America/Chicago", fetchedAt: today + "T12:00:00.000Z", summary: { earnedMicros: "0", pendingMicros: "340000", totalMicros: "340000", allocationCount: 1, nextUnlockAt: "2099-01-02T00:00:00.000Z" }, families: [], series: [] } });
  assert.match(pendingTasks, /Pending unlock/); assert.match(pendingTasks, /Jan 2, 2099/); assert.match(pendingTasks, /license-1/);
  const accountPendingTasks = render("TaskAllocationView", { range: "all", reportLoading: false, rows: [], page: 1, pageCount: 1, total: 0, listLoading: false, taskKey: "all", status: "all", query: "", masked: false, onRange() {}, onPage() {}, onTask() {}, onStatus() {}, onQuery() {}, onExport() {}, report: { state: "ready", source: "upstream", timeZone: "America/Chicago", fetchedAt: "2026-09-17T02:00:00.000Z", summary: { earnedMicros: "14016580000", pendingMicros: "24440000", totalMicros: "14041020000", allocationCount: 86243, nextUnlockAt: null }, families: [], series: [] } });
  assert.match(accountPendingTasks, /Total earned/); assert.match(accountPendingTasks, /\$14,016\.58/);
  assert.match(accountPendingTasks, /Pending unlock/); assert.match(accountPendingTasks, /\$24\.44/);
  assert.match(accountPendingTasks, /86\.2K/);
  const unknownFamily = render("TaskAllocationView", { range: "all", reportLoading: false, page: 1, pageCount: 1, total: 1, listLoading: false, taskKey: "all", status: "all", query: "", masked: false, onRange() {}, onPage() {}, onTask() {}, onStatus() {}, onQuery() {}, onExport() {}, rows: [{ id: "allocation-unknown", taskKey: "snr_roaming", licenseId: null, createdAt: today + "T12:00:00.000Z", amountMicros: "1000", availableAt: null }], report: { state: "ready", source: "upstream", timeZone: "America/Chicago", fetchedAt: today + "T12:00:00.000Z", summary: { earnedMicros: "1000", pendingMicros: "0", totalMicros: "1000", allocationCount: 1, nextUnlockAt: null }, families: [{ key: "snr_roaming", label: "S&R Roaming", allocationCount: 1, totalMicros: "1000", pendingMicros: "0", earnedMicros: "1000", licenseCount: 0 }], series: [] } });
  assert.match(unknownFamily, /S&amp;R Roaming/); assert.doesNotMatch(unknownFamily, /Unverified/);
  const taskSource = readFileSync(new URL("../src/components/tasks-workspace.tsx", import.meta.url), "utf8");
  assert.match(taskSource, /Retry allocation records/);
  assert.match(taskSource, /parseTasksViewState/); assert.match(taskSource, /replaceTasksViewState/); assert.match(taskSource, /onQuery/);
  assert.match(source, /onLoadingChange=\{setTaskLoading\}/);

  const dispenserSource = readFileSync(new URL("../src/components/dispenser-workspace.tsx", import.meta.url), "utf8")
    + readFileSync(new URL("../src/components/dispenser-onboarding.tsx", import.meta.url), "utf8")
    + readFileSync(new URL("../src/components/dispenser-operator.tsx", import.meta.url), "utf8");
  const licensePass = render("DispenserWorkspace", dispenserProps({ indexedAt: today + "T11:00:00.000Z", summary: { totalLicensesCount: 2, leasedLicensesCount: 1 }, licenses: [{ id: "license-1", alias: "Primary", isLeased: false, isBound: true }, { id: "license-2", alias: "Leased", isLeased: true }] }));
  assert.match(licensePass, /Loading durable dispenser configuration/); assert.match(dispenserSource, /Pass settings/); assert.match(dispenserSource, /Pool inventory/); assert.match(dispenserSource, /Dispenser activity/);
  assert.match(dispenserSource, /Pools are exclusive/); assert.match(dispenserSource, /Each pass has its own terms, token and exclusive license pool/);
  assert.doesNotMatch(licensePass, /Prepare local draft|Publishing unavailable|Build a license pass/);
  assert.match(dispenserSource, /getLicensePasses/); assert.match(dispenserSource, /updateScopedLicensePass/); assert.match(dispenserSource, /reconcileLicensePass/);
  for (const label of ["Cancel edits", "Allowed site origins (optional)", "Lifetime hard issuance limit", "UNO", "ULO", "Stop new requests at", "Pause pass", "Go live", "Create my dispenser", "Copy for your AI agent", "Manual setup", "The copied prompt uses a placeholder, not the token shown here", "Set the token directly in your site's server secret environment"]) assert.ok(dispenserSource.includes(label), label);
  assert.doesNotMatch(dispenserSource, /Download as \.md|Integration reference|Rotate to reveal a new token/);
  assert.doesNotMatch(dispenserSource, /Back to onboarding/);
  assert.match(dispenserSource, /Configured in pool/); assert.match(dispenserSource, /Currently allocatable/);
  assert.match(dispenserSource, /isCompleteLicenseSnapshot/); assert.match(dispenserSource, /resolveLicensePassHandoff/); assert.match(dispenserSource, /useLicenseDirectorySearch/); assert.match(dispenserSource, /LicenseDirectoryPagination/);
  assert.match(dispenserSource, /selected from Licenses/); assert.match(dispenserSource, /different account/); assert.match(dispenserSource, /complete account inventory is still being built/);
  assert.match(dispenserSource, /Search the provider directory to inspect a license/); assert.match(dispenserSource, /complete snapshot/);
  const loadingHandoff = render("DispenserWorkspace", dispenserProps({ data: { licenses: [], coverage: { state: "building", detailsComplete: false } }, handoff: { identity: "wallet-a", licenseIds: ["license-ready"] }, historyContext: { identity: "wallet-a", revision: 1, onUnauthorized() {} } }));
  assert.match(loadingHandoff, /Loading durable dispenser configuration/);
  assert.match(readFileSync(new URL("../src/components/messages-workspace.tsx", import.meta.url), "utf8"), /aria-controls=\{active \? "message-target-results"/);

  // Messages keeps one honest status line per read: a signed-out summary is
  // never rendered as "no messages".
  const messages = render("MessagesWorkspace", { data: { messaging: { conversationCount: 2, unreadCount: 1, lastMessageAt: today + "T12:00:00.000Z" }, optedIn: true }, missing: [] });
  assert.match(messages, /Search all licenses by alias or ID/);
  assert.match(messages, /Support inbox/);
  assert.match(messages, /Needs reply/); assert.match(messages, /Waiting/); assert.match(messages, /All conversations/);
  assert.doesNotMatch(messages, /unread reported by account summary/);
  assert.doesNotMatch(messages, /2 conversations|Last activity|Message counts are unavailable|Messaging status/);

  const incentives = render("NetworkIncentivesWorkspace", { summary, summaryMissing: [], statistics, statisticsMissing: [], earningCounts: null });
  assert.match(incentives, /Network incentives summary/); assert.match(incentives, /Hourly incentives/); assert.match(incentives, /Read-only by design/);
});

test("Messages is an inbox-first triage workspace with inspectable evidence and a separate broadcast mode", () => {
  const today = new Date().toISOString().slice(0, 10);
  const historyContext = { identity: "wallet-a", revision: 1, onUnauthorized() {} };
  const licensePage = {
    source: "upstream",
    groups: [],
    licenses: [{ id: "license-1", alias: "Leased node", isLeased: true, leaseTo: "2028-09-01" }],
    pagination: { page: 1, pageSize: 20, returnedCount: 1, totalCount: 1, nextPage: null, unavailable: false },
  };
  const inbox = render("MessagesWorkspace", {
    data: { messaging: { conversationCount: 2, unreadCount: 1, lastMessageAt: today + "T12:00:00.000Z" }, optedIn: true },
    missing: [],
    licenses: licensePage,
    historyContext,
  });
  // The default state is a support inbox, not a two-panel picker plus a
  // centered placeholder. Search leads; the provider page is a fallback.
  assert.match(inbox, /data-message-mode="inbox"/);
  assert.match(inbox, /aria-label="Support inbox"/);
  assert.match(inbox, /<h2>Messages<\/h2>/);
  assert.doesNotMatch(inbox, /message-inbox-summary|message-inbox-kicker/);
  assert.doesNotMatch(inbox, /Your next conversation starts here/);
  // Exactly one mode renders: the conversation and broadcast panels are absent
  // while the inbox is open, so an account-wide send is never reviewed beside a
  // one-to-one reply.
  assert.doesNotMatch(inbox, /aria-label="Conversation with the selected operator"/);
  assert.doesNotMatch(inbox, /aria-label="Broadcast to ULOs"/);
  assert.match(inbox, /Search all licenses by alias or ID/);
  assert.match(inbox, /<details class="message-browse-disclosure">/);
  assert.match(inbox, /Browse leased operators/);
  assert.match(inbox, /Leased node/);
  assert.ok(inbox.indexOf("Search all licenses by alias or ID") < inbox.indexOf("Browse leased operators"), "search must lead the browse fallback");
  // The inbox has explicit operational filters and a manual account-wide scan;
  // it does not imply that the current provider page is the whole queue.
  for (const label of ["Needs reply", "Waiting", "All conversations", "Prepare all drafts", "Refresh inbox"]) assert.match(inbox, new RegExp(label.replace(/[.*+?^${}()|[\\]\\]/g, "\\$&")));
  assert.match(inbox, /Recent conversations load automatically when connected/);
  assert.doesNotMatch(inbox, /Reply triage queue|Prepare replies for this queue|Current page · max 12|does not scan thousands of licenses/);
  const workspaceSource = readFileSync(new URL("../src/components/messages-workspace.tsx", import.meta.url), "utf8");
  assert.match(workspaceSource, /data-message-mode=\{mode\}/);
  assert.match(workspaceSource, /setMode\(mode === "broadcast" \? "inbox" : "broadcast"\)/);
  assert.match(workspaceSource, /aria-controls=\{active \? "message-target-results"/);

  // A failed account summary must not erase the inbox, and it must not read as
  // a definite empty account.
  const accountDown = render("MessagesWorkspace", {
    data: null,
    missing: ["messaging.conversations"],
    accountError: "These records could not be loaded. Refresh to try again.",
    onRetryAccount() {},
    licenses: licensePage,
    historyContext,
  });
  assert.match(accountDown, /Account summary is unavailable; the conversation workspace can still be used/);
  assert.match(accountDown, /Retry summary/);
  assert.match(accountDown, /aria-label="Support inbox"/);

  // Assist evidence is inspectable, escalation is explicit, archived threads
  // stay visible, and a failed revalidation keeps the last good conversation.
  const messagingSource = readFileSync(new URL("../src/components/license-messaging.tsx", import.meta.url), "utf8");
  assert.match(messagingSource, /<summary>Draft details<\/summary>/);
  assert.match(messagingSource, /<h4>Reply context<\/h4>/);
  assert.match(messagingSource, /assist\.limitations/);
  assert.match(messagingSource, /This issue needs Unetwork support/);
  assert.match(messagingSource, /escalation\.destination/);
  assert.match(messagingSource, /Nothing has been sent to Unetwork yet/);
  assert.match(messagingSource, /Archived/);
  assert.match(messagingSource, /refreshError/);
  assert.match(messagingSource, /\{ previous: resultRef\.current \}/);
  assert.doesNotMatch(messagingSource, /\{ previous: result\.current \}/);
  assert.match(messagingSource, /Suggest reply/); assert.match(messagingSource, /Use suggestion/);
  // Automatic preparation, copy-only delivery, and explicit send confirmation
  // are exercised by scripts/message-drafting-browser-check.mjs.

  // Broadcast is its own mode: the panel names the audience before any draft,
  // shows exclusions, and gates the final send behind a native dialog.
  const broadcast = render("MessageBroadcastPanel", { identity: "wallet-a", revision: 1, onUnauthorized() {}, onClose() {} });
  assert.match(broadcast, /aria-label="Broadcast to eligible ULOs"/);
  assert.match(broadcast, /Who should receive this broadcast/);
  assert.match(broadcast, /Every eligible ULO/);
  assert.match(broadcast, /Bound licenses with messaging/);
  assert.match(broadcast, /Broadcast message/);
  assert.match(broadcast, /Review broadcast/);
  const broadcastSource = readFileSync(new URL("../src/components/messages-broadcast.tsx", import.meta.url), "utf8");
  assert.match(broadcastSource, /<ModalWindow/);
  assert.match(readFileSync(new URL("../src/components/modal-window.tsx", import.meta.url), "utf8"), /<dialog/);
  assert.match(broadcastSource, /aria-label="Confirm broadcast"/);
  assert.match(broadcastSource, /Confirm exact broadcast message/);
  assert.match(broadcastSource, /Inspect exclusions/);
  assert.match(broadcastSource, /Continue to final confirmation/);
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
    earningCounts: { source: "upstream", totalLicenses: 1, last24h: 1, last7Days: 2, last30Days: 3, coverage: "complete", basis: "positive-net-rewards", startedAt: today + "T11:59:00.000Z", fetchedAt: today + "T12:00:00.000Z", history: [{ date: today, observedAt: today + "T12:00:00.000Z", totalLicenses: 1, last24h: 1, last7Days: 2, last30Days: 3 }] },
    statistics: {
      fleetSummary: [{ avgUptime: 0.975, bestUptime: 1, worstUptime: 0 }],
      incentivesByHour: [],
      withdrawalsSummary: [],
      licensePerformance: [{ licenseId: "owned-license", alias: "Primary node", uptime7d: 0.975, ups7dMicros: 7000000 }],
    },
    historyContext: { identity: "test-account", revision: 0, onUnauthorized() {} },
  });
  // Trends leads with one historical chart plus its own range controls.
  assert.match(html, /Rewards history/);
  assert.match(html, /role="group" aria-label="Rewards range"/);
  assert.match(html, /Earnings trend/);
  assert.doesNotMatch(html, /Trend summary|Fleet uptime snapshot|Fleet performance highlights|Whole-fleet analytics|Top 7D rewards|Lowest reported uptime/);
  // A per-license historical drilldown stays first-class and searchable.
  assert.match(html, /Search licenses by alias or license ID/);
  assert.match(html, /role="combobox"/);
  assert.match(html, /aria-describedby|aria-controls="[^"]*-list"/);
  assert.match(html, /Selected license/);
  assert.match(html, /Primary node/);
  assert.match(html, /owned-license/);
  assert.match(html, /License history/);
  // Earning-license data is an explicit complete-scan observation, never a
  // provider-native daily series and never backfilled.
  assert.match(html, /Earning-license observations/);
  assert.match(html, /Missing scan dates are never backfilled/);
  assert.match(html, /View 1 scan observation/);
  assert.match(html, /Run full analysis in Insights|View 1 scan observation/);
  assert.doesNotMatch(html, /Calculate earning counts|Analyze all licenses|Scanning all licenses/);
  // Derived analytics stay secondary and collapsed behind Reward patterns.
  assert.match(html, /Reward patterns/);
  assert.doesNotMatch(html, /manage\.unetwork\.io|NaN|undefined/);
  const trendsSource = readFileSync(new URL("../src/components/trends-workspace.tsx", import.meta.url), "utf8");
  assert.match(trendsSource, /role="listbox"/);
  assert.match(trendsSource, /role="option"/);
  assert.match(trendsSource, /"ArrowDown" \|\| event\.key === "ArrowUp"/);
  assert.match(trendsSource, /earningsRangeToOperatorWindow/);
  assert.doesNotMatch(trendsSource, /<EarningLicenses|<FleetPerformanceScan|<PerformanceHighlights|<NetworkAnalytics|MetricStrip/);
});

test("explicit fleet analysis controls remain available on other routes", () => {
  const html = render("FleetPerformanceScan", { identity: "test-account", revision: 0, onUnauthorized() {} });
  const sourceText = readFileSync(new URL("../src/components/fleet-performance-scan.tsx", import.meta.url), "utf8");
  assert.match(html, /Full fleet analysis/);
  assert.match(html, /Analyze full fleet/);
  assert.match(html, /Optional complete performance scan/);
  for (const text of ["Checking every owned performance page", "current returned page remains the fallback", "prior complete result remains visible"]) assert.match(sourceText, new RegExp(text));
  assert.doesNotMatch(html, /Scan observed|View all scanned performance rows|NaN|undefined/);
});

test("fleet scan refresh states retain only the last complete result", () => {
  const complete = {
    source: "upstream", totalLicenses: 1, coverage: "complete",
    startedAt: "2026-09-16T12:00:00.000Z", fetchedAt: "2026-09-16T12:01:00.000Z",
    rows: [{ licenseId: "license-a", nodeId: "node-a", alias: "Alpha", uptime7d: 0.9, ups24hMicros: 1000000, ups7dMicros: 2000000, ups30dMicros: 3000000, upsAllMicros: 4000000, leased: false, bound: true, flagged: false }],
  };
  const retained = { resource: { identity: "test-account:0:fleet-performance", data: complete, loading: true, refreshing: true, error: null, refreshError: null, partial: false, missing: [] }, data: complete, requested: true, refresh() {}, cancel() {} };
  const loading = render("FleetPerformanceScan", { identity: "test-account", revision: 0, analysis: retained, onUnauthorized() {} });
  assert.match(loading, /Scanning full fleet/);
  assert.match(loading, /prior complete result remains visible/);
  assert.doesNotMatch(loading, /Scanned licenses|Alpha/);

  const partial = render("FleetPerformanceScan", { identity: "test-account", revision: 0, analysis: { ...retained, resource: { ...retained.resource, loading: false, refreshing: false, partial: true } }, onUnauthorized() {} });
  assert.match(partial, /latest scan did not prove complete coverage/);
  assert.match(partial, /prior complete result remains visible/);
  assert.doesNotMatch(partial, /Scanned licenses/);

  const failed = render("FleetPerformanceScan", { identity: "test-account", revision: 0, analysis: { resource: { identity: "test-account:0:fleet-performance", data: null, loading: false, refreshing: false, error: "The scan failed.", refreshError: null, partial: false, missing: [] }, data: null, requested: true, refresh() {}, cancel() {} }, onUnauthorized() {} });
  assert.match(failed, /The scan failed\./);
  assert.match(failed, /current returned page remains the fallback/);
  assert.doesNotMatch(failed, /Scanned licenses|Alpha/);
});

test("partial rewards keep balances unavailable and never fabricate a zero or a chart", () => {
  const result = render("Rewards", { missing: ["rewards.balance", "rewards.allocations-summary", "rewards.daily-statistics", "rewards.withdrawals"], data: {
    balanceMicros: null, pendingMicros: null, recordedMicros: null, daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: null },
  } });
  assert.match(result, /Reward balances/);
  assert.match(result, /Lifetime recorded rewards/);
  assert.match(result, /Temporarily unavailable/);
  assert.match(result, /No reward balances have been returned for this account yet/);
  assert.doesNotMatch(result, />0\.00<|\$0\.00|No earnings recorded|Earnings trend|Reward performance profile|Reward workspace/);
});

test("Rewards keeps the provider window it owns and leaves the duplicated windows to Overview", () => {
  const html = render("Rewards", { missing: [], data: {
    balanceMicros: "340000000", pendingMicros: "2500000", recordedMicros: "440000000",
    rewardWindows: { todayMicros: "1000000", thisWeekMicros: "7000000", last7DaysMicros: "9000000" },
    daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: null },
  } });
  for (const label of ["Available rewards", "Pending rewards", "Lifetime recorded rewards", "This week (UTC)"]) assert.ok(html.includes(label), label);
  for (const amount of ["$340.00", "$2.50", "$440.00", "$7.00"]) assert.ok(html.includes(amount), amount);
  // The account 24H and 7D totals and the daily series are owned by Overview and
  // Trends, so Rewards must not repeat them.
  assert.doesNotMatch(html, /Today \(UTC\)|Last 7 days|Daily rewards for 30D|Reward workspace/);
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
  const overview = render("Overview", { data: summary, missing: [] });
  for (const label of ["Fleet licenses", "24H rewards", "7D rewards", "Total Rewards"]) assert.ok(overview.includes(label), label);
  assert.doesNotMatch(overview, /Active licenses|NETWORK HEALTH/);
  assert.ok(overview.includes("<title>" + today + ": $1.00 rewards</title>"), "Chart tooltips must contain accessible text");
  assert.match(overview, /7D · UTC/);
  assert.match(overview, /aria-label="Overview chart period"/);
  assert.match(overview, /aria-pressed="true"[^>]*>7D/);
  for (const label of ["30D", "90D", "All time"]) assert.ok(overview.includes(`>${label}</button>`));
  assert.doesNotMatch(overview, /aria-label="Chart period"|Earnings chart type|Earnings view|View earnings data/);
  assert.match(overview, /USD reward value/);
  assert.doesNotMatch(overview, /NaN|undefined|Invalid Date|NDX|manage\.unetwork\.io/);
  const rewards = render("Rewards", { data: summary, missing: [] });
  assert.match(rewards, /340\.00/);
  assert.match(rewards, /This week \(UTC\)/);
  assert.match(rewards, /USD reward value/);
  assert.doesNotMatch(rewards, /NaN|undefined|Invalid Date|NDX|manage\.unetwork\.io/);
  // PR #3: the reward profile and the account earnings trend left Rewards for
  // the interpretation and history surfaces, so no chart renders here.
  assert.doesNotMatch(rewards, /Daily rewards for 30D|Reward performance profile|Earnings view|Reward workspace|chart-panel|chart-hit-area/);
  const nodeScan = { source: "upstream", totalLicenses: 1, coverage: "complete", startedAt: today + "T12:00:00.000Z", fetchedAt: today + "T12:01:00.000Z", rows: [{ licenseId: "test-license", alias: "Test license", nodeId: "test-node-1", groups: [], bound: true, leased: false, flagged: false, uptime7d: 0.75, ups24hMicros: 1000000, ups7dMicros: 7000000, ups30dMicros: 12000000, upsAllMicros: 50000000 }] };
  const nodes = render("Nodes", { missing: [], historyContext: { identity: "test-account" }, scan: { resource: { identity: "test-account:0:fleet-performance", data: nodeScan, loading: false, error: null, partial: false, missing: [] }, data: nodeScan, requested: true, refresh() {}, cancel() {} } });
  assert.match(nodes, /Rewards by node/); assert.match(nodes, /Node reward totals/); assert.match(nodes, /test-node-1/); assert.match(nodes, /\$7\.00/);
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
  assert.match(licenses, /Test inventory/); assert.doesNotMatch(licenses, /Test group/); assert.match(licenses, /Search all 3 licenses by alias or last 4/); assert.match(licenses, /Filter licenses by status/); assert.match(licenses, /Sort licenses/); assert.match(licenses, /Highest uptime/);
  assert.match(licenses, /Export/); assert.match(licenses, /Inventory data freshness/); assert.match(licenses, /Snapshot captured/); assert.doesNotMatch(licenses, /Prepare distribution/); assert.doesNotMatch(licenses, /Refresh full fleet/);
  const bridge = render("Bridge", { data: { configuredChainCount: 2, transitAssetCount: 0, requestCount: 1, requests: [{ createdAt: today, srcChainId: 1, dstChainId: 2, licenseCount: 1, status: "Completed" }] } });
  assert.match(bridge, /1 → 2/); assert.match(bridge, /Completed/); assert.match(bridge, /Read-only\. NodeHub shows bridge requests and networks/);
  assert.doesNotMatch(bridge, /not supported in NodeHub yet/);
  const bridgeRaw = render("Bridge", { data: { configuredChainCount: 1, transitAssetCount: 0, requestCount: 1, chains: [{ chainId: 0, name: "", bridgeAddress: "0xabc", claimRequired: false }], requests: [{ requestId: "r1", createdAt: "2026-09-13T12:00:00Z", srcChainId: 0, dstChainId: 2, licenseCount: 1, status: "requested", assetKind: "license", amountOwedWei: "1234567890123456789" }] } });
  assert.match(bridgeRaw, />Requested</); assert.match(bridgeRaw, /1,234,567,890,123,456,789 wei/); assert.match(bridgeRaw, /Sep 13, 2026, 12:00 PM/); assert.match(bridgeRaw, /Chain ID unavailable/); assert.doesNotMatch(bridgeRaw, /Chain 0/);
  const data = { kyc: { status: "verified", verifiedAt: today }, wallet: { licenseLeaseDefaultSharePercentage: 45, licenseLeaseDefaultDurationMonths: 12, licenseLeaseDefaultMinUptimePercentage: 60, licenseMarketplaceOn: false }, messaging: { unreadCount: 2, conversationCount: 4 } };
  const security = render("Account", { data, settings: false });
  assert.match(security, /Verified/); assert.match(security, /2 unread messages/); assert.match(security, /href="#\/messages"/);
  assert.doesNotMatch(security, /To read a conversation|conversations<\//);
  const wallet = "0x1234567890abcdef1234567890abcdef12345678";
  const live = render("Account", { data, settings: false, session: { authenticated: true, walletAddress: wallet, expiresAt: "2026-12-01T10:30:00Z", providerSession: { status: "reconnect_required" } }, onSignOut: () => {} });
  assert.match(live, /0x1234…5678/); assert.match(live, /aria-label="Copy full wallet address"/); assert.match(live, /Dec 1, 2026/); assert.match(live, /Reconnect required/); assert.match(live, />Sign out</);
  assert.doesNotMatch(live, /Remember|Demo wallet/);
  const demoSecurity = render("Account", { data, settings: false, session: { authenticated: true, demo: true, walletAddress: null, expiresAt: null }, onSignOut: () => {} });
  assert.match(demoSecurity, /Demo wallet/); assert.match(demoSecurity, />Exit demo</); assert.doesNotMatch(demoSecurity, /Copy full wallet address|Session expires/);
  const settings = render("Account", { data, settings: true });
  assert.match(settings, /45%/); assert.match(settings, /12 months/); assert.match(settings, /60%/); assert.match(settings, /Disabled/);
  assert.match(settings, /Owner share \(UNO\)|Operator \(ULO\) receives 55%/);
  assert.match(settings, /Review changes/);
});

test("empty account pages do not fabricate activity or balances", () => {
  const summary = { balanceMicros: null, pendingMicros: null, recordedMicros: null, daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: null } };
  const pages = [
    ["Rewards", { data: summary, missing: [] }, /No reward balances have been returned/],
    ["Nodes", { data: { fleetSummary: [], daily: [], licensePerformance: [] }, missing: [] }, /A complete scan is needed before node totals can be calculated/],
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

test("overview adds total rewards and earning licenses without misleading active or network health cards", () => {
  const html = render("Overview", { missing: [], data: {
    balanceMicros: "1250000", recordedMicros: "20000000", pendingMicros: "2000000",
    rewardWindows: { todayMicros: "1", thisWeekMicros: "5000000", last7DaysMicros: "7500000" },
    daily: [], withdrawals: [], bridge: { transitAssetCount: 0 },
    licenseSummary: { totalLicensesCount: 8, activeLicensesCount: 5, leasedLicensesCount: 4, boundLicensesCount: 3, recentlyValidLicensesCount: 2 },
  } });
  for (const label of ["Fleet licenses", "24H rewards", "7D rewards", "Total Rewards"]) assert.ok(html.includes(label), label);
  // The default Overview no longer carries the Earning licenses tile; it stays in the metric library.
  assert.doesNotMatch(html, /Active licenses|NETWORK HEALTH|>Earning licenses</);
  assert.ok(html.indexOf("Available rewards") < html.indexOf("Fleet summary"));
  for (const label of ["Available rewards", "Pending rewards", "Lifetime recorded rewards"]) assert.ok(html.includes(label));
  for (const value of ["$1.25", "$2.00", "$3.25", "$20.00", "$0.00", "$7.50"]) assert.ok(html.includes(value), value);
  for (const page of ["nodes", "rewards"]) assert.ok(html.includes('href="#/' + page + '"'), page);
  assert.doesNotMatch(html, /href="#\/licenses\?status=flagged"/);
  assert.doesNotMatch(html, /signal-ticker|Recent payouts|Operator shortcuts|Your network/);
  assert.doesNotMatch(html, /manage\.unetwork\.io|Projected|Next 30|licenses earning each day/);
  const healthy = render("Overview", { missing: [], data: { balanceMicros: null, recordedMicros: null, pendingMicros: null, daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: 0 } }, statistics: { licensePerformance: [] }, statisticsMissing: [] });
  assert.match(healthy, /Checking current account and reward-review status/);
  assert.doesNotMatch(healthy, /All clear/);
  assert.doesNotMatch(healthy, /attention-footnote/);
  const fleetError = render("Overview", { missing: [], statisticsError: "Fleet read failed", data: { balanceMicros: null, recordedMicros: null, pendingMicros: null, daily: [], withdrawals: [], licenseSummary: null, bridge: { transitAssetCount: 0 } } });
  assert.match(fleetError, /Fleet signals are unavailable/);
  assert.match(fleetError, /Open Nodes/);
});

test("overview keeps missing values unavailable and only opens bridge activity that exists", () => {
  const base = { balanceMicros: null, recordedMicros: null, pendingMicros: null, daily: [], withdrawals: [], licenseSummary: null };
  const unavailable = render("Overview", { missing: ["licenses.uno-summary", "rewards.allocations-summary"], data: { ...base, rewardWindows: undefined, bridge: { transitAssetCount: null } } });
  for (const label of ["Fleet licenses", "24H rewards", "7D rewards", "Total Rewards"]) assert.ok(unavailable.includes(label), label);
  assert.doesNotMatch(unavailable, /Active licenses|NETWORK HEALTH/);
  // Every primary KPI stays "—" instead of becoming a fabricated zero.
  // The extra mark is the default 1D average card, which has no complete-day
  // license counts in this render.
  assert.equal((unavailable.match(/>—<\/p>/g) ?? []).length, 8); // one fewer since the Earning licenses tile left the default
  assert.equal((unavailable.match(/Average per earning license, complete days only/g) ?? []).length, 1);
  assert.match(unavailable, /data-window="1D"/);
  assert.doesNotMatch(unavailable, /href="#\/bridge"/);
  assert.match(unavailable, /Some account data needs a retry/);

  const active = render("Overview", { missing: [], statisticsMissing: [], data: { ...base, rewardWindows: undefined, bridge: { transitAssetCount: 2 } }, statistics: { licensePerformance: [{ flagged: true, bound: true, leased: false, uptime7d: 0.5, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0 }] } });
  assert.match(active, /1 flagged license returned/);
  assert.match(active, /2 assets in transit/);
  assert.match(active, /href="#\/licenses\?[^\"]*status=flagged/);
  assert.ok(active.includes('href="#/bridge"'));
  const many = render("Overview", { missing: [], data: { ...base, pendingMicros: "5000", rewardWindows: undefined, bridge: { transitAssetCount: 2 } }, statistics: { licensePerformance: [{ flagged: true, uptime7d: 0 }, { flagged: true, uptime7d: 0.4 }, { flagged: false, uptime7d: 0 }] } });
  assert.match(many, /2 flagged licenses returned/);
  assert.match(many, /2 licenses report 0% uptime/);
  assert.ok(many.includes('<span class="attention-count">4</span>'));
  // Highest severity first: flagged (urgent), zero uptime (review), then the
  // informational pending and transit items.
  const severityOrder = ["flagged licenses returned", "report 0% uptime", "Pending rewards are waiting", "assets in transit"].map(text => many.indexOf(text));
  assert.deepEqual(severityOrder, [...severityOrder].sort((a, b) => a - b));
  assert.ok(severityOrder.every(index => index >= 0), "every attention item must render");

  // A performance source the read reports as missing must not become a flagged
  // or uptime conclusion, and the freshness line only appears when it is real.
  const partial = render("Overview", { missing: [], statisticsMissing: ["statistics.license-performance"], data: { ...base, rewardWindows: undefined, bridge: { transitAssetCount: 0 } }, statistics: { licensePerformance: [{ flagged: true, bound: true, leased: false, uptime7d: 0, ups24hMicros: 0, ups7dMicros: 0, ups30dMicros: 0, upsAllMicros: 0 }] } });
  assert.match(partial, /Fleet performance is only partially returned/);
  assert.match(partial, /Flagged and uptime signals are missing/);
  assert.doesNotMatch(partial, /flagged license returned|report 0% uptime/);

  const fresh = render("Overview", { missing: [], dataUpdatedAt: "2026-09-13T12:00:00Z", statisticsUpdatedAt: "2026-09-13T13:30:00Z", demo: true, data: { ...base, rewardWindows: undefined, bridge: { transitAssetCount: 0 } } });
  assert.match(fresh, /Account summary · Sep 13, 2026/);
});

test("Nodes groups complete scan rewards by node and exposes the returned node identifier", () => {
  const scan = { source: "upstream", totalLicenses: 1, coverage: "complete", startedAt: "2026-09-16T12:00:00.000Z", fetchedAt: "2026-09-16T12:01:00.000Z", rows: [{ licenseId: "owned-license-full-identifier", nodeId: "owned-node-full-identifier", alias: "My node", uptime7d: 0.75, bound: true, leased: false, flagged: false, ups24hMicros: 1000000, ups7dMicros: 7500000, ups30dMicros: 13000000, upsAllMicros: 25000000 }] };
  const html = render("Nodes", { missing: [], historyContext: { identity: "test-account" }, scan: { resource: { identity: "test-account:0:fleet-performance", data: scan, loading: false, error: null, partial: false, missing: [] }, data: scan, requested: true, refresh() {}, cancel() {} } });
  for (const text of ["Rewards by node", "Node reward totals", "owned-node-full-identifier", "$7.50"]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /75\.00%|href="https:|Full statistics/);
});

test("Nodes groups complete owned scans and withholds page-scoped fleet signals", () => {
  const scan = {
    source: "upstream", totalLicenses: 2, coverage: "complete",
    startedAt: "2026-09-16T12:00:00.000Z", fetchedAt: "2026-09-16T12:01:00.000Z",
    rows: [
      { licenseId: "license-a", nodeId: "node-a", alias: "Alpha", uptime7d: 0.98, ups24hMicros: 1000000, ups7dMicros: 120000000, leased: true, bound: true, flagged: false },
      { licenseId: "license-b", nodeId: "node-b", alias: "Beta", uptime7d: 0, ups24hMicros: 0, ups7dMicros: 0, leased: true, bound: false, flagged: true },
    ],
  };
  const html = render("Nodes", { missing: [], data: { fleetSummary: [], daily: [], licensePerformance: [] }, scan: { resource: { identity: "test-account:0:fleet-performance", data: scan, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [] }, data: scan, requested: true, refresh() {}, cancel() {} } });
  for (const text of ["Updated Sep 16", "Refresh", "Node reward totals", "node-a", "node-b", "$120.00", "$0.00"]) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /Current page ·|Needs review|0% uptime/);
});

test("Nodes does not derive node totals from page-scoped analytics or withdrawals", () => {
  const html = render("Nodes", { missing: [], data: {
    incentivesByHour: [{ hourUtc: 3, sumMicros: 1250000, allocationCount: 2 }],
    withdrawalsSummary: [{ totalWithdrawnMicros: 4000000, withdrawalCount: 2, avgWithdrawalMicros: 2000000, pendingMicros: 500000, pendingCount: 1, lastWithdrawalAt: "2026-09-12", lastWithdrawalMicros: 2000000 }],
    fleetSummary: [{ boundLicenses: 1, availableToLease: 2, ups24hMicros: 1000000, ups7dMicros: 7000000, ups30dMicros: 30000000, flaggedLicenses: 0, avgUptime: null, bestUptime: null, worstUptime: null }],
    daily: [], licensePerformance: [],
  } });
  assert.match(html, /A complete scan is needed before node totals can be calculated/);
  assert.match(html, /Run a complete fleet scan to group licenses and calculate rewards for each node/);
  assert.doesNotMatch(html, /Hourly incentives|Withdrawal summary|View hourly incentive data|\$1\.25|\$4\.00|Operate the fleet/);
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
  assert.doesNotMatch(security, /No verification status returned|Last verified|unread|conversations<\//);
  const passedWithoutDate = render("Account", { data: { kyc: { status: "passed", verifiedAt: null }, wallet: null, messaging: null }, settings: false, missing: ["messaging.conversations"] });
  assert.match(passedWithoutDate, /Verification date was not returned/);
  assert.doesNotMatch(passedWithoutDate, /Last verified: —/);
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
  // Every account-scoped resource read is namespaced and bound to the session
  // generation, so a same-wallet re-login cannot reuse the old tenant snapshot.
  assert.match(source, /cacheKey: `summary:\$\{identity\}`/);
  assert.match(source, /scopeKey: sessionKey/);
  assert.match(source, /<History[^>]*onUnauthorized=\{expireSession\}/);
});

test("a successful session check clears a stale failure banner, signed out or not", () => {
  // Live production showed the gap this guards: "Check connection" answered with
  // a signed-out session - a successful read - and the timeout banner from an
  // earlier attempt stayed on screen because the clear was gated on
  // `authenticated`. A successful check is a success either way.
  const refresh = source.match(/const refresh = useCallback\(async \(\) => \{[\s\S]*?\n {2}\}, \[refreshWallet\]\);/);
  assert.ok(refresh, "the App refresh callback should be present in source");
  assert.doesNotMatch(refresh[0], /next\.authenticated/);
  assert.match(refresh[0], /setAuthErrorCode\(null\);\s+setAuthError\(null\);/);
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

test("revalidation keeps the last successful resource snapshot visible", async () => {
  const previous = { identity: "account", data: { balanceMicros: "1000000" }, loading: false, refreshing: false, error: null, refreshError: null, partial: false, missing: [], updatedAt: "2026-09-13T12:00:00.000Z" };
  const states = [];
  views.startResourceRead("account", async () => { throw new views.BffClientError("PROVIDER_TIMEOUT", 504); }, state => states.push(state), undefined, { previous });
  await flushReads();
  assert.equal(states[0].data.balanceMicros, "1000000");
  assert.equal(states[0].loading, true);
  assert.equal(states[0].refreshing, true);
  assert.equal(states.at(-1).data.balanceMicros, "1000000");
  assert.equal(states.at(-1).loading, false);
  assert.equal(states.at(-1).refreshing, false);
  assert.match(states.at(-1).refreshError, /last successful snapshot/);
  assert.equal(states.at(-1).updatedAt, previous.updatedAt);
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
  const today = new Date().toISOString().slice(0, 10);
  const chart = render("Trend", { daily: [{ date: today, amountMicros: "9007199254740993123456" }] });
  // Axis ticks are round compact steps; the headline keeps the exact total.
  assert.match(chart, />\$10\.00Q<\/text>/);
  assert.match(chart, /\$9,007,199,254,740,993\.12/);
  assert.doesNotMatch(chart, /NaN|Infinity|9007199254740993000000/);
});


test("Community Manager is a separate owner workspace with private navigation", () => {
  const shell = available => render("DashboardShell", {active:"Community Manager",communityAvailable:available,connection:connectionPresentation({authenticated:true,walletReady:true,checking:false,busy:false}),walletLabel:"Synthetic owner",authenticated:true,busy:false,loading:false,onLogout(){},onConnect(){},onRefresh:async()=>{},demoMode:false,children:render("CommunityManagerWorkspace", {available,onUnauthorized(){}})});
  const owner=shell(true), nonOwner=shell(false);
  assert.match(owner, /<h1[^>]*>Community Manager<\/h1>/);
  assert.match(owner, /NodeHub community care/);
  assert.match(owner, /href="#\/community-manager"[^>]*aria-label="Community Manager"/);
  assert.match(owner, /Community Manager sections/);
  assert.match(owner, /How Community Manager works/);
  assert.doesNotMatch(owner, /Filter nodes|Broadcast message/);
  assert.match(nonOwner, /Owner access required/);
  assert.doesNotMatch(nonOwner, /aria-label="Community Manager"|Community Manager views/);
  const broadcast=render("MessageBroadcastPanel", {identity:"owner",revision:0,onUnauthorized(){},onClose(){}});
  assert.doesNotMatch(broadcast, /Community Manager|community-manager|community\/audience/);
});
