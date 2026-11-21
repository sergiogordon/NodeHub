import { getInjectedWalletProvider, readWalletConnection, requestWalletSignature, WalletRequestTimeout, type WalletConnectionState } from "./wallet";

export type AccountEntitlements = {
  planId: string | null;
  planLabel: string | null;
  recommendedFor: string | null;
  monthlyPrice: { currency: string; unitAmount: number; interval: string } | null;
  requiresActiveSubscription: boolean;
  capabilities: string[];
  usage: { period: string; monthlyMessageAssist: number };
  limits: { monthlyAiRuns: number | null; monthlyMessageAssist: number | null; maxMembers: number };
};
export type AccountAiRunUsage = { period: string; used: number; limit: number; remaining: number; resetsAt: string };
export type ProviderSessionHealth = {
  status: "connected" | "reconnect_required";
  accessExpiresAt: string | null;
  lastRefreshAt: string | null;
  lastRefreshOutcome: string | null;
  reconnectReason: string | null;
};
export type AccountSession = { authenticated: boolean; source: "unetwork" | "synthetic-fixture"; demo?: boolean; walletAddress: string | null; chainId: number | null; expiresAt: string | null; accountId?: string | null; organizationId?: string | null; planId?: string | null; subscriptionStatus?: string | null; entitlements?: AccountEntitlements; aiRunUsage?: AccountAiRunUsage | null; lunaSettingsAvailable?: boolean; communityAvailable?: boolean; providerSession?: ProviderSessionHealth | null };
export const signedOutSession: AccountSession = { authenticated: false, source: "unetwork", walletAddress: null, chainId: null, expiresAt: null };

export const authMessage = (code: string) => ({
  UNETWORK_ORIGIN_NOT_ALLOWED: "Unetwork rejected the authentication audience. No account session was created. Please retry or check the integration configuration.",
  UNETWORK_CAPTCHA_REQUIRED: "Unetwork requires an additional verification step that is not yet connected in NodeHub. Account data cannot load until this step is supported.",
  LIVE_MODE_REQUIRED: "The account connection service is not running. Start the live backend to sign in.",
  SIGN_IN_REQUIRED: "Sign in with your wallet to load your account.",
  SIGN_IN_CHALLENGE_EXPIRED_OR_INVALID: "The sign-in request expired. Please try again.",
  WALLET_CHANGED: "Your wallet account or network changed during sign-in. Please try again.",
  SESSION_REVOCATION_FAILED: "Your wallet changed during sign-in and NodeHub could not confirm that the previous session ended. Reload and sign out once your connection is back before continuing.",
  UPSTREAM_WALLET_BINDING_UNVERIFIED: "Unetwork returned a session that could not be matched to this wallet.",
  AUTH_RATE_LIMITED: "Too many sign-in attempts. Wait a minute and try again.",
  PROVIDER_HTTP_429: "Unetwork is receiving too many requests. Please try again shortly.",
  PROVIDER_TIMEOUT: "Unetwork took too long to respond. Please try again.",
  PROVIDER_NETWORK_ERROR: "Unetwork could not be reached. Please try again.",
  AUTH_REQUEST_TIMEOUT: "NodeHub’s sign-in service took too long to respond. Refresh and try again.",
  AUTH_INVALID_RESPONSE: "NodeHub received an invalid sign-in response. Refresh and try again.",
  DEMO_UNAVAILABLE: "The synthetic NodeHub demo could not be opened. Please try again shortly.",
  WALLET_REQUEST_TIMEOUT: "The wallet request timed out. The signature prompt may still be open in your wallet extension; finish or dismiss it before trying again.",
  WALLET_SIGNATURE_REJECTED: "The wallet signature was cancelled. You are still signed out.",
  SIGN_IN_CANCELLED: "Sign-in cancelled. You are still signed out.",
  SESSION_COOKIE_NOT_ESTABLISHED: "The browser did not retain the sign-in session. Check cookie settings and try again.",
}[code] ?? "Sign-in could not be completed. Check your wallet and connection, then try again.");

export class SignInError extends Error {
  constructor(readonly code: string) { super(authMessage(code)); }
}

// Demo baseline only: this build proxies /api to production, which writes its own
// address into the sign-in message, so expect that origin rather than this site's.
const AUTH_STATEMENT_ORIGIN = "https://manage.unetworknodes.io";

const AUTH_REQUEST_TIMEOUT_MS = 15_000;

