import { useCallback, useEffect, useRef, useState } from 'react';
import { enterDraftReview } from '../lib/message-draft-entry';
import { requestDraftBatch, type DraftBatch, type DraftBatchItem } from '../lib/message-draft-batch';
import { LicenseMessagingError, licenseMessagingErrorMessage, type SupportRun } from '../lib/bff-client';
import type { HistoryContext } from './license-history';
import { LicenseMessaging } from './license-messaging';
import { Button } from './ui/button';
import './message-draft-batch.css';

/** Queue note. A blocked entry (coverage/ordering) is labelled for humans, never left as a bare code. */
function batchItemNote(item: DraftBatchItem): string {
  if (item.state === 'stale') {
    if (item.reason === 'MESSAGE_BATCH_CONTEXT_TRUNCATED') return 'more unread history than a batch can review safely · open the conversation to review it directly';
    if (item.reason === 'MESSAGE_ORDER_AMBIGUOUS') return 'recent messages cannot be ordered safely · open the conversation to review it directly';
  }
  return `${item.state.replaceAll('_', ' ')}${item.reason ? ` · ${item.reason.replaceAll('_', ' ').toLowerCase()}` : ''}`;
}
const staleExplanation = (item: DraftBatchItem) => item.reason === 'MESSAGE_BATCH_CONTEXT_TRUNCATED'
  ? 'This conversation has more unread history than a batch can review safely. This saved draft is blocked here; open the conversation to review it directly.'
  : item.reason === 'MESSAGE_ORDER_AMBIGUOUS'
    ? 'Recent messages in this conversation cannot be ordered safely, so this saved draft is blocked here. Open the conversation to review it directly.'
    : 'A newer reply or changed eligibility invalidated this draft. Review the current conversation before preparing another batch.';

