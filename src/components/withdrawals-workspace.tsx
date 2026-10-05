import { useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowUpRight, Plus, WalletCards } from "lucide-react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { DashboardDialog } from "./dashboard-dialog";
import { DataTable } from "./data-table";
import { getRewardsWithdrawals, type DashboardSummary, type RewardsHistory } from "../lib/bff-client";
import { formatRewards, formatTimestampUtc, parseMicros } from "../lib/reward-format";
import { draftAmountMicros, exactRewardAmount, readDestinationBook, readWithdrawalCapabilities, saveDestination, WithdrawalError, type DestinationBook, type SavedDestination, type WithdrawalCapabilities } from "../lib/withdrawals";
import { withdrawalObservations } from "../lib/withdrawal-observations";
import "./withdrawals-workspace.css";

export function WithdrawalsWorkspace({ summary, balanceUnavailable, revision, onUnauthorized }: { summary: DashboardSummary | null; balanceUnavailable: boolean; revision: number; onUnauthorized: () => void }) {
  const [capabilities, setCapabilities] = useState<WithdrawalCapabilities | null>(null);
  const [book, setBook] = useState<DestinationBook | null>(null);
  const [history, setHistory] = useState<RewardsHistory | null>(null);
  const [historyUnavailable, setHistoryUnavailable] = useState(false);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [message, setMessage] = useState("");
  const [amount, setAmount] = useState("");
  const [selected, setSelected] = useState<SavedDestination | null>(null);
  const [dialog, setDialog] = useState<"add" | "review" | SavedDestination | null>(null);
  const [label, setLabel] = useState("");
  const [methodIndex, setMethodIndex] = useState("");
  const [address, setAddress] = useState("");
  const [memo, setMemo] = useState("");
  const inFlight = useRef(false);
  const generation = useRef(0);
  const mutation = useRef<AbortController | null>(null);
  useEffect(() => {
    const current = ++generation.current;
    const controller = new AbortController();
    setLoading(true); setBook(null); setCapabilities(null); setHistory(null); setSelected(null); setDialog(null);
    void Promise.allSettled([readWithdrawalCapabilities(controller.signal), readDestinationBook(controller.signal), getRewardsWithdrawals(page, undefined, controller.signal)]).then(results => {
      if (controller.signal.aborted || generation.current !== current) return;
      if (results.some(result => result.status === "rejected" && result.reason?.status === 401)) { onUnauthorized(); return; }
      if (results[0].status === "fulfilled") setCapabilities(results[0].value);
      if (results[1].status === "fulfilled") { setBook(results[1].value); setBlocked(false); }
      const returnedHistory = results[2];
      const unavailable = returnedHistory.status === "rejected" || returnedHistory.value.state === "unavailable" || returnedHistory.value.sources.some(source => source.id === "rewards.withdrawals" && source.state !== "ok");
      setHistoryUnavailable(unavailable);
      if (returnedHistory.status === "fulfilled" && !unavailable) setHistory(returnedHistory.value.data);
      setLoading(false);
    });
    return () => { controller.abort(); mutation.current?.abort(); generation.current++; };
  }, [revision, refresh, page, onUnauthorized]);
  const balance = balanceUnavailable ? null : parseMicros(summary?.balanceMicros);
  const micros = draftAmountMicros(amount);
  const amountValid = micros !== null && balance !== null && micros <= balance;
  const synthetic = capabilities?.source === "synthetic-fixture";
  const methods = synthetic ? capabilities.methods : [];
  const canSave = synthetic && book !== null && !loading && !busy && !blocked;
  async function save(command: object) {
    if (!canSave || inFlight.current || !book) return;
    inFlight.current = true; setBusy(true); setMessage("");
    const current = generation.current;
    const controller = new AbortController(); mutation.current = controller;
    try {
      const next = await saveDestination({ ...command, expectedRevision: book.revision, mutationId: crypto.randomUUID() }, controller.signal);
      if (generation.current !== current) return;
      setBook(next); setDialog(null); setMessage("Saved destination preferences updated.");
      if (selected) setSelected(next.entries.find(entry => entry.id === selected.id) ?? null);
    } catch (error) {
      if (generation.current !== current) return;
      if (error instanceof WithdrawalError && error.status === 401) { onUnauthorized(); return; }
      setBlocked(true);
      setMessage(error instanceof WithdrawalError && error.code === "DESTINATION_PUBLIC_ADDRESS_INVALID"
        ? "The public address, network or memo could not be validated. Refresh destinations before trying again."
        : "The save could not be confirmed. Refresh destinations to check the current record before another change.");
    } finally { inFlight.current = false; setBusy(false); }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (typeof dialog === "object" && dialog) void save({ action: "rename", destinationId: dialog.id, label });
    else {
      const method = methods[Number(methodIndex)];
      if (methodIndex === "" || !method) return;
      void save({ action: "add", label, destination: { methodId: method.id, asset: method.asset, network: method.network, address, memo: memo || null } });
    }
  }
  const historyRows = history?.withdrawals ?? [];
  return <div className="withdrawals-workspace">
    <section className="withdrawal-intro" aria-labelledby="withdrawal-intro-title">
      <div><p className="metric-label">Rewards to withdraw</p><h2 id="withdrawal-intro-title">Prepare your next withdrawal</h2><p>{synthetic ? "Review the amount and destination in this local preview." : "Check your history here and continue your withdrawal in Unetwork."}</p></div>
      <div className="withdrawal-balance"><span>Reward balance</span><strong>{balance === null ? "Unavailable" : formatRewards(balance)}</strong><small>Provider-reported rewards. Payout eligibility is not yet confirmed.</small></div>
    </section>
    {loading ? <p role="status">Checking withdrawal availability…</p> : synthetic ? <p className="state-callout p-4" role="status">Synthetic preview only. Saved destinations are test data and no funds move.</p> : <section className="withdrawal-section" aria-labelledby="withdrawal-portal-title">
      <h3 id="withdrawal-portal-title">Continue in Unetwork</h3>
      <p>Unetwork handles destination details, current fees and limits, verification, and final confirmation. Embedded withdrawals and saved destinations are not available in NodeHub yet.</p>
      <div><Button asChild><a href={withdrawalObservations.sourceUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Open Unetwork withdrawals<ArrowUpRight size={16} aria-hidden="true" /></a></Button></div>
      <p className="panel-note">Opens the official portal in a new tab. No amount, destination or account details are included in the link. You may need to sign in to Unetwork.</p>
    </section>}
    {synthetic && <div className="withdrawal-columns">
      <section aria-labelledby="withdrawal-form-title" className="withdrawal-section">
        <h3 id="withdrawal-form-title">Withdrawal draft</h3>
        <label htmlFor="withdrawal-amount">Amount in reward units</label><div className="withdrawal-amount-row"><Input id="withdrawal-amount" inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} aria-describedby="withdrawal-amount-note" /><Button variant="outline" disabled={balance === null || balance <= 0n} onClick={() => setAmount(exactRewardAmount(balance!))}>Use balance</Button></div>
        <p id="withdrawal-amount-note" className="panel-note">Up to six decimal places. Using your balance does not confirm a payout limit.{amount && !amountValid ? " Enter a positive amount within the returned reward balance." : ""}</p>
        <label htmlFor="withdrawal-method">Payout option</label><select id="withdrawal-method" className="ui-field" disabled><option>Account options not confirmed</option></select>
        <label>Destination</label><div className="withdrawal-draft-destination">{selected ? <><strong>{selected.label}</strong><span>{selected.destination.asset} · {selected.destination.network}</span><code>{selected.destination.address}</code>{selected.destination.memo && <span>Memo / tag: {selected.destination.memo}</span>}</> : "Choose a saved destination when available."}</div>
        <dl className="withdrawal-preview"><div><dt>Draft amount</dt><dd>{micros === null ? "—" : exactRewardAmount(micros)}</dd></div><div><dt>Fees</dt><dd>Not quoted</dd></div><div><dt>You receive</dt><dd>Not quoted</dd></div></dl>
        <Button disabled={!amountValid || !selected || loading} variant="outline" onClick={() => setDialog("review")}>Review draft</Button><p className="panel-note">A draft is not a quote or an authorization. Network conversion and fees are not estimated.</p>
      </section>
      <section aria-labelledby="saved-destinations-title" className="withdrawal-section">
        <div className="withdrawal-section-heading"><h3 id="saved-destinations-title"><WalletCards size={18} aria-hidden="true" />Saved destinations</h3><Button variant="ghost" size="sm" disabled={!canSave || !book?.optedIn || methods.length === 0} onClick={() => { setLabel(""); setAddress(""); setMemo(""); setMethodIndex(""); setDialog("add"); }}><Plus size={16} />Add destination</Button></div>
        <p>Keep named public crypto addresses for reuse. Each destination keeps its asset, network and memo together.</p>
        {loading ? <p role="status">Checking saved destinations…</p> : !book ? <p className="panel-note">Saved destinations are not enabled for this account yet.</p> : !book.optedIn ? <div><p>Saving is optional. Enable it only if you want NodeHub to store these destination preferences.</p><Button variant="outline" disabled={!canSave} onClick={() => void save({ action: "opt-in", consent: true })}>Enable saved destinations</Button></div> : book.entries.length === 0 ? <p className="panel-note">No destinations saved yet.</p> : <ul className="withdrawal-destination-list">{book.entries.map(entry => <li key={entry.id}><div><strong>{entry.label}</strong><span>{entry.destination.asset} · {entry.destination.network}</span><code>{entry.destination.address.slice(0, 12)}…{entry.destination.address.slice(-6)}</code></div><div className="withdrawal-destination-actions"><Button size="sm" variant="outline" disabled={!canSave} onClick={() => { setSelected(entry); setMessage("Destination selected for this draft."); }}>Use {entry.label}</Button><Button size="sm" variant="ghost" disabled={!canSave} onClick={() => { setLabel(entry.label); setDialog(entry); }}>Rename {entry.label}</Button></div></li>)}</ul>}
        {message && <p role={blocked ? "alert" : "status"}>{message}</p>}<Button variant="link" disabled={busy || loading} onClick={() => { setMessage(""); setRefresh(value => value + 1); }}>Refresh destinations</Button>
      </section>
    </div>}
    <section className="withdrawal-section" aria-labelledby="withdrawal-observations-title">
      <h3 id="withdrawal-observations-title">Observed payout options</h3>
      <p>Snapshot from a supplied inspection of a signed-in Unetwork withdrawal screen. Availability for your account remains unconfirmed.</p>
      <div className="withdrawal-observations-columns">
        <div><h4>Crypto chains and assets</h4><dl className="withdrawal-observations-list">{withdrawalObservations.crypto.map(option => <div key={option.chainLabel}><dt>{option.chainLabel}</dt><dd>{option.assets.join(" · ")}</dd></div>)}</dl></div>
        <div><h4>Other payout options</h4><dl className="withdrawal-observations-list"><div><dt>Bank transfer</dt><dd>{withdrawalObservations.bankCurrencies.join(" · ")}<small>Advertised currencies; bank destination fields are not confirmed.</small></dd></div><div><dt>PayPal</dt><dd>{withdrawalObservations.paypalStatus}</dd></div></dl>
          <p className="panel-note">The inspected screen displayed {withdrawalObservations.displayedReference} and a crypto Max control. This reference does not provide a payout quote or establish fees, limits or the amount you receive.</p>
        </div>
      </div>
      <p className="panel-note">Network identifiers, address and memo rules, and current account eligibility still require confirmation. <a href={withdrawalObservations.sourceUrl} target="_blank" rel="noopener noreferrer">Unetwork withdrawal screen</a></p>
    </section>
    <section className="withdrawal-section" aria-labelledby="withdrawal-history-title"><div className="withdrawal-section-heading"><h3 id="withdrawal-history-title">Withdrawal history</h3><a href="#/rewards" className="inline-flex items-center gap-2 text-sm text-[var(--accent-strong)]">Rewards and allocations<ArrowUpRight size={15} /></a></div><p className="panel-note">Provider records in UTC. Status follows the returned history; no new withdrawal has been submitted here.</p>
      {loading ? <p role="status">Loading withdrawal history…</p> : <DataTable label="Withdrawal history" unavailable={historyUnavailable} headers={["Created (UTC)", "Rewards", "Status"]} rows={historyRows.map(row => [formatTimestampUtc(row.date), formatRewards(row.amountMicros), row.status])} empty="No withdrawals returned on this page." />}
      <div className="withdrawal-history-actions"><Button variant="outline" disabled={loading || page <= 1} onClick={() => setPage(value => value - 1)}>Previous page</Button><span>Page {page}</span><Button variant="outline" disabled={loading || history?.pagination?.nextPage == null} onClick={() => setPage(history!.pagination!.nextPage!)}>Next page</Button></div>
    </section>
    {dialog && <DashboardDialog title={dialog === "review" ? "Review withdrawal draft" : dialog === "add" ? "Add saved destination" : "Rename saved destination"} onClose={() => { if (!busy) setDialog(null); }}>
      <div className="withdrawal-dialog-content">{dialog === "review" ? <><p>{micros === null ? "—" : exactRewardAmount(micros)} reward units to {selected?.label}.</p><p>Fees, conversion, eligibility and net receive are not quoted. No quote, OTP or payout request will be sent.</p><Button disabled>Withdraw unavailable</Button></> : <form onSubmit={submit} className="withdrawal-destination-form"><label htmlFor="destination-label">Destination name</label><Input id="destination-label" value={label} maxLength={60} required onChange={event => setLabel(event.target.value)} />{dialog === "add" && <><label htmlFor="destination-method">Asset / network</label><select id="destination-method" className="ui-field" required value={methodIndex} onChange={event => { setMethodIndex(event.target.value); setAddress(""); setMemo(""); }}><option value="">Choose an available option</option>{methods.map((method, index) => <option key={index} value={index}>{method.asset} · {method.network}</option>)}</select><label htmlFor="destination-address">Public crypto address</label><Input id="destination-address" autoComplete="off" spellCheck={false} required value={address} onChange={event => setAddress(event.target.value)} /><label htmlFor="destination-memo">Memo / destination tag</label><Input id="destination-memo" autoComplete="off" value={memo} onChange={event => setMemo(event.target.value)} /><p className="panel-note">Use the memo required by the destination and network. Never enter a private key or recovery phrase.</p></>}<Button type="submit" disabled={!canSave}>{busy ? "Saving…" : "Save destination"}</Button>{blocked && <p role="alert">{message}</p>}</form>}</div>
    </DashboardDialog>}
  </div>;
}
