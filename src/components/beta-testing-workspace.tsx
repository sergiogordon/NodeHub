import { useEffect, useRef, useState } from 'react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';
import { BetaCommunityTest } from './beta-community-test';
import { BetaTriageTest } from './beta-triage-test';
import { BetaRewardsTest } from './beta-rewards-test';
import { requestBetaTests, betaTestErrorMessage, BetaTestError, type BetaModule, type BetaTestState, type BetaTestCommand } from '../lib/beta-workflow-tests';
import { useSettingsDirty } from '../lib/settings-navigation';
import './beta-testing-workspace.css';

export function BetaTestingWorkspace({ onUnauthorized, initialModule = 'community' }: { onUnauthorized: () => void; initialModule?: BetaModule }) {
  const [module, setModule] = useState<BetaModule>(initialModule);
  const [state, setState] = useState<BetaTestState | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState<BetaTestCommand | null>(null);
  const lock = useRef(false), active = useRef<AbortController | null>(null);
  useSettingsDirty(false, busy);
  useEffect(() => { setModule(initialModule); }, [initialModule]);
  useEffect(() => {
    const controller = new AbortController(); active.current = controller;
    void requestBetaTests(undefined, controller.signal).then(value => { if (!controller.signal.aborted) setState(value); }).catch(cause => {
      if (!controller.signal.aborted) { setError(betaTestErrorMessage(cause)); if (cause instanceof BetaTestError && cause.status === 401) onUnauthorized(); }
    });
    return () => { active.current?.abort(); };
  }, [onUnauthorized]);
  async function perform(command?: BetaTestCommand) {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setError(null); setNotice(null);
    active.current?.abort(); const controller = new AbortController(); active.current = controller;
    try {
      const value = await requestBetaTests(command, controller.signal);
      if (!controller.signal.aborted) { setState(value); setRetry(null); setNotice(command ? 'Synthetic test result saved. No customer message, payment or provider call was made.' : 'Saved test state refreshed.'); return true; }
      return false;
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(betaTestErrorMessage(cause));
        if (cause instanceof BetaTestError && cause.status === 401) { setState(null); setRetry(null); onUnauthorized(); }
        else setRetry(command && (!(cause instanceof BetaTestError) || cause.status === 0 || cause.status >= 500) ? command : null);
      }
      return false;
    } finally { lock.current = false; if (!controller.signal.aborted) setBusy(false); }
  }
  async function action(command: Record<string, unknown>) {
    if (!state || retry) throw new BetaTestError('BETA_TEST_ACTION_UNCONFIRMED', 0);
    const ok = await perform({ module, command, expectedRevision: state.revision, mutationId: crypto.randomUUID() });
    if (!ok) throw new BetaTestError('BETA_TEST_ACTION_UNCONFIRMED', 0);
  }
  return <section className="beta-testing" aria-labelledby="beta-testing-title">
    <header className="beta-testing-heading"><div><h2 id="beta-testing-title">Beta workflow testing</h2><p>Test complete workflows using fixed sample licenses, conversations and recipients. Results are saved separately for your beta account.</p></div><Badge variant="warning">Simulation</Badge></header>
    <p className="state-callout p-4 text-sm">Real community delivery, scheduled provider access and reward claims remain disabled. These tests make no customer sends, payouts, OCR or AI calls. Reward provider record semantics remain unverified.</p>
    <nav className="beta-testing-navigation" aria-label="Beta test workflows">{([['community','Community delivery'],['triage','Scheduled triage'],['rewards','Reward verification']] as const).map(([id,label]) => <Button key={id} variant={module === id ? 'default' : 'outline'} disabled={busy} aria-pressed={module === id} onClick={() => { setModule(id); setNotice(null); }}>{label}</Button>)}</nav>
    <div className="beta-testing-controls"><Button variant="ghost" disabled={busy} onClick={() => void perform()}>Refresh saved tests</Button>{state && <Button variant="ghost" disabled={busy || Boolean(retry)} onClick={() => void action({ action: 'reset' }).catch(() => {})}>Reset this synthetic workflow</Button>}</div>
    {error && <p className="state-callout p-3 text-sm" role="alert">{error}</p>}
    {retry && <Button variant="outline" disabled={busy} onClick={() => void perform(retry)}>Retry the same test request</Button>}
    {notice && <p className="panel-note" role="status">{notice}</p>}
    {busy && <p className="panel-note" role="status">Saving synthetic test state…</p>}
    {!state ? !error && <p className="panel-note" role="status">Loading beta tests…</p> : <fieldset className="beta-testing-content" disabled={Boolean(retry)}>{module === 'community' ? <BetaCommunityTest state={state.community} onAction={action} busy={busy} /> : module === 'triage' ? <BetaTriageTest state={state.triage} onAction={action} busy={busy} /> : <BetaRewardsTest state={state.rewards} onAction={action} busy={busy} />}</fieldset>}
  </section>;
}
