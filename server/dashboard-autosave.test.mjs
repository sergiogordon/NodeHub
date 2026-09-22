import test from "node:test";
import assert from "node:assert/strict";
import { createLayoutController, LayoutError } from "../src/lib/dashboard-layout-state.ts";
import { defaultLayouts } from "../src/lib/dashboard-schema.mjs";

function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
function record(revision = 0, name = "Main dashboard") {
  const config = defaultLayouts(); config.dashboards[0].name = name;
  return { revision, config, updatedAt: null, mutationId: null };
}
const renamed = (controller, name) => {
  const next = structuredClone(controller.getSnapshot().config); next.dashboards[0].name = name; controller.edit(next);
};
test("load failure cannot write the default over a saved dashboard", async () => {
  let saves = 0;
  const c = createLayoutController({ read: async () => { throw Error(); }, save: async () => { saves++; } });
  await c.refresh(); renamed(c, "Do not save"); await c.flush();
  assert.equal(saves, 0); assert.equal(c.getSnapshot().loaded, false); c.dispose();
});
test("autosaves serialize; edits made during a save use the acknowledged next revision", async () => {
  const first = deferred(), commands = [];
  const c = createLayoutController({
    read: async () => record(),
    save: async command => { commands.push(command); return commands.length === 1 ? first.promise : { ...command, revision: command.expectedRevision + 1, updatedAt: null }; },
  }, { delay: 10000, id: () => "id-" + commands.length });
  await c.refresh(); renamed(c, "First"); const saving = c.flush();
  renamed(c, "Second"); await c.flush();
  assert.equal(commands.length, 1);
  first.resolve({ revision: 1, config: commands[0].config, mutationId: commands[0].mutationId, updatedAt: null });
  await saving; assert.equal(c.getSnapshot().dirty, true);
  await c.flush();
  assert.equal(commands.length, 2); assert.equal(commands[1].expectedRevision, 1);
  assert.equal(commands[1].config.dashboards[0].name, "Second");
  assert.equal(c.getSnapshot().status, "saved"); c.dispose();
});
test("retry keeps the uncertain mutation unchanged then saves newer edits", async () => {
  const commands = []; let fail = true;
  const c = createLayoutController({ read: async () => record(), save: async command => {
    commands.push(structuredClone(command));
    if (fail) { fail = false; throw Error("lost response"); }
    return { revision: command.expectedRevision + 1, config: command.config, mutationId: command.mutationId, updatedAt: null };
  } }, { delay: 10000 });
  await c.refresh(); renamed(c, "First"); await c.flush();
  assert.equal(c.getSnapshot().status, "error");
  renamed(c, "Second"); await c.flush();
  assert.deepEqual(commands[0], commands[1]);
  await c.flush(); assert.equal(commands[2].expectedRevision, 1);
  assert.equal(commands[2].config.dashboards[0].name, "Second");
  c.dispose();
});
test("a read in flight cannot replace a newly edited dashboard", async () => {
  const later = deferred(); let reads = 0;
  const c = createLayoutController({ read: async () => ++reads === 1 ? record() : later.promise, save: async () => record() }, { delay: 10000 });
  await c.refresh(); const reading = c.refresh(); renamed(c, "My draft"); later.resolve(record(4, "Other browser"));
  await reading; assert.equal(c.getSnapshot().config.dashboards[0].name, "My draft"); assert.equal(c.getSnapshot().dirty, true); c.dispose();
});
test("conflicting edits are retained and copied alongside the newest saved collection", async () => {
  let reads = 0, saves = 0, last;
  const c = createLayoutController({ read: async () => ++reads === 1 ? record() : record(2, "Other browser"), save: async command => {
    if (++saves === 1) throw new LayoutError("DASHBOARD_LAYOUT_CONFLICT");
    last = command; return { revision: 3, config: command.config, mutationId: command.mutationId, updatedAt: null };
  } }, { delay: 10000, id: () => "copy-dashboard" });
  await c.refresh(); renamed(c, "My draft"); await c.flush();
  assert.equal(c.getSnapshot().status, "conflict"); assert.equal(c.getSnapshot().config.dashboards[0].name, "My draft");
  await c.resolveConflict("main"); await c.flush();
  assert.equal(last.expectedRevision, 2);
  assert.deepEqual(last.config.dashboards.map(d => d.name), ["Other browser", "My draft (copy)"]); c.dispose();
});
test("undo survives save acknowledgement and reload conflict explicitly discards edits", async () => {
  let remote = record();
  const c = createLayoutController({ read: async () => structuredClone(remote), save: async command => {
    if (command.expectedRevision !== remote.revision) throw new LayoutError("DASHBOARD_LAYOUT_CONFLICT");
    remote = { revision: remote.revision + 1, config: command.config, mutationId: command.mutationId, updatedAt: null }; return remote;
  } }, { delay: 10000 });
  await c.refresh(); renamed(c, "Renamed"); await c.flush(); c.undo(); await c.flush();
  assert.equal(remote.config.dashboards[0].name, "Main dashboard");
  remote = record(5, "Remote"); renamed(c, "Local"); await c.flush();
  await c.resolveConflict();
  assert.equal(c.getSnapshot().config.dashboards[0].name, "Remote"); assert.equal(c.getSnapshot().dirty, false); c.dispose();
});
test("strict-mode attach replay stays live; genuine detach cancels pending writes", async () => {
  let writes = 0;
  const c = createLayoutController({ read: async () => record(), save: async () => { writes++; return record(); } }, { delay: 10000 });
  const first = c.retain(); first(); const second = c.retain();
  await c.refresh(); assert.equal(c.getSnapshot().loaded, true);
  renamed(c, "Unsent"); second(); await Promise.resolve(); await c.flush();
  assert.equal(writes, 0);
});
