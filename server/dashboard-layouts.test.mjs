import test from "node:test";
import assert from "node:assert/strict";
import { defaultLayouts, newWidget, templateWidgets, validateLayouts, WIDGET_REGISTRY } from "../src/lib/dashboard-schema.mjs";
import { createDashboardLayoutStore, parseLayoutCommand } from "./dashboard-layouts.mjs";
import { createD1DashboardLayoutStore } from "./storage/d1-dashboard-layout-store.mjs";
import { createSqliteD1 } from "./storage/d1-sqlite-shim.mjs";
import { readMigrationSql } from "./storage/migration-fixtures.mjs";

const A = "acct_" + "a".repeat(32), B = "acct_" + "b".repeat(32);
function command(revision = 0, id = "mutation-0001", name = "Main dashboard") {
  const config = defaultLayouts(); config.dashboards[0].name = name;
  return parseLayoutCommand({ expectedRevision: revision, mutationId: id, config });
}
async function save(store, account, input) {
  const ticket = store.stage(account, input); await store.flush();
  if (ticket.error) throw ticket.error;
  return ticket.result;
}
function database() {
  const db = createSqliteD1(); db.exec(readMigrationSql());
  for (const id of ["a", "b"]) db.exec(`INSERT INTO accounts (id, unetwork_subject, wallet_address, status, plan_id, created_at, updated_at) VALUES ('acct_${id.repeat(32)}', '${id}', '0x${id.repeat(40)}', 'active', 'pilot', '2026-09-22', '2026-09-22')`);
  return db;
}
test("every starter template and supported widget has a valid bounded configuration", () => {
  for (const template of ["main", "rewards", "fleet"]) {
    const config = defaultLayouts(); config.dashboards[0].widgets = templateWidgets(template);
    assert.doesNotThrow(() => validateLayouts(config));
  }
  for (const def of WIDGET_REGISTRY) {
    const config = defaultLayouts(), widget = newWidget(def.id, "widget");
    if (widget.scope.kind !== "account") widget.scope.id = "owned-id";
    config.dashboards[0].widgets = [widget]; assert.doesNotThrow(() => validateLayouts(config));
  }
});
test("fleet summary supports the compact starter layout without rewriting saved full-width layouts", () => {
  const config = defaultLayouts();
  const summary = config.dashboards[0].widgets.find(widget => widget.type === "fleet-summary");
  assert.equal(summary.size, "wide");
  assert.doesNotThrow(() => parseLayoutCommand({ expectedRevision: 0, mutationId: "wide-summary", config }));
  summary.size = "full";
  const restored = validateLayouts(config);
  assert.equal(restored.dashboards[0].widgets.find(widget => widget.type === "fleet-summary").size, "full");
  assert.equal(newWidget("fleet-summary", "manual-summary").size, "full");
});
test("validation rejects arbitrary fields, incompatible settings, duplicate IDs and oversized collections", () => {
  const modifications = [
    c => { c.credentials = "never stored"; },
    c => { c.dashboards[0].widgets[0].scope = { kind: "license", id: "foreign" }; },
    c => { c.dashboards[0].widgets[0].display = "iframe"; },
    c => { c.dashboards[0].widgets[0].range = "365D"; },
    c => { c.dashboards[0].widgets[0].title = "\u0000"; },
    c => { c.dashboards.push(c.dashboards[0]); },
    c => { c.dashboards[0].widgets = Array.from({ length: 25 }, (_, i) => newWidget("available", "w" + i)); },
    c => { c.defaultDashboardId = "missing"; },
  ];
  for (const mutate of modifications) {
    const config = defaultLayouts(); mutate(config);
    assert.throws(() => parseLayoutCommand({ expectedRevision: 0, mutationId: "mutation-valid", config }), { code: "DASHBOARD_CONFIG_INVALID" });
  }
  const future = defaultLayouts(); future.dashboards[0].widgets[0].type = "future-metric";
  assert.throws(() => validateLayouts(future));
  assert.equal(validateLayouts(future, { allowUnknown: true }).dashboards[0].widgets[0].type, "future-metric");
});
for (const kind of ["memory", "d1"]) {
  test(kind + " saves are account scoped, idempotent and revision guarded", async () => {
    const db = kind === "d1" ? database() : null;
    try {
      const store = db ? createD1DashboardLayoutStore({ db }) : createDashboardLayoutStore();
      assert.equal((await store.load(A)).revision, 0);
      const first = await save(store, A, command());
      assert.equal(first.revision, 1);
      assert.deepEqual(await save(store, A, command()), first);
      await assert.rejects(save(store, A, command(0, "mutation-0001", "Different")), { code: "DASHBOARD_MUTATION_REUSED" });
      await assert.rejects(save(store, A, command(0, "mutation-stale")), { code: "DASHBOARD_LAYOUT_CONFLICT" });
      assert.equal((await store.load(B)).revision, 0);
      await save(store, A, command(1, "mutation-0002", "New layout"));
      assert.equal((await store.load(A)).config.dashboards[0].name, "New layout");
    } finally { db?.close(); }
  });
}
test("two cold D1 isolates cannot both create or update the same revision", async () => {
  const db = database();
  try {
    const a = createD1DashboardLayoutStore({ db }), b = createD1DashboardLayoutStore({ db });
    const initial = await Promise.allSettled([save(a, A, command()), save(b, A, command(0, "mutation-other"))]);
    assert.equal(initial.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(initial.find(r => r.status === "rejected").reason.code, "DASHBOARD_LAYOUT_CONFLICT");
    const updates = await Promise.allSettled([save(a, A, command(1, "mutation-left", "Left")), save(b, A, command(1, "mutation-right", "Right"))]);
    assert.equal(updates.filter(r => r.status === "fulfilled").length, 1);
    assert.equal((await a.load(A)).revision, 2);
    assert.deepEqual(await a.load(A), await b.load(A));
  } finally { db.close(); }
});
test("an ambiguous D1 commit retries without duplicating or overwriting a later write", async () => {
  const db = database();
  let fail = true;
  const uncertain = { prepare(sql) {
    const statement = db.prepare(sql);
    return { ...statement, bind(...args) {
      const bound = statement.bind(...args);
      return { ...bound, async run() {
        const result = await bound.run();
        if (fail && sql.startsWith("INSERT INTO dashboard_layouts")) { fail = false; throw Error("connection lost after commit"); }
        return result;
      } };
    } };
  } };
  try {
    const a = createD1DashboardLayoutStore({ db: uncertain });
    await assert.rejects(save(a, A, command()));
    assert.equal((await save(a, A, command())).revision, 1);
    await save(a, A, command(1, "mutation-next"));
    await assert.rejects(save(a, A, command()), { code: "DASHBOARD_LAYOUT_CONFLICT" });
  } finally { db.close(); }
});
test("a durable failure never returns a successful ticket and does not prevent another account saving", async () => {
  const db = database();
  try {
    const store = createD1DashboardLayoutStore({ db });
    await assert.rejects(save(store, "nonexistent-account", command()));
    assert.equal((await store.load("nonexistent-account")).revision, 0);
    assert.equal((await save(store, B, command())).revision, 1);
  } finally { db.close(); }
});
