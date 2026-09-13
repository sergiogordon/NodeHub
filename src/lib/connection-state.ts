export type ConnectionPhase = "checking" | "unsupported" | "disconnected" | "wallet-error" | "ready" | "signing-in" | "signed-in" | "signing-out" | "blocked";

export type ConnectionPresentation = {
  phase: ConnectionPhase;
  label: string;
  walletReady: boolean;
  busy: boolean;
  dotClass: string;
};

// Presentation only: authentication still comes from the verified BFF session.
// All status locations use this same result, never independent wallet labels.
export function connectionPresentation({ authenticated, walletReady, checking, busy, errorCode, walletAvailable = true, walletError = false, demo = false }: {
  authenticated: boolean;
  walletReady: boolean;
  checking: boolean;
  busy: boolean;
  errorCode?: string | null;
  walletAvailable?: boolean;
  walletError?: boolean;
  demo?: boolean;
}): ConnectionPresentation {
  const phase: ConnectionPhase = authenticated ? (busy ? "signing-out" : "signed-in")
    : busy ? "signing-in"
    : checking ? "checking"
    : errorCode === "UNETWORK_ORIGIN_NOT_ALLOWED" ? "blocked"
    : !walletAvailable ? "unsupported"
    : walletError ? "wallet-error"
    : walletReady ? "ready" : "disconnected";
  const label = {
    checking: "Checking connection…",
    unsupported: "Wallet not detected",
    disconnected: "Wallet not connected",
    "wallet-error": "Wallet connection issue",
    ready: "Sign-in required",
    "signing-in": "Signing in…",
    "signed-in": demo ? "Demo session" : "Signed in to Unetwork",
    "signing-out": "Signing out…",
    blocked: "Sign-in blocked",
  }[phase];
  return {
    phase, label, walletReady, busy: busy || checking,
    dotClass: phase === "signed-in" ? "bg-emerald-500" : phase === "wallet-error" ? "bg-rose-500" : ["ready", "blocked"].includes(phase) ? "bg-amber-500" : "bg-slate-300",
  };
}
