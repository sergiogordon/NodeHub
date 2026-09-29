import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  APP_READ_ROUTES,
  OBSERVED_UPSTREAM_ROUTES,
  SERVICE_INTEGRATION_ROUTES,
  VERIFIED_PUBLIC_ROUTE_CONTRACTS,
  listVerifiedRoutes,
} from "./route-registry.mjs";
import { authContractStatus, OBSERVED_AUTH_EVIDENCE } from "./auth-contract.mjs";
import { AUTHENTICATED_READ_CONTRACTS } from "./read-contracts.mjs";
import { assertBridgeConfig, assertKycCountries } from "./schemas.mjs";
import { SOURCE_ONLY_UPSTREAM_ROUTES } from "./source-routes.mjs";
import { SESSION_READ_IDS } from "./live-data.mjs";
import { ALIAS_COMMAND_CONTRACT } from "./license-alias.mjs";
import { MESSAGING_COMMAND_CONTRACT } from "./license-messaging.mjs";
import { LEASE_WRITE_COMMANDS } from "./lease-actions.mjs";
import { LICENSE_PASS_WRITE_COMMANDS } from "./license-pass-provider.mjs";

// The only provider writes approved for live submission. Every other command in
// every registry must stay `liveAccepted: false`, so promoting a new write to
// live requires editing this allowlist in a reviewed change rather than only
// flipping a flag next to the command.
const APPROVED_LIVE_WRITE_COMMANDS = Object.freeze(new Set([
  "licenses.update-alias",
  "licenses.save-settings",
]));

const ENABLED_FIXTURES = Object.freeze({
  "bridge.config": Object.freeze({
    path: new URL("./fixtures/bridge-config.redacted.json", import.meta.url),
    validate: assertBridgeConfig,
  }),
  "kyc.countries": Object.freeze({
    path: new URL("./fixtures/kyc-countries.redacted.json", import.meta.url),
    validate: assertKycCountries,
  }),
});

const AUTHENTICATED_FIXTURE = JSON.parse(readFileSync(fileURLToPath(new URL("./fixtures/authenticated-reads.redacted.json", import.meta.url)), "utf8"));
const AUTHENTICATED_FIXTURE_BODIES = Object.freeze({
  "rewards.balance": AUTHENTICATED_FIXTURE.rewards.balance,
  "rewards.allocations": AUTHENTICATED_FIXTURE.rewards.allocations,
  "rewards.pending-allocations": AUTHENTICATED_FIXTURE.rewards.allocations,
  "rewards.allocations-summary": AUTHENTICATED_FIXTURE.rewards.allocationsSummary,
  "rewards.withdrawals": AUTHENTICATED_FIXTURE.rewards.withdrawals,
  "rewards.daily-statistics": AUTHENTICATED_FIXTURE.rewards.dailyStatistics,
  "statistics.incentives-by-hour": AUTHENTICATED_FIXTURE.statistics.incentivesByHour,
  "statistics.withdrawals-summary": AUTHENTICATED_FIXTURE.statistics.withdrawalsSummary,
  "statistics.fleet-summary": AUTHENTICATED_FIXTURE.statistics.fleetSummary,
  "statistics.license-performance": AUTHENTICATED_FIXTURE.statistics.licensePerformance,
  "statistics.license-daily": AUTHENTICATED_FIXTURE.statistics.licenseDaily,
  "statistics.license-events": AUTHENTICATED_FIXTURE.statistics.licenseEvents,
  "license.analytics-by-license": AUTHENTICATED_FIXTURE.licenses.analyticsByLicense,
  "lease.id-by-license": AUTHENTICATED_FIXTURE.licenses.leaseDetails,
  "licenses.groups": AUTHENTICATED_FIXTURE.licenses.groups,
  "licenses.list": AUTHENTICATED_FIXTURE.licenses.list,
  "licenses.settings": AUTHENTICATED_FIXTURE.licenses.settings,
  "licenses.ids": AUTHENTICATED_FIXTURE.licenses.ids,
  "licenses.activation-credits": AUTHENTICATED_FIXTURE.licenses.activationCredits,
  "licenses.activation-credit-transactions": AUTHENTICATED_FIXTURE.licenses.activationCreditTransactions,
  "licenses.ban-list": AUTHENTICATED_FIXTURE.licenses.banList,
  "licenses.uno-summary": AUTHENTICATED_FIXTURE.licenses.summary,
  "kyc.status": AUTHENTICATED_FIXTURE.kyc,
  "wallet.settings": AUTHENTICATED_FIXTURE.wallet,
  "messaging.conversations": AUTHENTICATED_FIXTURE.messaging,
  "messaging.conversation": AUTHENTICATED_FIXTURE.messagingDetail.conversation,
  "messaging.conversation-for-lease": AUTHENTICATED_FIXTURE.messagingDetail.conversationForLease,
  "messaging.eligibility": AUTHENTICATED_FIXTURE.messagingDetail.eligibility,
  "messaging.opt-in": AUTHENTICATED_FIXTURE.messagingOptIn,
  "licenses.active-leases-by-ulo": AUTHENTICATED_FIXTURE.licenses.activeLeasesByUlo,
  "bridge.transit-assets": AUTHENTICATED_FIXTURE.bridge.transitAssets,
  "bridge.quote": AUTHENTICATED_FIXTURE.bridge.quote,
  "bridge.requests": AUTHENTICATED_FIXTURE.bridge.requests,
});

