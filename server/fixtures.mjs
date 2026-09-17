/**
 * Redacted fixtures exposed as data rather than filesystem reads.
 *
 * The BFF has to run in both the Node profile and the Cloudflare Worker, so the
 * fixture JSON is imported as a module. `readFileSync(new URL(...))` works in
 * Node but not in the Workers runtime.
 */
import authenticatedReads from "./fixtures/authenticated-reads.redacted.json" with { type: "json" };
import bridgeConfig from "./fixtures/bridge-config.redacted.json" with { type: "json" };
import kycCountries from "./fixtures/kyc-countries.redacted.json" with { type: "json" };

export const authenticatedReadsFixture = authenticatedReads;
export const bridgeConfigFixture = bridgeConfig;
export const kycCountriesFixture = kycCountries;
