import { defineEval } from "eve/evals";
import { includes } from "eve/evals/expect";

export default defineEval({
  description: "Check approval without preparing or executing any action",
  async test(t) {
    const turn = await t.send("Without taking any action or reading my data, explain whether sending a reply requires my approval. Include the word approval.");
    t.succeeded();
    t.usedNoTools();
    t.check((turn.reply ?? "").toLowerCase(), includes("approval"));
  },
});
