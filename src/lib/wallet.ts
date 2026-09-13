export type Eip1193Provider = {
  request(args: { method: string; params?: readonly unknown[] }): Promise<unknown>;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
};

export type WalletConnectionState = {
  status: "checking" | "unsupported" | "disconnected" | "connected" | "error";
  address: string | null;
  chainId: number | null;
  message: string | null;
};

declare global {
  interface Window {
    ethereum?: Eip1193Provider;
  }
}

export const initialWalletConnectionState: WalletConnectionState = {
  status: "checking",
  address: null,
  chainId: null,
  message: null,
};

const WALLET_READ_TIMEOUT_MS = 10_000;
const WALLET_ACTION_TIMEOUT_MS = 120_000;

export class WalletRequestTimeout extends Error {
  constructor() { super("WALLET_REQUEST_TIMEOUT"); this.name = "WalletRequestTimeout"; }
}

function timedProviderRequest(provider: Eip1193Provider, args: { method: string; params?: readonly unknown[] }, timeoutMs: number) {
  const request = Promise.resolve().then(() => provider.request(args));
  // EIP-1193 providers do not expose cancellation. Keep the eventual promise
  // observed so a late rejection cannot become an unhandled browser error.
  void request.catch(() => {});
  return new Promise<unknown>((resolve, reject) => {
    const timer = setTimeout(() => reject(new WalletRequestTimeout()), timeoutMs);
    request.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function providerFromWindow(): Eip1193Provider | null {
  return typeof window !== "undefined" && window.ethereum ? window.ethereum : null;
}

function readAddress(value: unknown): string | null {
  if (!Array.isArray(value)) return null;
  const address = value.find((entry): entry is string => typeof entry === "string" && /^0x[0-9a-fA-F]{40}$/.test(entry));
  return address ?? null;
}

function readChainId(value: unknown): number | null {
  if (typeof value !== "string" || !/^0x[0-9a-f]+$/i.test(value)) return null;
  const parsed = Number.parseInt(value, 16);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export async function readWalletConnection(provider = providerFromWindow()): Promise<WalletConnectionState> {
  if (!provider) return { ...initialWalletConnectionState, status: "unsupported", message: "No injected wallet provider was detected." };

  try {
    const [accounts, chainId] = await Promise.all([
      timedProviderRequest(provider, { method: "eth_accounts" }, WALLET_READ_TIMEOUT_MS),
      timedProviderRequest(provider, { method: "eth_chainId" }, WALLET_READ_TIMEOUT_MS),
    ]);
    const address = readAddress(accounts);
    return {
      status: address ? "connected" : "disconnected",
      address,
      chainId: readChainId(chainId),
      message: address ? "Browser wallet connected; Unetwork server authentication is separate and remains gated." : "No account is connected to this dashboard origin.",
    };
  } catch (error) {
    return { ...initialWalletConnectionState, status: "error", message: error instanceof WalletRequestTimeout ? "The wallet did not respond. Check the extension and try again." : "The browser wallet could not be read." };
  }
}

export async function requestWalletConnection(provider = providerFromWindow()): Promise<WalletConnectionState> {
  if (!provider) return { ...initialWalletConnectionState, status: "unsupported", message: "No injected wallet provider was detected." };

  try {
    await timedProviderRequest(provider, { method: "eth_requestAccounts" }, WALLET_ACTION_TIMEOUT_MS);
    return await readWalletConnection(provider);
  } catch (error) {
    return { ...initialWalletConnectionState, status: "error", message: error instanceof WalletRequestTimeout ? "The wallet did not respond. Check the extension and try again." : "Wallet connection was not completed." };
  }
}

export async function requestWalletSignature(provider: Eip1193Provider, message: string, address: string) {
  const signature = await timedProviderRequest(provider, { method: "personal_sign", params: [message, address] }, WALLET_ACTION_TIMEOUT_MS);
  if (typeof signature !== "string") throw new Error("WALLET_SIGNATURE_INVALID");
  return signature;
}

export function getInjectedWalletProvider() {
  return providerFromWindow();
}