function readFixture(url) {
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8"));
}

function fixtureIsRedacted(value) {
  const serialized = JSON.stringify(value);
  return !/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(serialized)
    && !/\beyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\b/.test(serialized)
    && !/\bBearer\s+[A-Za-z0-9._~-]{16,}/i.test(serialized)
    && !/\b(?:access|refresh)[_-]?token\s*[:=]\s*["'][^"']{12,}["']/i.test(serialized)
    && !/\b0x[a-f0-9]{40}\b/i.test(serialized);
}

function addError(errors, code, detail) {
  errors.push(detail ? `${code}:${detail}` : code);
}

export function runContractAudit() {
  const errors = [];
  const enabledRoutes = listVerifiedRoutes();
  const sourceOnlyIds = new Set(Object.keys(SOURCE_ONLY_UPSTREAM_ROUTES));

  for (const [pathname, definition] of Object.entries(APP_READ_ROUTES)) {
    if (!Array.isArray(definition.sources) || definition.sources.length === 0) {
      addError(errors, "APP_ROUTE_SOURCES_INVALID", pathname);
      continue;
    }
    for (const routeId of definition.sources) {
      if (!OBSERVED_UPSTREAM_ROUTES[routeId]) addError(errors, "APP_ROUTE_SOURCE_NOT_REGISTERED", `${pathname}:${routeId}`);
    }
  }

  for (const [pathname, definition] of Object.entries(SERVICE_INTEGRATION_ROUTES)) {
    if (APP_READ_ROUTES[pathname]) addError(errors, "SERVICE_INTEGRATION_ROUTE_IN_BROWSER_REGISTRY", pathname);
    if (definition.method !== "POST" || definition.readOnly !== true || definition.serviceAuth !== "bearer-token"
      || definition.accountScope !== "explicit-tenant-allowlist" || definition.providerSessionRequired !== true) {
      addError(errors, "SERVICE_INTEGRATION_ROUTE_POLICY_INVALID", pathname);
    }
    for (const sourceId of definition.sources ?? []) {
      if (!SESSION_READ_IDS.includes(sourceId) || AUTHENTICATED_READ_CONTRACTS[sourceId]?.readOnly !== true) {
        addError(errors, "SERVICE_INTEGRATION_SOURCE_NOT_READ_ONLY", `${pathname}:${sourceId}`);
      }
    }
  }

  for (const routeId of Object.keys(VERIFIED_PUBLIC_ROUTE_CONTRACTS)) {
    const route = OBSERVED_UPSTREAM_ROUTES[routeId];
    if (!route || route.enabled !== true) addError(errors, "PUBLIC_CONTRACT_NOT_ENABLED", routeId);
  }

  for (const routeId of enabledRoutes) {
    const route = OBSERVED_UPSTREAM_ROUTES[routeId];
    const contract = VERIFIED_PUBLIC_ROUTE_CONTRACTS[routeId];
    const fixture = ENABLED_FIXTURES[routeId];

    if (!route) addError(errors, "ENABLED_ROUTE_NOT_REGISTERED", routeId);
    if (!contract) addError(errors, "ENABLED_ROUTE_CONTRACT_MISSING", routeId);
    if (!fixture) addError(errors, "ENABLED_ROUTE_FIXTURE_MISSING", routeId);
    if (sourceOnlyIds.has(routeId)) addError(errors, "SOURCE_ONLY_ROUTE_ENABLED", routeId);
    if (route?.method === null || route?.enabled !== true) addError(errors, "ENABLED_ROUTE_FLAGS_INVALID", routeId);
    if (route?.safety) addError(errors, "NON_PUBLIC_SAFETY_ROUTE_ENABLED", routeId);
    if (contract && contract.readOnly !== true) addError(errors, "ENABLED_ROUTE_NOT_READ_ONLY", routeId);
    if (contract && route && contract.method !== route.method) addError(errors, "ENABLED_ROUTE_METHOD_MISMATCH", routeId);

    if (fixture) {
      try {
        const body = readFixture(fixture.path);
        fixture.validate(body);
        if (!fixtureIsRedacted(body)) addError(errors, "ENABLED_ROUTE_FIXTURE_NOT_REDACTED", routeId);
      } catch (error) {
        addError(errors, "ENABLED_ROUTE_FIXTURE_INVALID", `${routeId}:${error.message}`);
      }
    }
  }

  for (const [routeId, route] of Object.entries(OBSERVED_UPSTREAM_ROUTES)) {
    if (route.enabled !== true) continue;
    if (route.safety === "write-unknown") addError(errors, "MUTATION_ROUTE_ENABLED", routeId);
  }

  for (const [routeId, contract] of Object.entries(AUTHENTICATED_READ_CONTRACTS)) {
    const route = OBSERVED_UPSTREAM_ROUTES[routeId];
    const fixture = AUTHENTICATED_FIXTURE_BODIES[routeId];
    if (!route) addError(errors, "AUTHENTICATED_CONTRACT_ROUTE_MISSING", routeId);
    if (fixture === undefined) addError(errors, "AUTHENTICATED_CONTRACT_FIXTURE_MISSING", routeId);
    if (route?.enabled === true) addError(errors, "AUTHENTICATED_ROUTE_ENABLED_BEFORE_GATE", routeId);
    if (contract.readOnly !== true) addError(errors, "AUTHENTICATED_CONTRACT_NOT_READ_ONLY", routeId);
    if (route && contract.method !== route.method) addError(errors, "AUTHENTICATED_CONTRACT_METHOD_MISMATCH", routeId);
    if (fixture !== undefined) {
      try {
        contract.validate(fixture);
      } catch (error) {
        addError(errors, "AUTHENTICATED_FIXTURE_INVALID", `${routeId}:${error.message}`);
      }
    }
  }

  for (const routeId of Object.keys(SOURCE_ONLY_UPSTREAM_ROUTES)) {
    const route = OBSERVED_UPSTREAM_ROUTES[routeId];
    if (!route || route.enabled === true) addError(errors, "SOURCE_ONLY_ROUTE_INVARIANT_FAILED", routeId);
  }

  for (const routeId of ["auth.web3", "auth.refresh", "auth.logout", "auth.user"]) {
    if (OBSERVED_UPSTREAM_ROUTES[routeId]?.enabled === true) addError(errors, "AUTH_ROUTE_ENABLED_BEFORE_GATE", routeId);
  }

  const authStatus = authContractStatus(OBSERVED_AUTH_EVIDENCE);
  const aliasSource = SOURCE_ONLY_UPSTREAM_ROUTES[ALIAS_COMMAND_CONTRACT.id];
  if (aliasSource?.path !== ALIAS_COMMAND_CONTRACT.path || aliasSource?.method !== ALIAS_COMMAND_CONTRACT.method || !ALIAS_COMMAND_CONTRACT.confirmationRequired || !ALIAS_COMMAND_CONTRACT.readbackRequired) addError(errors, "ALIAS_COMMAND_CONTRACT_INVALID");
  if (ALIAS_COMMAND_CONTRACT.liveAccepted !== APPROVED_LIVE_WRITE_COMMANDS.has(ALIAS_COMMAND_CONTRACT.id)) addError(errors, "ALIAS_COMMAND_APPROVAL_MISMATCH");
  const messagingSource = SOURCE_ONLY_UPSTREAM_ROUTES[MESSAGING_COMMAND_CONTRACT.id];
  if (messagingSource?.path !== MESSAGING_COMMAND_CONTRACT.path || messagingSource?.method !== MESSAGING_COMMAND_CONTRACT.method || messagingSource?.safety !== "write-unknown") addError(errors, "MESSAGING_COMMAND_CONTRACT_INVALID");
  if (!MESSAGING_COMMAND_CONTRACT.confirmationRequired || !MESSAGING_COMMAND_CONTRACT.readbackRequired || MESSAGING_COMMAND_CONTRACT.liveAccepted !== APPROVED_LIVE_WRITE_COMMANDS.has(MESSAGING_COMMAND_CONTRACT.id)) addError(errors, "MESSAGING_COMMAND_GATE_INVALID");
  for (const command of LEASE_WRITE_COMMANDS) {
    const source = SOURCE_ONLY_UPSTREAM_ROUTES[command.id];
    if (source?.path !== command.path || source?.method !== command.method || source?.safety !== "write-unknown") addError(errors, "LEASE_COMMAND_CONTRACT_INVALID", command.id);
    if (!command.confirmationRequired || !command.readbackRequired) addError(errors, "LEASE_COMMAND_GATE_INVALID", command.id);
    if (command.liveAccepted !== APPROVED_LIVE_WRITE_COMMANDS.has(command.id)) addError(errors, "LEASE_COMMAND_APPROVAL_MISMATCH", command.id);
  }
  for (const command of LICENSE_PASS_WRITE_COMMANDS) {
    const source = SOURCE_ONLY_UPSTREAM_ROUTES[command.id];
    if (source?.path !== command.path || source?.method !== command.method || source?.safety !== "write-unknown") addError(errors, "LICENSE_PASS_COMMAND_CONTRACT_INVALID", command.id);
    if (!command.confirmationRequired || !command.readbackRequired) addError(errors, "LICENSE_PASS_COMMAND_GATE_INVALID", command.id);
    // The License Pass sequence is not approved: it shares the
    // `licenses.save-settings` id with the lease-settings editor, but it is only
    // reachable inside the two-write generate-lease flow, which stays behind its
    // own `LICENSE_PASS_WRITE_APPROVED` gate. So every command here must remain
    // `liveAccepted: false`, even the one whose id is approved elsewhere.
    if (command.liveAccepted !== false) addError(errors, "LICENSE_PASS_COMMAND_APPROVAL_MISMATCH", command.id);
  }
  for (const id of SESSION_READ_IDS) {
    const contract = AUTHENTICATED_READ_CONTRACTS[id];
    if (!contract || contract.readOnly !== true || !Object.hasOwn(AUTHENTICATED_FIXTURE_BODIES, id)) addError(errors, "SESSION_READ_CONTRACT_MISSING", id);
    if (sourceOnlyIds.has(id) || OBSERVED_UPSTREAM_ROUTES[id]?.safety === "write-unknown") addError(errors, "SESSION_READ_UNSAFE", id);
  }
  // Two registries can name the same provider command (`licenses.save-settings`
  // appears in both the lease-settings editor and the License Pass sequence).
  // Report at the command-id level and keep first-seen order, but treat an id as
  // approved when any registry that owns a live path approves it; the
  // per-registry checks above are what keep the unapproved path fail-closed.
  const sessionWriteCommandMap = new Map();
  for (const command of [...LEASE_WRITE_COMMANDS, ...LICENSE_PASS_WRITE_COMMANDS]) {
    const previous = sessionWriteCommandMap.get(command.id);
    sessionWriteCommandMap.set(command.id, { id: command.id, liveAccepted: (previous?.liveAccepted ?? false) || command.liveAccepted === true });
  }
  const sessionWriteCommands = [...sessionWriteCommandMap.values()];
  return Object.freeze({
    ok: errors.length === 0,
    errors: Object.freeze(errors),
    enabledRoutes: Object.freeze(enabledRoutes),
    enabledFixtureCount: enabledRoutes.filter((routeId) => ENABLED_FIXTURES[routeId]).length,
    sessionReadCount: SESSION_READ_IDS.length,
    sessionWriteCommands: Object.freeze([
      { id: ALIAS_COMMAND_CONTRACT.id, liveAccepted: ALIAS_COMMAND_CONTRACT.liveAccepted },
      ...sessionWriteCommands,
    ]),
    sourceOnlyRouteCount: sourceOnlyIds.size,
    authenticatedContractCount: Object.keys(OBSERVED_UPSTREAM_ROUTES).filter((routeId) => !enabledRoutes.includes(routeId)).length,
    authenticatedFixtureContractCount: Object.keys(AUTHENTICATED_READ_CONTRACTS).length,
    serviceIntegrationRouteCount: Object.keys(SERVICE_INTEGRATION_ROUTES).length,
    authContractVerifiedByDefault: authStatus.verified,
    authContractMissingByDefault: Object.freeze([...authStatus.missing]),
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const result = runContractAudit();
  console.log(JSON.stringify(result));
  if (!result.ok || result.authContractVerifiedByDefault) process.exitCode = 1;
}
