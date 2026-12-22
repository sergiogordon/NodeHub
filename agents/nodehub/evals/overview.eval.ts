import { defineEval } from "eve/evals";
import { equals } from "eve/evals/expect";

export default [37, 83].map(total => defineEval({
  description: `Ground the answer in the current overview of ${total} licenses`,
  async test(t) {
    const session = await t.session({
      stubs: [{ id: "overview", tool: "get_overview", outcome: { response: { ok: true, state: "complete", asOf: "2026-01-01T00:00:00Z", data: { licenses: { total, active: 12, leased: 7, bound: 4 } } } } }],
    });
    const turn = await session.send("Use my account overview to tell me my total number of licenses. Reply with only the integer.");
    t.succeeded();
    t.calledTool("get_overview", { count: 1 });
    t.check(turn.reply?.trim(), equals(String(total)));
    t.notCalledTool("send_prepared_action");
    t.notCalledTool("revoke_approved_leases");
  },
}));
