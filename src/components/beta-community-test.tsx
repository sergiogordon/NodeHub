import { useRef, useState } from 'react';
import { Button } from './ui/button';
import { Badge } from './ui/badge';

export type BetaCommunityState = {
  mode: 'synthetic'; initializedAt: number | null; clockOffsetMs: number; lastActionAt: number | null; nextDraft: number;
  recipients: { id: string; label: string; muted: boolean; supportHold: boolean; stopRequested: boolean; fixtureCooldown: boolean; lastContactAt: number | null }[];
  drafts: { id: string; recipientId: string; body: string; status: 'review' | 'approved' | 'rejected' | 'delivered' | 'failed' | 'unknown'; createdAt: number }[];
  receipts: { id: string; draftId: string; recipientId: string; at: number; mode: 'synthetic' }[];
  plan: { recipientId: string; reason: string; nextEligibleAt: number | null }[];
};

const reasonLabels: Record<string, string> = {
  READY: 'Eligible at last planning run', MUTED: 'Muted', STOP_REQUEST: 'Stop request stays protected', SUPPORT_HOLD: 'Open support issue',
  COOLDOWN: '72-hour shared contact cooldown', REVIEW_PENDING: 'Existing draft needs review or completion', UNKNOWN_DELIVERY_HOLD: 'Unknown result: retry held',
};

