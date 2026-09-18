import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// Compile the real menu component in memory, the same way the dashboard render
// suite compiles its views. Synthetic inputs stay inside this test.
const source = "export { LicenseActionsToolbar, LicenseActionsContextMenu, LicenseActionNotice, licenseActionItems, licenseActionFacts, licenseActionLabel, isEvaluateEligible, isCreateEligible, isRevokeEligible, LICENSE_ACTION_ADAPTERS, LICENSE_ACTION_ORDER, isContextMenuKey, licenseMenuPositionFromEvent } from './components/license-actions-menu';";
const bundle = await build({
  stdin: { contents: source, loader: "tsx", resolveDir: fileURLToPath(new URL("../src", import.meta.url)) },
  platform: "node", format: "cjs", bundle: true, write: false, jsx: "automatic", external: ["react", "react/jsx-runtime"], logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const menu = compiled.exports;

const render = (component, props) => renderToStaticMarkup(createElement(component, props));
const itemsFor = license => menu.licenseActionItems([menu.licenseActionFacts(license)]);
const byId = license => Object.fromEntries(itemsFor(license).map(item => [item.id, item]));

const leasedBound = { id: "license-a", alias: "Leased and bound", isLeased: true, isBound: true };
const leasedUnbound = { id: "license-b", alias: "Leased unbound", isLeased: true, isBound: false };
const unleasedUnbound = { id: "license-c", alias: "Free license", isLeased: false, isBound: false };
const unreported = { id: "license-d", alias: "Not reported", isLeased: null, isBound: null };

test("row availability follows U-Dash's per-action rules and never acts on an unreported fact", () => {
  const leased = byId(leasedBound);
  assert.equal(leased.evaluate.enabled, true);
  assert.equal(leased.evaluate.count, 1);
  assert.equal(leased.revoke.enabled, true);
  assert.equal(leased.create.enabled, false);

  const unbound = byId(leasedUnbound);
  assert.equal(unbound.evaluate.enabled, false);
  assert.match(unbound.evaluate.reason, /not bound to a device/);
  assert.equal(unbound.revoke.enabled, true);

  const free = byId(unleasedUnbound);
  assert.equal(free.revoke.enabled, false);
  assert.match(free.revoke.reason, /has no active lease/);
  assert.equal(free.evaluate.enabled, false);
  // Create is row-state eligible here, but the console ships no reviewed
  // create-lease command, so the adapter gate - not the row - is what stops it.
  assert.equal(free.create.count, 1);
  assert.equal(free.create.enabled, false);
  assert.match(free.create.reason, /No reviewed create leases command ships in this build/);

  const unknown = byId(unreported);
  for (const id of ["evaluate", "create", "revoke"]) {
    assert.equal(unknown[id].enabled, false, id);
    assert.match(unknown[id].reason, /did not report/, id);
  }

  // Every gated item explains itself, and the three always-available actions
  // stay available for a real row.
  for (const license of [leasedBound, leasedUnbound, unleasedUnbound, unreported]) {
    for (const item of itemsFor(license)) {
      if (!item.enabled) assert.ok(typeof item.reason === "string" && item.reason.length > 0, `${license.id}/${item.id} needs a reason`);
    }
    const items = byId(license);
    for (const id of ["settings", "alias", "group"]) assert.equal(items[id].enabled, true, `${license.id}/${id}`);
  }
});

test("row-state gates refuse a flagged, in-transit, or bound-elsewhere lease", () => {
  const flagged = byId({ id: "license-e", isLeased: false, isBound: false, flagged: true });
  assert.equal(flagged.create.enabled, false);
  assert.match(flagged.create.reason, /flagged license cannot start a new lease/);

  const transit = byId({ id: "license-f", isLeased: false, isBound: false, inTransit: true });
  assert.equal(transit.create.enabled, false);
  assert.match(transit.create.reason, /in transit/);

  const bound = byId({ id: "license-g", isLeased: false, isBound: true });
  assert.equal(bound.create.enabled, false);
  assert.match(bound.create.reason, /bound to a device/);

  assert.equal(menu.isEvaluateEligible(menu.licenseActionFacts(leasedBound)), true);
  assert.equal(menu.isEvaluateEligible(menu.licenseActionFacts(leasedUnbound)), false);
  assert.equal(menu.isCreateEligible(menu.licenseActionFacts(unleasedUnbound)), true);
  assert.equal(menu.isCreateEligible(menu.licenseActionFacts(leasedUnbound)), false);
  assert.equal(menu.isRevokeEligible(menu.licenseActionFacts({ id: "x", isLeased: true })), true);
  assert.equal(menu.isRevokeEligible(menu.licenseActionFacts({ id: "x", isLeased: null })), false);
});

test("a selection reports the eligible count per action and labels it for the toolbar", () => {
  const items = menu.licenseActionItems([leasedBound, leasedUnbound, unleasedUnbound].map(menu.licenseActionFacts));
  const itemsById = Object.fromEntries(items.map(item => [item.id, item]));
  assert.equal(itemsById.evaluate.count, 1);
  assert.equal(itemsById.revoke.count, 2);
  assert.equal(itemsById.create.count, 1);
  assert.equal(menu.licenseActionLabel(itemsById.evaluate, "selection"), "Evaluate 1");
  assert.equal(menu.licenseActionLabel(itemsById.revoke, "selection"), "Revoke 2 leases");
  assert.equal(menu.licenseActionLabel(itemsById.create, "selection"), "Create 1 lease");
  assert.equal(menu.licenseActionLabel(itemsById.alias, "selection"), "Set alias");
  // A single-row menu never carries a count.
  assert.equal(menu.licenseActionLabel(itemsById.evaluate, "single"), "Evaluate holders");

  for (const item of menu.licenseActionItems([])) {
    assert.equal(item.enabled, false);
    assert.match(item.reason, /Select at least one license/);
  }
});

test("the selection toolbar renders counts, gating, and the destructive action", () => {
  const html = render(menu.LicenseActionsToolbar, { items: menu.licenseActionItems([menu.licenseActionFacts(leasedBound)]), onSelect() {} });
  assert.match(html, /aria-label="Selected license actions"/);
  assert.match(html, /Evaluate 1/);
  assert.match(html, /Revoke 1 lease/);
  assert.match(html, /Create 0 leases/);
  assert.match(html, /Set alias/);
  assert.match(html, /Edit settings/);
  assert.match(html, /Add to group/);
  // The gated create item is disabled and carries its reason for hover and for
  // assistive tech.
  const createButton = html.slice(Math.max(0, html.indexOf("Create 0 leases") - 500), html.indexOf("Create 0 leases"));
  assert.match(createButton, /disabled=""/);
  assert.match(createButton, /title="This license already has an active lease\."/);
  assert.match(html, /license-action-toolbar-item is-destructive/);

  // A row-state-eligible create is stopped by the missing command instead, and
  // the reason the operator reads says exactly that.
  const freeHtml = render(menu.LicenseActionsToolbar, { items: menu.licenseActionItems([menu.licenseActionFacts(unleasedUnbound)]), onSelect() {} });
  const freeCreate = freeHtml.slice(Math.max(0, freeHtml.indexOf("Create 1 lease") - 500), freeHtml.indexOf("Create 1 lease"));
  assert.match(freeCreate, /disabled=""/);
  assert.match(freeCreate, /title="No reviewed create leases command ships in this build\."/);

  const busy = render(menu.LicenseActionsToolbar, { items: menu.licenseActionItems([menu.licenseActionFacts(leasedBound)]), busy: true, onSelect() {} });
  assert.equal((busy.match(/disabled=""/g) ?? []).length, 6);
});

test("the row menu is a real menu and states why a gated item is unavailable", () => {
  const html = render(menu.LicenseActionsContextMenu, { items: menu.licenseActionItems([menu.licenseActionFacts(unleasedUnbound)]), position: { x: 12, y: 24 }, label: "Actions for Free license", returnFocusTo: null, onSelect() {}, onClose() {} });
  assert.match(html, /role="menu"/);
  assert.match(html, /aria-label="Actions for Free license"/);
  assert.equal((html.match(/role="menuitem"/g) ?? []).length, 6);
  assert.match(html, /No reviewed create leases command ships in this build/);
  assert.match(html, /has no active lease/);
  assert.match(html, /style="left:12px;top:24px"/);
  assert.match(html, /license-action-menu-item is-destructive/);
});

test("the adapter registry marks evaluate read-only and leaves create without a command", () => {
  assert.equal(menu.LICENSE_ACTION_ADAPTERS.create, undefined);
  assert.equal(menu.LICENSE_ACTION_ADAPTERS.evaluate.readOnly, true);
  assert.equal(menu.LICENSE_ACTION_ADAPTERS.evaluate.liveAccepted, true);
  for (const id of ["alias", "settings", "revoke", "group"]) {
    assert.equal(menu.LICENSE_ACTION_ADAPTERS[id].readOnly, false);
    assert.equal(menu.LICENSE_ACTION_ADAPTERS[id].liveAccepted, false);
  }
  assert.deepEqual([...menu.LICENSE_ACTION_ORDER], ["settings", "alias", "group", "evaluate", "create", "revoke"]);
});

test("keyboard gestures and menu placement are decided explicitly", () => {
  assert.equal(menu.isContextMenuKey({ key: "ContextMenu" }), true);
  assert.equal(menu.isContextMenuKey({ key: "F10", shiftKey: true }), true);
  assert.equal(menu.isContextMenuKey({ key: "F10", shiftKey: false }), false);
  assert.equal(menu.isContextMenuKey({ key: "Enter" }), false);

  assert.deepEqual(menu.licenseMenuPositionFromEvent({ clientX: 40, clientY: 60 }, null), { x: 40, y: 60 });
  const anchor = { getBoundingClientRect: () => ({ left: 100, top: 200, width: 300, height: 40 }) };
  assert.deepEqual(menu.licenseMenuPositionFromEvent({}, anchor), { x: 124, y: 224 });
  assert.deepEqual(menu.licenseMenuPositionFromEvent({}, null), { x: 0, y: 0 });
});

test("the action notice is an honest live region", () => {
  assert.match(render(menu.LicenseActionNotice, { tone: "status", children: "Opened the license workspace." }), /role="status"/);
  assert.match(render(menu.LicenseActionNotice, { tone: "alert", children: "Nothing changed." }), /role="alert"/);
});
