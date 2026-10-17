type WalletDispenserCandidate = {
  widgetId: string;
  scalableMode?: boolean;
  createdAt?: string;
};

/**
 * The onboarding card follows the newest wallet-inventory dispenser. An older
 * manual pass can still be the store's default row; selecting that row while
 * a wallet dispenser exists hides both the create card and the copy card.
 */
export function preferredWalletDispenserPass<T extends WalletDispenserCandidate>(passes: readonly T[] | null | undefined): T | null {
  const scalable = (passes ?? []).filter(pass => pass.scalableMode === true && typeof pass.widgetId === "string" && pass.widgetId.length > 0);
  if (!scalable.length) return null;
  return [...scalable].sort((left, right) => String(left.createdAt ?? "").localeCompare(String(right.createdAt ?? "")) || left.widgetId.localeCompare(right.widgetId)).at(-1) ?? null;
}
