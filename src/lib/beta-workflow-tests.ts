import type { BetaCommunityState } from '../components/beta-community-test';
import type { BetaTriageState } from '../components/beta-triage-test';
import type { BetaRewardsState } from '../components/beta-rewards-test';

export type BetaModule = 'community' | 'triage' | 'rewards';
export type BetaTestState = { version: 1; mode: 'synthetic'; revision: number; community: BetaCommunityState; triage: BetaTriageState; rewards: BetaRewardsState };
export type BetaTestCommand = { module: BetaModule; command: Record<string, unknown>; expectedRevision: number; mutationId: string };
export class BetaTestError extends Error {
  constructor(readonly code: string, readonly status: number) { super(code); }
}
export async function requestBetaTests(command?: BetaTestCommand, signal?: AbortSignal): Promise<BetaTestState> {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  if (signal?.aborted) controller.abort();
  const timer = setTimeout(cancel, 20000);
  try {
    const response = await fetch('/api/beta/workflow-tests', { method: command ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal,
      ...(command ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(command) } : {}) });
    const body = await response.json();
    if (!response.ok) throw new BetaTestError(body?.error?.code ?? 'BETA_TEST_REQUEST_FAILED', response.status);
    const data = body?.data;
    if (body.version !== 1 || data?.version !== 1 || data.mode !== 'synthetic' || !Number.isSafeInteger(data.revision) || data.revision < 0
      || data.community?.mode !== 'synthetic' || data.triage?.mode !== 'synthetic' || data.rewards?.mode !== 'synthetic' || data.rewards.providerSemanticsVerified !== false) throw new BetaTestError('BETA_TEST_RESPONSE_INVALID', 502);
    return data;
  } catch (error) {
    if (error instanceof BetaTestError) throw error;
    throw new BetaTestError('BETA_TEST_OUTCOME_UNKNOWN', 0);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
}
export function betaTestErrorMessage(error: unknown) {
  const code = error instanceof BetaTestError ? error.code : '';
  return ({ SIGN_IN_REQUIRED: 'Your session expired. Sign in again to continue testing.', BETA_TEST_UNAVAILABLE: 'These test workflows are available only in private beta.',
    BETA_TEST_OWNER_REQUIRED: 'Only the account owner can run these beta tests.', BETA_TEST_STATE_CHANGED: 'Another tab changed the test state. Refresh before trying another action.',
    BETA_TEST_MUTATION_REUSED: 'This test request differs from the recorded request. Refresh to inspect the saved state.',
    BETA_TEST_OUTCOME_UNKNOWN: 'The test response was interrupted. Refresh to inspect saved results, or retry the same request safely.',
    BETA_TEST_RESPONSE_INVALID: 'The test response could not be verified. Refresh to inspect the saved state.',
    BETA_TEST_LIMIT_REACHED: 'The test history limit was reached. Reset this synthetic workflow before continuing.' } as Record<string,string>)[code]
    ?? 'This test action was refused. Review the current state and refresh before continuing.';
}
