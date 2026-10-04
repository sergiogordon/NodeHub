export type PublicDestination = { methodId: string; asset: string; network: string; address: string; memo: string | null };
export type SavedDestination = { id: string; label: string; destination: PublicDestination };
export type DestinationBook = { revision: number; optedIn: boolean; entries: SavedDestination[]; updatedAt: string | null };
export type WithdrawalCapabilities = { source: string; state: string; reason?: string; methods: { id: string; asset: string; network: string }[]; quoteSupported: false; submitSupported: false };
export class WithdrawalError extends Error {
  constructor(public code: string, public status: number) { super(code); }
}
async function request<T>(path: string, signal: AbortSignal, body?: object): Promise<T> {
  const response = await fetch(path, { method: body === undefined ? "GET" : "POST", credentials: "same-origin", cache: "no-store", signal,
    headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new WithdrawalError(result?.error?.code ?? "WITHDRAWAL_UNAVAILABLE", response.status);
  if (result?.version !== 1 || result?.route !== path || result?.data == null) throw new WithdrawalError("WITHDRAWAL_UNAVAILABLE", 502);
  return result.data;
}
export const readWithdrawalCapabilities = (signal: AbortSignal) => request<WithdrawalCapabilities>("/api/withdrawals/capabilities", signal);
export const readDestinationBook = (signal: AbortSignal) => request<DestinationBook>("/api/withdrawals/destinations", signal);
export const saveDestination = (body: object, signal: AbortSignal) => request<DestinationBook>("/api/withdrawals/destinations", signal, body);

// Exact reward micro-units; no exchange rate, payout fee or minimum inferred.
export function draftAmountMicros(value: string): bigint | null {
  if (!/^\d{1,24}(?:\.\d{1,6})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  const micros = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
  return micros > 0n ? micros : null;
}
export function exactRewardAmount(value: bigint) {
  const fraction = (value % 1000000n).toString().padStart(6, "0").replace(/0+$/, "");
  return (value / 1000000n).toString() + (fraction ? "." + fraction : "");
}
