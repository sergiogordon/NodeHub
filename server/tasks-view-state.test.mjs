import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { createRequire } from "node:module";

const bundle = await build({
  stdin: { contents: "export * from './src/lib/tasks-view-state';", resolveDir: process.cwd(), loader: "ts" },
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  logLevel: "silent",
});
const compiled = { exports: {} };
new Function("require", "module", "exports", bundle.outputFiles[0].text)(createRequire(import.meta.url), compiled, compiled.exports);
const { buildTasksHash, parseTasksViewState, isValidTasksViewStateQuery, normalizeTasksQuery } = compiled.exports;

test("tasks filter and page round-trip through a bounded route query", () => {
  const hash = buildTasksHash({ query: "cli_task", page: 3 });
  assert.equal(hash, "#/tasks?q=cli_task&page=3");
  assert.deepEqual(parseTasksViewState(hash), { query: "cli_task", page: 3, range: "all" });
  assert.equal(isValidTasksViewStateQuery(hash), true);
});

test("default task view state keeps canonical links short", () => {
  assert.equal(buildTasksHash({ query: "", page: 1 }), "#/tasks");
  assert.deepEqual(parseTasksViewState("#/tasks"), { query: "", page: 1, range: "all" });
});

test("invalid or ambiguous task query state fails closed", () => {
  assert.equal(isValidTasksViewStateQuery("#/tasks?q=a&q=b"), false);
  assert.equal(isValidTasksViewStateQuery("#/tasks?window=7d"), false);
  assert.equal(isValidTasksViewStateQuery("#/tasks?family=cli_task"), false);
  assert.equal(isValidTasksViewStateQuery("#/tasks?unknown=1"), false);
  assert.equal(isValidTasksViewStateQuery("#/tasks?page=0"), false);
  assert.equal(isValidTasksViewStateQuery("#/tasks?page=9999"), false);
  assert.equal(isValidTasksViewStateQuery("#/tasks?q=%00bad"), false);
  assert.deepEqual(parseTasksViewState("#/tasks?page=0&q=%00bad"), { query: "", page: 1, range: "all" });
  assert.equal(normalizeTasksQuery("x".repeat(121)), "");
});

test("task route accepts either local state key and ignores absent defaults", () => {
  assert.equal(isValidTasksViewStateQuery("#/tasks?q=cli_task"), true);
  assert.equal(isValidTasksViewStateQuery("#/tasks?page=2"), true);
  assert.deepEqual(parseTasksViewState("#/tasks?q=cli_task"), { query: "cli_task", page: 1, range: "all" });
  assert.deepEqual(parseTasksViewState("#/tasks?page=2"), { query: "", page: 2, range: "all" });
  assert.equal(isValidTasksViewStateQuery("#/tasks?range=7d"), true);
  assert.equal(buildTasksHash({ query: "", page: 1, range: "7d" }), "#/tasks?range=7d");
  assert.deepEqual(parseTasksViewState("#/tasks?range=7d"), { query: "", page: 1, range: "7d" });
});
