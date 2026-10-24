import assert from "node:assert/strict";
import { test } from "node:test";
import { CLI_TASK_KEY, TELEMETRY_TASK_KEY, resolveTaskFamilyKey, taskFamily } from "../src/lib/task-families.ts";

test("a missing task key is the Extended Telemetry family, not an unreported row", () => {
  assert.equal(TELEMETRY_TASK_KEY, "__telemetry__");
  for (const value of [null, undefined, "", "   "]) assert.equal(resolveTaskFamilyKey(value), TELEMETRY_TASK_KEY);
  const telemetry = taskFamily(null);
  assert.equal(telemetry.key, TELEMETRY_TASK_KEY);
  assert.equal(telemetry.label, "Extended Telemetry");
  assert.equal(telemetry.isTelemetry, true);
  assert.equal(telemetry.known, true);
  assert.match(telemetry.blurb, /Baseline always-on rewards/);
});

test("the two provider-paid families carry their reviewed labels", () => {
  const cli = taskFamily("cli_task");
  assert.equal(CLI_TASK_KEY, "cli_task");
  assert.equal(cli.label, "Caller ID Testing");
  assert.equal(cli.isTelemetry, false);
  assert.equal(cli.known, true);
  assert.match(cli.blurb, /CLI calls routed to your nodes/);
  // Surrounding whitespace is provider noise, not a different family.
  assert.equal(taskFamily("  cli_task  ").key, CLI_TASK_KEY);
});

test("an unseen key is title-cased and is never labelled unverified", () => {
  const camel = taskFamily("bandwidthProbe");
  assert.equal(camel.key, "bandwidthProbe");
  assert.equal(camel.label, "Bandwidth Probe");
  assert.equal(camel.known, false);
  assert.equal(camel.isTelemetry, false);
  assert.equal(taskFamily("snr_roaming").label, "S&R Roaming");
  assert.equal(taskFamily("synthetic-bandwidth").label, "Synthetic Bandwidth");
  assert.equal(taskFamily("extended-telemetry").label, "Extended Telemetry");
  assert.doesNotMatch(camel.label, /Unverified/);
  assert.doesNotMatch(taskFamily("snr_roaming").label, /Unverified/);
  // A key that humanises to nothing keeps its raw form rather than an empty label.
  assert.equal(taskFamily("__").label, "__");
});