type AuthResponse = {
  ok?: boolean;
  error?: { code?: string };
  message?: string;
  upstreamRevoked?: boolean;
  [key: string]: unknown;
};

function throwIfCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new SignInError("SIGN_IN_CANCELLED");
}

function withCancellation<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  throwIfCancelled(signal);
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(new SignInError("SIGN_IN_CANCELLED"));
    signal.addEventListener("abort", cancel, { once: true });
    promise.then(value => { signal.removeEventListener("abort", cancel); resolve(value); }, error => { signal.removeEventListener("abort", cancel); reject(error); });
    // Wallet providers cannot cancel an in-flight request. Keep its eventual
    // rejection observed after the UI has moved on from the attempt.
    void promise.catch(() => {});
  });
}

async function requestJson(path: string, init: RequestInit, signal?: AbortSignal) {
  throwIfCancelled(signal);
  const controller = new AbortController();
  let timedOut = false, cancelled = false;
  const cancel = () => { cancelled = true; controller.abort(); };
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, AUTH_REQUEST_TIMEOUT_MS);
  try {
    let response: Response;
    try {
      response = await fetch(path, { ...init, signal: controller.signal });
    } catch {
      throw new SignInError(cancelled ? "SIGN_IN_CANCELLED" : timedOut ? "AUTH_REQUEST_TIMEOUT" : "PROVIDER_NETWORK_ERROR");
    }
    try {
      return { response, body: await response.json() as unknown };
    } catch {
      throw new SignInError(cancelled ? "SIGN_IN_CANCELLED" : timedOut ? "AUTH_REQUEST_TIMEOUT" : "AUTH_INVALID_RESPONSE");
    }
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

async function authRequest(path: string, payload: unknown, signal?: AbortSignal) {
  const { response, body } = await requestJson(path, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }, signal);
  const result = body as AuthResponse;
  if (!response.ok || result?.ok !== true) throw new SignInError(result?.error?.code ?? "AUTH_FAILED");
  return result;
}
export async function getAccountSession(signal?: AbortSignal): Promise<AccountSession> {
  const { response, body } = await requestJson("/api/session", { credentials: "same-origin", cache: "no-store" }, signal);
  const result = body as { data?: AccountSession };
  if (response.status === 401) return signedOutSession;
  if (!response.ok || !result?.data || !["unetwork", "synthetic-fixture"].includes(result.data.source)) throw new SignInError("AUTH_INVALID_RESPONSE");
  const session = result.data;
  if (session.aiRunUsage !== undefined && session.aiRunUsage !== null) {
    const usage = session.aiRunUsage;
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(usage.period) || ![usage.used, usage.limit, usage.remaining].every(value => Number.isSafeInteger(value) && value >= 0)
      || usage.remaining !== Math.max(0, usage.limit - usage.used) || !Number.isFinite(Date.parse(usage.resetsAt))) throw new SignInError("AUTH_INVALID_RESPONSE");
  }
  if (session.communityAvailable !== undefined && typeof session.communityAvailable !== "boolean") throw new SignInError("AUTH_INVALID_RESPONSE");
  if (session.lunaSettingsAvailable !== undefined && typeof session.lunaSettingsAvailable !== "boolean") throw new SignInError("AUTH_INVALID_RESPONSE");
  if (session.providerSession !== undefined && session.providerSession !== null) {
    const health = session.providerSession;
    if (!health || (health.status !== "connected" && health.status !== "reconnect_required")) throw new SignInError("AUTH_INVALID_RESPONSE");
    if (health.accessExpiresAt !== null && (typeof health.accessExpiresAt !== "string" || !Number.isFinite(Date.parse(health.accessExpiresAt)))) throw new SignInError("AUTH_INVALID_RESPONSE");
    if (health.lastRefreshAt !== null && (typeof health.lastRefreshAt !== "string" || !Number.isFinite(Date.parse(health.lastRefreshAt)))) throw new SignInError("AUTH_INVALID_RESPONSE");
    if (health.lastRefreshOutcome !== null && typeof health.lastRefreshOutcome !== "string") throw new SignInError("AUTH_INVALID_RESPONSE");
    if (health.reconnectReason !== null && typeof health.reconnectReason !== "string") throw new SignInError("AUTH_INVALID_RESPONSE");
  }
  if (session.demo && session.source !== "synthetic-fixture") throw new SignInError("SESSION_COOKIE_NOT_ESTABLISHED");
  if (session.authenticated && (typeof session.walletAddress !== "string" || !/^0x[0-9a-f]{40}$/i.test(session.walletAddress) || !Number.isSafeInteger(session.chainId))) throw new SignInError("SESSION_COOKIE_NOT_ESTABLISHED");
  return session;
}