/** Mounted only by the explicit inbox drafting action. Reload returns to inbox. */
export function MessageDraftBatch({ history, entryRequestId, onClose, onSent }: { history: HistoryContext; entryRequestId: string; onClose: () => void; onSent: () => void }) {
  const [batch, setBatch] = useState<DraftBatch | null>(null), [selected, setSelected] = useState<string | null>(null), [run, setRun] = useState<SupportRun | null>(null);
  const [busy, setBusy] = useState(false), [editorBusy, setEditorBusy] = useState(false), [error, setError] = useState(''), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false);
  const running = useRef(false), alive = useRef(true), editTimer = useRef<number | null>(null), editTail = useRef<Promise<void>>(Promise.resolve());
  const latestEdit = useRef<{ batchId: string; itemId: string; edit: string } | null>(null);
  const unauthorizedRef = useRef(history.onUnauthorized); unauthorizedRef.current = history.onUnauthorized;
  const report = useCallback((e: unknown) => { if (!alive.current) return; setError(e instanceof LicenseMessagingError && e.code === 'OWNER_BETA_PAUSED' ? licenseMessagingErrorMessage(e.code) : e instanceof Error ? e.message : 'The saved batch is unavailable. Refresh before continuing.'); if (e instanceof LicenseMessagingError && e.status === 401) unauthorizedRef.current(); }, []);
  const adopt = useCallback((value: DraftBatch | null) => { if (alive.current) setBatch(previous => !value || !previous || value.batchId !== previous.batchId || value.revision >= previous.revision ? value : previous); }, []);
  const selectionEpoch = useRef(0), batchEpoch = useRef(0);
  const selectedRef = useRef(selected); selectedRef.current = selected;
  const refresh = useCallback(async () => { if (running.current) return; try { const epoch = batchEpoch.current; const requestedItem = selectedRef.current; const result = await requestDraftBatch(null, requestedItem ?? undefined); if (epoch !== batchEpoch.current || !alive.current) return; if (requestedItem && selectedRef.current === requestedItem) setRun(result.run); adopt(result.batch); } catch (e) { report(e); } finally { if (alive.current) setLoading(false); } }, [adopt, report]);
  const entryEpoch = useRef(0);
  useEffect(() => {
    alive.current = true; running.current = true;
    const epoch = ++entryEpoch.current;
    ++batchEpoch.current; ++selectionEpoch.current; selectedRef.current = null;
    setSelected(null); setRun(null);
    setBusy(true);
    void enterDraftReview({ requestId: entryRequestId, active: () => alive.current && running.current && entryEpoch.current === epoch,
      onBatch: adopt, onDraft: (item, result) => { selectedRef.current = item.itemId; setSelected(item.itemId); setRun(result.run); },
    }).catch(e => { if (entryEpoch.current === epoch) report(e); }).finally(() => { if (alive.current && entryEpoch.current === epoch) { running.current = false; setBusy(false); setLoading(false); } });
    return () => { alive.current = false; running.current = false; ++entryEpoch.current; if (editTimer.current !== null) window.clearTimeout(editTimer.current); };
  }, [entryRequestId, adopt, report]);
  const flushEdit = async () => {
    if (editTimer.current !== null) window.clearTimeout(editTimer.current);
    const value = latestEdit.current; latestEdit.current = null;
    if (!value) { await editTail.current; return; }
    setSaving(true);
    const operation = editTail.current.then(async () => { const result = await requestDraftBatch({ action: 'save', ...value }); adopt(result.batch); });
    const recovered = operation.catch(async e => {
      if (e instanceof LicenseMessagingError && /STALE|REPLIED|RESTRICTED|BINDING/.test(e.code)) {
        latestEdit.current = null;
        const fresh = await requestDraftBatch(null, value.itemId); adopt(fresh.batch);
        if (alive.current && selectedRef.current === value.itemId) setRun(fresh.run);
        return;
      }
      latestEdit.current ??= value; report(e); throw e;
    });
    editTail.current = recovered.catch(() => {});
    try { await recovered; } finally { if (alive.current) setSaving(false); }
  };
  const saveEdit = (edit: string) => {
    if (!batch || !selected) return;
    latestEdit.current = { batchId: batch.batchId, itemId: selected, edit };
    setSaving(true);
    if (editTimer.current !== null) window.clearTimeout(editTimer.current);
    editTimer.current = window.setTimeout(() => { void flushEdit().catch(() => {}); }, 500);
  };
  const drive = async (initial: DraftBatch) => {
    running.current = true; setBusy(true); setError(''); let value = initial;
    try {
      // Server bounds 10 items and 20 pages. An existing lease needs a human
      // refresh/resume after completion; never spin or duplicate its dispatch.
      while (alive.current && running.current && value.state === 'ready' && !value.lease) {
        const result = await requestDraftBatch({ action: 'advance', batchId: value.batchId });
        if (!result.batch) throw new Error('The saved batch disappeared. Refresh its status.');
        value = result.batch; adopt(value);
      }
    } catch (e) { running.current = false; report(e); }
    finally { running.current = false; if (alive.current) setBusy(false); }
  };
  const beginNew = async () => {
    if (running.current || busy || editorBusy) return;
    const epoch = ++entryEpoch.current;
    ++batchEpoch.current; ++selectionEpoch.current; selectedRef.current = null;
    running.current = true; setBusy(true);
    try {
      await flushEdit(); setError(''); setSelected(null); setRun(null);
      if (!alive.current || !running.current || entryEpoch.current !== epoch) return;
      await enterDraftReview({ requestId: crypto.randomUUID(), forceNew: true, active: () => alive.current && running.current && entryEpoch.current === epoch,
        onBatch: adopt, onDraft: (item, result) => { selectedRef.current = item.itemId; setSelected(item.itemId); setRun(result.run); },
      });
    } catch (e) { if (entryEpoch.current === epoch) report(e); } finally { if (alive.current && entryEpoch.current === epoch) { running.current = false; setBusy(false); } }
  };
  const control = async (action: 'pause' | 'resume' | 'cancel') => {
    if (!batch) return; running.current = false; setError('');
    try { await flushEdit(); const result = await requestDraftBatch({ action, batchId: batch.batchId }); adopt(result.batch); if (action === 'resume' && result.batch) await drive(result.batch); }
    catch (e) { report(e); }
  };
  const select = async (item: DraftBatchItem) => {
    if (running.current || editorBusy || busy) return; setError(''); const epoch = ++selectionEpoch.current, requestedBatchEpoch = batchEpoch.current;
    try { await flushEdit(); const result = await requestDraftBatch(null, item.itemId); if (requestedBatchEpoch !== batchEpoch.current) return; adopt(result.batch); if (alive.current && selectionEpoch.current === epoch) { selectedRef.current = item.itemId; setSelected(item.itemId); setRun(result.run); } }
    catch (e) { report(e); }
  };
  const item = batch?.items.find(value => value.itemId === selected);
  const next = batch?.items.slice((batch.items.findIndex(value => value.itemId === selected)) + 1).find(value => value.state === 'generated');
  const skip = async () => {
    if (!batch || !item || editorBusy) return;
    try { await flushEdit(); const result = await requestDraftBatch({ action: 'skip', batchId: batch.batchId, itemId: item.itemId }); adopt(result.batch); if (next) await select(next); else { selectedRef.current = null; setSelected(null); setRun(null); } }
    catch (e) { report(e); }
  };
  const close = async () => { running.current = false; ++entryEpoch.current; ++batchEpoch.current; ++selectionEpoch.current; try { await flushEdit(); if (batch?.state === "ready") await requestDraftBatch({ action: "pause", batchId: batch.batchId }); onClose(); } catch (e) { if (alive.current) { setBusy(false); setLoading(false); } report(e); } };
  return <section className="message-batch" aria-label="Saved draft review batch" aria-busy={loading}>
    <header className="message-workspace-header"><div><h3>Draft and review unread conversations</h3><p>Saved drafts open first. Missing replies are prepared in batches of four within your consent and allowance. Review each reply before sending.</p></div><Button size="sm" variant="ghost" disabled={editorBusy || saving} onClick={() => void close()}>Back to inbox</Button></header>
    {loading && <p role="status">{batch ? 'Preparing your draft queue… Saved drafts appear as they are ready.' : 'Opening your saved draft queue…'}</p>}
    {!loading && batch?.state === 'completed' && !batch.items.some(item => item.state === 'generated') && <p role="status">No current drafts to review in this queue. Conversations may already be answered, restricted, or have no reply needed.</p>}
    {batch && <>
      <p role="status">Batch {batch.state} · {batch.items.filter(value => value.runId).length} saved results · {batch.inspected} inspected · maximum {batch.limit}{batch.reason ? ` · ${batch.reason.replaceAll('_', ' ').toLowerCase()}` : ''}{batch.lease ? ' · A request may still be finishing; refresh before resuming.' : ''}</p>
      <div className="message-batch-actions">
        {['completed', 'cancelled'].includes(batch.state) && <Button size="sm" variant="outline" disabled={busy || editorBusy || saving || Boolean(batch.lease)} onClick={() => void beginNew()}>Draft new unread queue</Button>}
        {!['completed', 'cancelled'].includes(batch.state) && <><Button size="sm" variant="outline" disabled={editorBusy || saving} onClick={() => void control('pause')}>Pause batch</Button><Button size="sm" variant="outline" disabled={busy || editorBusy || saving} onClick={() => void control('resume')}>Resume batch</Button><Button size="sm" variant="outline" disabled={editorBusy || saving} onClick={() => void control('cancel')}>Cancel remaining</Button></>}
        <Button size="sm" variant="ghost" disabled={busy || editorBusy} onClick={() => void refresh()}>Refresh saved status</Button>
      </div>
      <p className="panel-note">Cancellation stops the next dispatch. A request already in progress can finish and remains saved. Back stops the next dispatch. Opening this queue reuses saved results.</p>
      <div className="message-batch-list" aria-label="Batch review results">{batch.items.map(value => <button className="message-search-result" type="button" key={value.itemId} disabled={editorBusy || busy || saving} aria-pressed={selected === value.itemId} onClick={() => void select(value)}><span><strong>{value.alias || 'Unnamed operator'}</strong><small>{batchItemNote(value)}</small></span></button>)}</div>
      {item && <div className="message-batch-review"><div className="message-batch-actions"><p>Review {batch.items.findIndex(value => value.itemId === item.itemId) + 1} of {batch.items.length} · {item.alias || item.licenseId}</p><Button size="sm" variant="outline" disabled={busy || editorBusy || saving || !next} onClick={() => { if (next) void select(next); }}>Next draft</Button><Button size="sm" variant="outline" disabled={busy || editorBusy || saving || item.state === 'generating'} onClick={() => void skip()}>Skip and next</Button></div>
        {busy ? <p role="status">Preparing remaining drafts… You can pause after the current request to begin editing.</p> : run && item.state === 'generated' ? <LicenseMessaging key={`${history.identity}:${item.itemId}`} {...history} licenseId={item.licenseId} conversationId={item.conversationId} page={1} licenseAlias={item.alias} initialSupportRun={run} initialDraft={item.edit ?? run.finalReply ?? run.customerDraft ?? ''} onDraftChange={saveEdit} onBusyChange={setEditorBusy} onSent={() => {
            latestEdit.current = null;
            if (editTimer.current !== null) window.clearTimeout(editTimer.current);
            onSent(); void refresh();
          }} /> : <>
            <p role="status">{item.state === 'stale' ? staleExplanation(item) : 'This item has no current generated draft. Its saved result remains available for manual follow-up.'}</p>
            {item.state === 'stale' && item.edit && <section className="message-batch-saved-edit" aria-label="Saved edit for manual follow-up">
              <strong>Saved edit for manual follow-up</strong>
              <p>{item.edit}</p>
            </section>}
          </>}
      </div>}
    </>}
    {saving && <p role="status">Saving edits…</p>}{error && <div className="message-inline-error" role="alert"><span>{error}</span><Button size="sm" variant="outline" onClick={() => { setError(''); void refresh(); }}>Refresh saved status</Button></div>}
  </section>;
}
