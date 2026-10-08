import { ProviderError } from './provider-http.mjs';
import { initialCommunityState, applyCommunityAction } from './beta-community-simulator.mjs';
import { initialTriageState, applyTriageAction } from './beta-triage-simulator.mjs';
import { initialRewardsState, applyRewardsAction } from './beta-rewards-simulator.mjs';

export const BETA_TEST_ROUTE = '/api/beta/workflow-tests';
export const MAX_BETA_TEST_COMMAND_BYTES = 4096;
const reducers = { community: applyCommunityAction, triage: applyTriageAction, rewards: applyRewardsAction };
export function emptyBetaTestState() {
  return { version: 1, mode: 'synthetic', revision: 0, community: initialCommunityState(), triage: initialTriageState(), rewards: initialRewardsState() };
}
export function parseBetaTestCommand(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'command,expectedRevision,module,mutationId'
    || !Object.hasOwn(reducers, value.module)
    || !Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0 || value.expectedRevision >= 1000000
    || typeof value.mutationId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(value.mutationId)
    || !value.command || typeof value.command !== 'object' || Array.isArray(value.command)
    || JSON.stringify(value).length > MAX_BETA_TEST_COMMAND_BYTES) throw new ProviderError('BETA_TEST_COMMAND_INVALID', 400);
  return structuredClone(value);
}
export function applyBetaTestCommand(current, command, nowMs) {
  const next = structuredClone(current);
  if (command.command.action === 'reset') {
    if (Object.keys(command.command).length !== 1) throw new ProviderError('BETA_TEST_COMMAND_INVALID', 400);
    next[command.module] = emptyBetaTestState()[command.module];
  } else next[command.module] = reducers[command.module](next[command.module], command.command, nowMs);
  next.revision = current.revision + 1;
  if (JSON.stringify(next).length > 48000) throw new ProviderError('BETA_TEST_LIMIT_REACHED', 409);
  return next;
}