export async function startDemoSession(signal?: AbortSignal): Promise<AccountSession> {
  const { response, body } = await requestJson("/api/demo/session", { method: "GET", credentials: "same-origin", cache: "no-store" }, signal);
  const result = body as { data?: AccountSession; error?: { code?: string } };
  if (!response.ok || !result?.data || result.data.source !== "synthetic-fixture" || result.data.authenticated !== true || result.data.demo !== true) {
    throw new SignInError(result?.error?.code ?? "DEMO_UNAVAILABLE");
  }
  const session = result.data;
  if (typeof session.walletAddress !== "string" || !/^0x[0-9a-f]{40}$/i.test(session.walletAddress) || !Number.isSafeInteger(session.chainId)) throw new SignInError("AUTH_INVALID_RESPONSE");
  return session;
}

export async function endDemoSession(signal?: AbortSignal) {
  const { response, body } = await requestJson("/api/demo/session", { method: "DELETE", credentials: "same-origin", cache: "no-store" }, signal);
  const result = body as { ok?: boolean; error?: { code?: string } };
  if (!response.ok || result?.ok !== true) throw new SignInError(result?.error?.code ?? "DEMO_UNAVAILABLE");
  return result;
}

export async function signIn(wallet: WalletConnectionState, signal?: AbortSignal, rememberDevice = false): Promise<AccountSession> {
  throwIfCancelled(signal);
  const provider = getInjectedWalletProvider();
  if (!provider || !wallet.address || !wallet.chainId) throw new SignInError("SIGN_IN_REQUIRED");
  const challenge = await authRequest("/api/auth/challenge", { address: wallet.address, chainId: wallet.chainId, rememberDevice }, signal);
  const message = challenge.message;
  if (typeof message !== "string" || !message.startsWith("unitynodes.io wants you to sign in with your Ethereum account:\n")
    || !message.includes("\nURI: https://unitynodes.io\n")
    || !message.includes(`\nSign in to NodeHub at ${AUTH_STATEMENT_ORIGIN} to view my Unetwork account.${rememberDevice ? " Remember this device for up to 30 days. Sessions expire after 7 days of inactivity." : ""}\n`)
    || !message.endsWith(`\nResources:\n- ${AUTH_STATEMENT_ORIGIN}/`)
    || !/\nNonce: [a-f0-9]{32}\n/.test(message)
    || !message.toLowerCase().includes(`\n${wallet.address.toLowerCase()}\n`)
    || !message.includes(`\nChain ID: ${wallet.chainId}\n`)) throw new SignInError("AUTH_CHALLENGE_INVALID");
  const hexMessage = `0x${Array.from(new TextEncoder().encode(message), b => b.toString(16).padStart(2, "0")).join("")}`;
  let signature: string;
  try {
    signature = await withCancellation(requestWalletSignature(provider, hexMessage, wallet.address), signal);
  } catch (error) {
    if (error instanceof SignInError) throw error;
    throw new SignInError(error instanceof WalletRequestTimeout ? "WALLET_REQUEST_TIMEOUT" : "WALLET_SIGNATURE_REJECTED");
  }
  const latest = await withCancellation(readWalletConnection(provider), signal);
  if (latest.address?.toLowerCase() !== wallet.address.toLowerCase() || latest.chainId !== wallet.chainId) throw new SignInError("WALLET_CHANGED");
  await authRequest("/api/auth/verify", { message, signature }, signal);
  const session = await getAccountSession(signal);
  const current = await withCancellation(readWalletConnection(provider), signal);
  if (current.address?.toLowerCase() !== wallet.address.toLowerCase() || current.chainId !== wallet.chainId) {
    // The server session is already live here. One logout attempt is all the
    // browser can make; if it cannot be confirmed, report that explicitly
    // instead of pretending the wallet-change path signed the session out.
    try {
      await signOut();
    } catch {
      throw new SignInError("SESSION_REVOCATION_FAILED");
    }
    throw new SignInError("WALLET_CHANGED");
  }
  if (!session.authenticated || session.walletAddress?.toLowerCase() !== wallet.address.toLowerCase()) throw new SignInError("SESSION_COOKIE_NOT_ESTABLISHED");
  return session;
}
export async function signOut() { return authRequest("/api/auth/logout", {}); }
