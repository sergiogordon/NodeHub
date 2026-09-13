import assert from "node:assert/strict";
import test from "node:test";
import { extractSourceCalls } from "./bundle-audit.mjs";

test("bundle audit extracts and deduplicates literal upstream calls", () => {
  const result = extractSourceCalls(`
    client.rpc("rewards_get_balance");
    client.rpc('rewards_get_balance');
    client.rpc(\`statistics_incentives_daily\`);
    supabase.functions.invoke("kyc_countries");
    supabase.functions.invoke('kyc_countries');
  `);

  assert.deepEqual(result, {
    rpcNames: ["rewards_get_balance", "statistics_incentives_daily"],
    functionNames: ["kyc_countries"],
  });
});