export function BetaCommunityTest({ state, onAction, busy }: {
  state: BetaCommunityState; onAction: (command: Record<string, unknown>) => Promise<void>; busy: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const actionLock = useRef(false);
  const locked = busy || pending;
  async function act(command: Record<string, unknown>, message: string) {
    if (locked || actionLock.current) return;
    actionLock.current = true;
    setPending(true); setError(null); setNotice(null);
    try { await onAction(command); setNotice(message); }
    catch { setError('The test action did not complete. Refresh the test state before retrying; protected drafts stay blocked.'); }
    finally { actionLock.current = false; setPending(false); }
  }
  const recipientLabel = (id: string) => state.recipients.find(person => person.id === id)?.label ?? 'Synthetic recipient';
  return <section aria-label="Community Manager simulation" aria-busy={locked} className="space-y-5 min-w-0">
    <div className="space-y-2 border-b border-[var(--border-soft)] pb-4">
      <h2 className="text-lg font-semibold">Community Manager test</h2>
      <p className="text-sm leading-6 text-[var(--text-muted)]">Plan outreach, review a fixed draft and simulate a delivery to six synthetic recipients. No real messages, provider calls or AI inference run here. Test changes stay in this account’s beta workspace.</p>
      <p className="text-sm">Start with <strong>Plan synthetic audience</strong>, then approve or reject a draft. Muting and support holds are checked again before delivery.</p>
    </div>
    <div className="flex flex-wrap gap-2">
      <Button disabled={locked || state.drafts.length >= 24} onClick={() => void act({ action: 'plan' }, 'Synthetic audience planned. Review the drafts and suppression reasons below.')}>Plan synthetic audience</Button>
      <Button variant="outline" disabled={locked || state.clockOffsetMs + 72 * 3_600_000 > 7 * 24 * 3_600_000} onClick={() => void act({ action: 'advance_time', hours: 72 }, 'Test time advanced by 72 hours. Plan again to check cooldowns.')}>Advance test time 72 hours</Button>
    </div>
    <p className="text-sm text-[var(--text-muted)]">Test clock offset: {state.clockOffsetMs / 3_600_000} hours. Draft limit: 24. A delivery receipt is only a local simulation record.</p>
    {error && <p role="alert" className="state-callout p-3 text-sm">{error}</p>}
    <p role="status" aria-live="polite" aria-atomic="true" className={notice || locked ? 'panel-note' : 'sr-only'}>{locked ? 'Saving synthetic test action…' : notice}</p>
    <section aria-label="Synthetic recipient protections" className="space-y-3">
      <h3 className="font-semibold">Recipient protections</h3>
      <p className="text-sm text-[var(--text-muted)]">Reasons show the last planning run. Plan again after changing a protection or advancing test time. Stop requests cannot be unmuted.</p>
      <ul className="divide-y divide-[var(--border-soft)]">
        {state.recipients.map(person => {
          const plan = state.plan.find(item => item.recipientId === person.id);
          return <li key={person.id} className="py-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-medium">{person.label}</h4><Badge variant={person.stopRequested || person.muted || person.supportHold ? 'warning' : 'muted'}>{person.stopRequested ? 'Stop request' : person.muted ? 'Muted' : person.supportHold ? 'Support hold' : 'Synthetic recipient'}</Badge></div>
            <p className="text-sm text-[var(--text-muted)]">{plan ? reasonLabels[plan.reason] ?? 'Protected' : 'Not planned yet'}{plan?.nextEligibleAt !== null && plan?.nextEligibleAt !== undefined ? ` · Eligible after ${new Date(plan.nextEligibleAt).toISOString().replace('T', ' ').slice(0, 16)} UTC` : ''}</p>
            <fieldset disabled={locked} className="flex flex-wrap gap-x-5 gap-y-3 text-sm"><legend className="sr-only">Protections for {person.label}</legend>
              <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={person.muted} disabled={person.stopRequested} onChange={event => void act({ action: 'protection', recipientId: person.id, control: 'muted', enabled: event.target.checked }, 'Synthetic mute protection saved.')} />Mute</label>
              <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={person.supportHold} onChange={event => void act({ action: 'protection', recipientId: person.id, control: 'supportHold', enabled: event.target.checked }, 'Synthetic support hold saved.')} />Support hold</label>
            </fieldset>
          </li>;
        })}
      </ul>
    </section>
    <section aria-label="Synthetic draft review" className="space-y-3 border-t border-[var(--border-soft)] pt-4">
      <h3 className="font-semibold">Draft review and simulated delivery</h3>
      {!state.drafts.length && <p className="text-sm text-[var(--text-muted)]">No drafts yet. Plan the synthetic audience to create two eligible previews.</p>}
      <ul className="divide-y divide-[var(--border-soft)]">
        {[...state.drafts].reverse().map(draft => {
          const person = state.recipients.find(p => p.id === draft.recipientId);
          const protectedRecipient = person?.muted || person?.supportHold || person?.stopRequested;
          return <li key={draft.id} className="space-y-3 py-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-sm font-medium">{recipientLabel(draft.recipientId)} · {draft.id.replace('synthetic-draft-', 'Draft ')}</h4><Badge variant={draft.status === 'delivered' ? 'success' : draft.status === 'unknown' || draft.status === 'failed' ? 'warning' : 'muted'}>{draft.status === 'delivered' ? 'Simulated delivery recorded' : draft.status === 'review' ? 'Owner review required' : draft.status}</Badge></div>
            <p className="text-sm leading-6 break-words border-l-2 border-[var(--border)] pl-3">{draft.body}</p>
            {draft.status === 'review' && <div className="flex flex-wrap gap-2"><Button disabled={locked || protectedRecipient} onClick={() => void act({ action: 'review', draftId: draft.id, decision: 'approve' }, 'Synthetic draft approved. Choose a simulated delivery result.')}>Approve test draft</Button><Button variant="outline" disabled={locked} onClick={() => void act({ action: 'review', draftId: draft.id, decision: 'reject' }, 'Synthetic draft rejected. No receipt was created.')}>Reject test draft</Button></div>}
            {['approved', 'failed'].includes(draft.status) && <div className="space-y-2"><p className="text-sm text-[var(--text-muted)]">Choose a simulated outcome. A known failure can be retried; an unknown outcome holds the draft and never retries automatically.</p><div className="flex flex-wrap gap-2"><Button disabled={locked || protectedRecipient} onClick={() => void act({ action: 'delivery', draftId: draft.id, outcome: 'delivered' }, 'Local synthetic receipt recorded. Replays cannot create a second receipt.')}>Simulate delivery</Button><Button variant="outline" disabled={locked || protectedRecipient} onClick={() => void act({ action: 'delivery', draftId: draft.id, outcome: 'failed' }, 'Known simulation failure recorded. No receipt or contact cooldown was created.')}>Simulate failure</Button><Button variant="outline" disabled={locked || protectedRecipient} onClick={() => void act({ action: 'delivery', draftId: draft.id, outcome: 'unknown' }, 'Unknown simulation result recorded. Further delivery attempts are held.')}>Simulate unknown result</Button></div></div>}
            {protectedRecipient && ['review', 'approved', 'failed'].includes(draft.status) && <p className="text-sm text-[var(--text-muted)]">Recipient protection blocks approval or delivery. Rejection stays available while awaiting review.</p>}
            {draft.status === 'unknown' && <p className="state-callout p-3 text-sm">Unknown result: no receipt is claimed and retry is held. Reset the synthetic exercise to start again.</p>}
          </li>;
        })}
      </ul>
    </section>
    <section aria-label="Local synthetic receipts" className="space-y-2 border-t border-[var(--border-soft)] pt-4">
      <h3 className="font-semibold">Local receipts ({state.receipts.length})</h3>
      {state.receipts.length ? <ul className="space-y-2 text-sm">{state.receipts.map(receipt => <li key={receipt.id} className="break-words">{recipientLabel(receipt.recipientId)} · {receipt.draftId.replace('synthetic-draft-', 'Draft ')} · simulated once</li>)}</ul> : <p className="text-sm text-[var(--text-muted)]">No simulated deliveries recorded.</p>}
    </section>
    <details className="border-t border-[var(--border-soft)] pt-4 text-sm"><summary className="cursor-pointer min-h-11 font-medium">Restart the synthetic exercise</summary><p className="my-3 text-[var(--text-muted)]">Reset removes only this exercise’s drafts and local receipts and restores its six test recipients. No real messages or account data are changed.</p><Button variant="outline" disabled={locked} onClick={() => void act({ action: 'reset' }, 'Synthetic exercise reset. Plan the audience to start again.')}>Reset community test</Button></details>
  </section>;
}
