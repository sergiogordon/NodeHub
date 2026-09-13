import type { Eip1193Provider, WalletConnectionState } from "./wallet";

export type LocalAuthState = {
  status: "idle" | "checking" | "authenticated" | "disabled" | "error";
  chainId: number | null;
  expiresAt: string | null;
  message: string | null;
};

export const initialLocalAuthState: LocalAuthState = {
  status: "idle",
  chainId: null,
  expiresAt: null,
  message: null,
};

export class LocalAuthClientError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(code);
    this.name = "LocalAuthClientError";
    this.code = code;
    this.status = status;
  }
}

type LocalAuthResponse = {
  version: 1;
  ok?: boolean;
  error?: { code?: string };
  challenge?: { message: string };
  authenticated?: boolean;
  chainId?: number | null;
  expiresAt?: string | null;
  subjectBound?: boolean;
};

async function request(path: string, options: RequestInit = {}): Promise<LocalAuthResponse> {
  const response = await fetch(path, {
    ...options,
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}),
      ...(options.headers ?? {}),
    },
  });

  let body: LocalAuthResponse;
  try {
    body = await response.json() as LocalAuthResponse;
  } catch {
    throw new LocalAuthClientError("LOCAL_AUTH_INVALID_RESPONSE", response.status || 502);
  }
  if (!body || body.version !== 1 || !response.ok || body.ok !== true) {
    throw new LocalAuthClientError(body?.error?.code ?? "LOCAL_AUTH_REQUEST_FAILED", response.status || 502);
  }
  return body;
}

export async function authenticateLocalWallet(provider: Eip1193Provider, wallet: WalletConnectionState) {
  if (!wallet.address || wallet.chainId === null) {
    throw new LocalAuthClientError("LOCAL_AUTH_WALLET_NOT_CONNECTED", 400);
  }

  const challengeResponse = await request("/api/dev-auth/challenge", {
    method: "POST",
    body: JSON.stringify({ address: wallet.address, chainId: wallet.chainId }),
  });
  const message = challengeResponse.challenge?.message;
  if (!message) throw new LocalAuthClientError("LOCAL_AUTH_CHALLENGE_INVALID", 502);

  const signature = await provider.request({ method: "personal_sign", params: [message, wallet.address] });
  if (typeof signature !== "string") throw new LocalAuthClientError("LOCAL_AUTH_SIGNATURE_INVALID", 400);

  const verified = await request("/api/dev-auth/verify", {
    method: "POST",
    body: JSON.stringify({ message, signature }),
  });
  if (verified.authenticated !== true || verified.subjectBound !== true) {
    throw new LocalAuthClientError("LOCAL_AUTH_SESSION_NOT_BOUND", 502);
  }
  return {
    chainId: verified.chainId ?? wallet.chainId,
    expiresAt: verified.expiresAt ?? null,
  };
}
