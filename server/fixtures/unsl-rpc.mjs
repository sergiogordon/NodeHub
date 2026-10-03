// Synthetic contract responses only; never forwards to a provider.
export function mockUnslRpc({ wallet = "0x" + "a".repeat(40), clock, counts = [3, 0], bad = null } = {}) {
  const calls = [];
  const word = value => "0x" + BigInt(value).toString(16).padStart(64, "0");
  const fetch = async (url, options) => {
    const wmc = url === "https://worldmobilechain-mainnet.g.alchemy.com/public";
    if (!wmc && url !== "https://ethereum-rpc.publicnode.com") throw new Error("UNAPPROVED_RPC");
    if ((!wmc && bad === "ethereum-down") || bad === "all-down") throw new Error("SYNTHETIC_RPC_UNAVAILABLE");
    const input = JSON.parse(options.body); calls.push(...input.map(call => ({ ...call, url, options })));
    const block = { number: "0x100", hash: "0x" + "a".repeat(64), timestamp: "0x" + BigInt(Math.floor((clock - (bad === "stale" ? 21600000 : bad === "future" ? -1000 : 1000)) / 1000)).toString(16) };
    const rows = input.map(call => {
      let result;
      if (call.method === "eth_chainId") result = "0x" + (bad === "wrong-chain" ? 2 : wmc ? 869 : 1).toString(16);
      else if (call.method === "eth_getBlockByNumber") result = { ...block, ...(bad === "reorg" && call.params[0] !== "finalized" ? { hash: "0x" + "b".repeat(64) } : {}) };
      else if (call.method === "eth_getCode") result = bad === "missing-contract" ? "0x" : "0x6000";
      else if (call.method === "eth_call") {
        const data = call.params[0].data;
        if (data.startsWith("0x70a08231")) result = word(counts[wmc ? 0 : 1]);
        else if (data.startsWith("0x2f745c59")) result = word(bad === "duplicate-token" ? 1 : BigInt("0x" + data.slice(-64)) + 1n);
        else if (data.startsWith("0x6352211e")) result = word(bad === "foreign-owner" ? "0x" + "b".repeat(40) : wallet);
        else throw new Error("UNAPPROVED_CONTRACT_READ");
      } else throw new Error("UNAPPROVED_RPC_METHOD");
      return { jsonrpc: "2.0", id: call.id, ...(bad === "rpc-error" ? { error: { code: -1 } } : { result }) };
    });
    if (bad === "missing-row") rows.pop();
    if (bad === "duplicate-response" && rows.length > 1) rows[1].id = rows[0].id;
    return Response.json(rows.reverse());
  };
  return { fetch, calls };
}
