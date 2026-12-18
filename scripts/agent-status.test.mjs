import assert from "node:assert/strict";
import test from "node:test";
import { createStatusReader } from "../app/agent/status-reader.ts";

function fixture() {
  const requests = [], values = [];
  const reader = createStatusReader(signal => new Promise((resolve, reject) => {
    requests.push({ signal, resolve, reject });
  }), value => values.push(value));
  return { reader, requests, values };
}

test("visibility skips signed-out tabs and shares pending status reads", async () => {
  const { reader, requests, values } = fixture();
  reader.changeScope(null);
  reader.onVisible();
  assert.equal(requests.length, 0);
  reader.changeScope("first");
  reader.onVisible();
  assert.equal(requests.length, 1);
  requests[0].resolve("ready");
  await Promise.resolve();
  reader.onVisible();
  assert.equal(requests.length, 2);
  requests[1].reject(new Error("offline"));
  await Promise.resolve();
  assert.equal(values.at(-1), "ready");
  reader.changeScope(null);
  reader.onVisible();
  assert.equal(values.at(-1), null);
  assert.equal(requests.length, 2);
});

test("owner changes, explicit refreshes and unmount discard superseded answers", async () => {
  const { reader, requests, values } = fixture();
  reader.changeScope("first");
  reader.changeScope("second");
  const fresh = reader.refresh();
  assert.ok(requests[0].signal.aborted && requests[1].signal.aborted);
  requests[2].resolve("current");
  await fresh;
  requests[0].resolve("first");
  requests[1].resolve("old");
  await Promise.resolve();
  reader.onVisible();
  reader.reset();
  assert.ok(requests[3].signal.aborted);
  requests[3].resolve("after unmount");
  await Promise.resolve();
  assert.deepEqual(values, [null, null, "current"]);
});
