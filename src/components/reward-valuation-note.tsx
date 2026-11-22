export function RewardValuationNote() {
  return <details className="mb-3 mt-3 text-xs leading-5 text-[var(--text-muted)]">
    <summary className="cursor-pointer py-2">USD reward value · before withdrawal fees</summary>
    <p className="max-w-2xl">Unetwork’s 2026 ULO handbook states 1 UP = $1 USD. Amounts are rounded to two decimals for display; calculations retain the original micro-units. Withdrawal fees, asset conversion and settlement can affect what you receive. This is not a market valuation of UNT, WMTx, or another token.</p>
    <a className="mt-2 inline-block text-[var(--blue)] hover:underline" href="https://storage.googleapis.com/unetwork-io/ULO%20UNETWORK%20USER%20GUIDE%202026.pdf" target="_blank" rel="noreferrer">Official handbook · denomination checked September 13, 2026</a>
  </details>;
}
