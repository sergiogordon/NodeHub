import { fileURLToPath } from "node:url";
import { assertBridgeConfig, assertKycCountries } from "./schemas.mjs";
import { listVerifiedRoutes, VERIFIED_PUBLIC_ROUTE_CONTRACTS } from "./route-registry.mjs";
import { createVerifiedReadClient } from "./upstream-client.mjs";

const PUBLIC_CANARY_CONTRACTS = Object.freeze({
  "kyc.countries": Object.freeze({ ...VERIFIED_PUBLIC_ROUTE_CONTRACTS["kyc.countries"], validate: assertKycCountries }),
  "bridge.config": Object.freeze({ ...VERIFIED_PUBLIC_ROUTE_CONTRACTS["bridge.config"], validate: assertBridgeConfig }),
});

const enabledRoutes = listVerifiedRoutes();
const unsupportedEnabledRoutes = enabledRoutes.filter((routeId) => !PUBLIC_CANARY_CONTRACTS[routeId]);
if (unsupportedEnabledRoutes.length > 0) {
  throw new Error(`PUBLIC_CANARY_CONTRACT_MISSING_${unsupportedEnabledRoutes.join("_")}`);
}

export const PUBLIC_CANARY_ROUTES = Object.freeze(enabledRoutes);

/**
 * Executes only the currently enabled anonymous reads. No bearer token,
 * wallet selector, mutation, or authenticated route is accepted here.
 */
export async function runPublicCanary({ fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  const client = createVerifiedReadClient({
    fetchImpl,
    routeContracts: PUBLIC_CANARY_CONTRACTS,
    timeoutMs,
  });

  const results = [];
  for (const routeId of PUBLIC_CANARY_ROUTES) {
    const result = await client.read({ routeId });
    results.push({ routeId, status: result.status, schema: "ok" });
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const results = await runPublicCanary();
    console.log(JSON.stringify({ mode: "public-read-only", results }));
  } catch (error) {
    console.error(`Public canary failed: ${error.code ?? "CANARY_FAILED"}`);
    process.exitCode = 1;
  }
}
