import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

export default [37, 83].map(total => defineEval({
  description: `Ground the answer in the current overview of ${total} licenses`,
  async test(t) {
    const session = await t.session({
      stubs: [{ id: "overview", tool: "get_overview", outcome: { response: { ok: true, totalLicenses: total } } }],
    });
    const turn = await session.send("Use my account overview to tell me my total number of licenses.");
    t.succeeded();
    t.calledTool("get_overview", { count: 1 });
    t.check(turn.reply, includes(String(total)));
    t.notCalledTool("send_prepared_action");
    t.notCalledTool("revoke_approved_leases");
  },
}));
