import assert from "node:assert/strict";
import test from "node:test";
import { AutomationQueueRetry } from "../server/runtime/vercel-runtime.mjs";
import { createLocalQueue } from "./vercel-runtime-local.mjs";

test("the local queue delivers, retries with the route's directive, and counts deliveries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queue = createLocalQueue({ log: () => {} });
  t.after(() => queue.close());
  const deliveries = [];
  queue.attach(async (payload, metadata) => {
    deliveries.push({ payload, deliveryCount: metadata.deliveryCount });
    if (metadata.deliveryCount === 1) throw new AutomationQueueRetry(5);
  });
  await queue.send("nodehub-automation", { workId: "work-abcdefgh-1234" }, { delaySeconds: 2 });
  t.mock.timers.tick(1999);
  assert.deepEqual(deliveries, []);
  t.mock.timers.tick(1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(deliveries, [{ payload: { workId: "work-abcdefgh-1234" }, deliveryCount: 1 }]);
  t.mock.timers.tick(5000);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(deliveries.map((delivery) => delivery.deliveryCount), [1, 2]);
});
