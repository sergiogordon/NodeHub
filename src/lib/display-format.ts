/** Title-case a provider status word: "passed" -> "Passed", "in_transit" -> "In Transit". */
export function titleCaseStatus(value: string | null | undefined, fallback = "Not reported"): string {
  const text = String(value ?? "").trim();
  if (!text) return fallback;
  return text.replace(/[_-]+/g, " ").replace(/\s+/g, " ").toLocaleLowerCase().replace(/(^|\s)\S/g, letter => letter.toLocaleUpperCase());
}

/** Wei amount with thousands separators and the unit. Non-integer input is shown as reported. */
export function formatWei(value: string | number | bigint | null | undefined): string {
  if (value == null || value === "") return "Not reported";
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) return text + " wei";
  return BigInt(text).toLocaleString("en-US") + " wei";
}

/** A chain id is usable only when it is a positive integer. */
export function hasChainId(value: unknown): boolean {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isInteger(number) && number > 0;
}
export const chainIdLabel = (value: unknown) => hasChainId(value) ? "Chain " + String(value) : "Chain ID unavailable";
export const chainRoute = (from: unknown, to: unknown) => (hasChainId(from) ? String(from) : "—") + " → " + (hasChainId(to) ? String(to) : "—");
