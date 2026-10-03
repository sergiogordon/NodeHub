import { encodeFunctionData, decodeFunctionResult } from "viem";
import { NODE_EVIDENCE_MAX_AGE_MS } from "./trial-plans.mjs";

// Published portal/config contracts reviewed 2026-10-01. Never browser inputs.
// No licenseCount read/filter: zero-license NFTs are ownership evidence too.
export const UNSL_CHAINS = Object.freeze([
  Object.freeze({ id: 869, rpc: "https://worldmobilechain-mainnet.g.alchemy.com/public", contract: "0x0297ADB0934D6356dBdEb5E313B12e0b69d327ec" }),
  Object.freeze({ id: 1, rpc: "https://ethereum-rpc.publicnode.com", contract: "0x0297ADB0934D6356dBdEb5E313B12e0b69d327ec" }),
]);
const abi = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "tokenOfOwnerByIndex", stateMutability: "view", inputs: [{ type: "address" }, { type: "uint256" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "ownerOf", stateMutability: "view", inputs: [{ type: "uint256" }], outputs: [{ type: "address" }] },
];
const bad = () => { throw new Error("UNSL_SNAPSHOT_UNVERIFIED"); };
const hex = /^0x(?:0|[1-9a-f][0-9a-f]*)$/i;
const hash = /^0x[0-9a-f]{64}$/i;
const word = /^0x[0-9a-f]{64}$/i;

export function createUnslNodeEvidenceReader({ enabled = false, rpcFetch = null, resolveOwner = null, now = Date.now } = {}) {
  if (enabled && (typeof rpcFetch !== "function" || typeof resolveOwner !== "function")) throw new Error("UNSL_READER_CONFIG_REQUIRED");
  return async session => {
    if (!enabled) return null;
    const tenant = await resolveOwner(session);
    const owner = tenant?.owner;
    if (!tenant || tenant.accountId !== session.tenantId || !owner?.subjectId || owner.subjectId !== session.subjectId || !/^0x[0-9a-f]{40}$/i.test(owner.walletAddress ?? "") || owner.walletAddress.toLowerCase() !== session.walletAddress?.toLowerCase()) throw new Error("PLAN_OWNER_BINDING_MISMATCH");
    const clock = now(); if (!Number.isFinite(clock)) bad();
    const signal = AbortSignal.timeout(10000);
    async function scan(chain) {
      let sequence = 0;
      async function rpc(calls) {
        const body = calls.map(call => ({ jsonrpc: "2.0", id: ++sequence, ...call }));
        const response = await rpcFetch(chain.rpc, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", credentials: "omit", cache: "no-store", signal });
        if (!response.ok) bad();
        const text = await response.text(); if (text.length > 1024 * 1024) bad();
        const rows = JSON.parse(text);
        if (!Array.isArray(rows) || rows.length !== body.length) bad();
        const byId = new Map(rows.map(row => [row?.id, row]));
        if (byId.size !== body.length) bad();
        return body.map(call => { const row = byId.get(call.id); if (!row || row.jsonrpc !== "2.0" || row.error || !Object.hasOwn(row, "result")) bad(); return row.result; });
      }
      const [chainId, block] = await rpc([{ method: "eth_chainId", params: [] }, { method: "eth_getBlockByNumber", params: ["finalized", false] }]);
      if (!hex.test(chainId) || BigInt(chainId) !== BigInt(chain.id) || !hex.test(block?.number) || !hash.test(block?.hash) || !hex.test(block?.timestamp)) bad();
      const blockTime = Number(BigInt(block.timestamp)) * 1000;
      if (!Number.isSafeInteger(blockTime) || blockTime > clock || clock - blockTime >= NODE_EVIDENCE_MAX_AGE_MS) bad();
      const call = (name, args) => ({ method: "eth_call", params: [{ to: chain.contract, data: encodeFunctionData({ abi, functionName: name, args }) }, block.number] });
      const [balanceWord, code] = await rpc([call("balanceOf", [owner.walletAddress]), { method: "eth_getCode", params: [chain.contract, block.number] }]);
      if (!word.test(balanceWord) || !/^0x(?:[0-9a-f]{2}){2,}$/i.test(code) || /^0x0+$/i.test(code)) bad();
      const balance = BigInt(balanceWord);
      // Bound large scans while retaining a sufficient verified minimum.
      const count = balance > 1000n ? 3 : Number(balance);
      const tokens = [], owners = [];
      for (let offset = 0; offset < count; offset += 20) {
        const indices = Array.from({ length: Math.min(20, count - offset) }, (_, i) => BigInt(offset + i));
        const words = await rpc(indices.map(index => call("tokenOfOwnerByIndex", [owner.walletAddress, index])));
        for (const value of words) { if (!word.test(value)) bad(); tokens.push(BigInt(value)); }
      }
      if (new Set(tokens.map(String)).size !== count) bad();
      for (let offset = 0; offset < count; offset += 20) {
        const words = await rpc(tokens.slice(offset, offset + 20).map(token => call("ownerOf", [token])));
        for (const value of words) { if (!/^0x0{24}[0-9a-f]{40}$/i.test(value)) bad(); owners.push(decodeFunctionResult({ abi, functionName: "ownerOf", data: value })); }
      }
      if (owners.some(address => address.toLowerCase() !== owner.walletAddress.toLowerCase())) bad();
      const [anchor] = await rpc([{ method: "eth_getBlockByNumber", params: [block.number, false] }]);
      if (anchor?.number !== block.number || anchor?.hash !== block.hash || anchor?.timestamp !== block.timestamp) bad();
      return { chainId: chain.id, verified: true, complete: balance <= 1000n, blockNumber: block.number, blockHash: block.hash, observedAt: new Date(blockTime).toISOString(), balance: balance.toString(), nodes: tokens.map(token => ({ id: `${chain.id}:${chain.contract.toLowerCase()}:${token}`, ownerSubject: owner.subjectId })) };
    }
    const settled = await Promise.allSettled(UNSL_CHAINS.map(scan));
    const chains = settled.map((result, i) => result.status === "fulfilled" ? result.value : { chainId: UNSL_CHAINS[i].id, verified: false, complete: false, errorCode: "UNSL_SNAPSHOT_UNVERIFIED", nodes: [] });
    const strongest = chains.filter(chain => chain.verified).sort((a, b) => b.nodes.length - a.nodes.length)[0];
    // Independent chains may represent the same bridged asset. Never sum them
    // into an exact total/free qualification before canonical policy is reviewed.
    return { source: "official-unsl-public-rpc-v1", ownerSubject: owner.subjectId, ownerWallet: owner.walletAddress.toLowerCase(), unit: "provider-owned-node", unitVerified: true, verified: !!strongest, complete: false, detailsComplete: !!strongest, observedAt: strongest?.observedAt ?? new Date(clock).toISOString(), nodes: strongest?.nodes ?? [], chainCoverage: chains, coverageReason: "canonical_cross_chain_bridge_policy_required" };
  };
}
