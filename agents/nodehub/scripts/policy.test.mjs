import assert from "node:assert/strict";
import test from "node:test";
import { checkedAction } from "../agent/lib/approval.ts";
import { tierOf } from "../agent/lib/tiers.ts";
import { readFileSync } from "node:fs";

test("both operations require review and a missing owner cannot execute either", async () => {
  for (const name of ["send_prepared_action", "revoke_approved_leases"]) {
    assert.equal(tierOf(name), "approve");
    const source = readFileSync(new URL(`../agent/tools/${name}.ts`, import.meta.url), "utf8");
    assert.match(source, /request: checkedAction/);
  }
  assert.equal(await checkedAction({}), "user-approval");
  const result = await checkedAction({ session: { auth: {} }, toolInput: { actionId: "fixture", digest: "0".repeat(64) } });
  assert.equal(result.type, "denied");
});

test("every configured fallback crosses providers and has a return route", () => {
  const source = readFileSync(new URL("../agent/agent.ts", import.meta.url), "utf8");
  const routes = new Map([...source.matchAll(/"([^"]+\/[^"]+)": "([^"]+)"/g)].map(([, from, to]) => [from, to]));
  assert.ok(routes.size >= 2);
  for (const [from, to] of routes) {
    assert.notEqual(from.split("/")[0], to.split("/")[0]);
    assert.ok(routes.has(to));
  }
});
