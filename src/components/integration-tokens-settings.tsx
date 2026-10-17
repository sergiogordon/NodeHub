import { KeyRound, LoaderCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { BffClientError } from "../lib/bff-client";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "./ui/card";

type IntegrationToken = { id: string; prefix: string; label: string; createdAt: string; revokedAt: string | null; lastUsedAt: string | null };

async function tokenRequest(path: string, method: "GET" | "POST", body?: object) {
  const response = await fetch(path, { method, credentials: "same-origin", cache: "no-store", headers: body ? { "content-type": "application/json", accept: "application/json" } : { accept: "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.state !== "ok") throw new BffClientError(result?.error?.code ?? "INTEGRATION_TOKEN_REQUEST_FAILED", response.status || 502, result?.requestId);
  return result.data;
}

export function IntegrationTokensSettings({ demo = false, onUnauthorized = () => {} }: { demo?: boolean; onUnauthorized?: () => void }) {
  const [tokens, setTokens] = useState<IntegrationToken[] | null>(null);
  const [label, setLabel] = useState("Early Match");
  const [revealed, setRevealed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (demo) return;
    let cancelled = false;
    tokenRequest("/api/settings/integration-tokens", "GET").then(data => { if (!cancelled) setTokens(data.tokens ?? []); }).catch(cause => {
      if (cancelled) return;
      if (cause instanceof BffClientError && cause.status === 401) onUnauthorized();
      else setTokens([]);
    });
    return () => { cancelled = true; };
  }, [demo, onUnauthorized]);

  async function createToken() {
    if (busy) return;
    setBusy(true); setError(null); setRevealed(null);
    try {
      const created = await tokenRequest("/api/settings/integration-tokens", "POST", { label });
      setRevealed(created.token);
      setTokens(current => [{ id: created.id, prefix: created.prefix, label: created.label, createdAt: created.createdAt, revokedAt: null, lastUsedAt: null }, ...(current ?? [])]);
    } catch (cause) {
      if (cause instanceof BffClientError && cause.status === 401) onUnauthorized();
      else setError(cause instanceof BffClientError && cause.code === "INTEGRATION_TOKEN_LIMIT" ? "Revoke an unused token before creating another. Five active tokens is the limit." : "The token could not be created. Refresh and try again.");
    } finally { setBusy(false); }
  }

  async function revoke(id: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      await tokenRequest("/api/settings/integration-tokens/revoke", "POST", { id });
      setTokens(current => (current ?? []).map(token => token.id === id ? { ...token, revokedAt: new Date().toISOString() } : token));
      setRevealed(null);
    } catch (cause) {
      if (cause instanceof BffClientError && cause.status === 401) onUnauthorized();
      else setError("The token could not be revoked. Refresh and try again.");
    } finally { setBusy(false); }
  }

  return <Card className="settings-workspace">
    <CardHeader className="settings-workspace-header">
      <div>
        <div className="flex flex-wrap items-center gap-2"><CardTitle>Integration tokens</CardTitle><Badge variant="muted">Read-only</Badge></div>
        <p className="panel-note mt-1">Create a token for a partner site to verify license earnings. The token is shown once and stored only as a hash. It cannot change Unetwork data.</p>
      </div>
      <KeyRound size={18} className="text-[var(--text-subtle)]" aria-hidden="true" />
    </CardHeader>
    <CardContent>
      {demo ? <p className="state-callout p-4 text-sm">Integration tokens are available after you sign in with your wallet. Demo mode does not create partner credentials.</p> : <>
      {error && <p className="state-callout mb-4 p-4 text-sm" role="alert">{error}</p>}
      {revealed && <div className="state-callout mb-4 p-4 text-sm" role="status"><strong>Copy this token now.</strong><p className="mt-1 text-[var(--text-muted)]">NodeHub will not show it again.</p><input className="ui-field mt-3 w-full px-3" readOnly aria-label="New integration token" value={revealed} /></div>}
      <form className="settings-preference-form" onSubmit={event => { event.preventDefault(); void createToken(); }}>
        <label className="settings-range-row"><span><strong>Label</strong><small>Shown in this list only</small></span><input className="ui-field min-h-11 px-3" aria-label="Integration token label" maxLength={60} value={label} onChange={event => setLabel(event.target.value)} /></label>
        <div><Button size="sm" type="submit" disabled={busy || label.trim().length === 0}>{busy ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : null}Create token</Button></div>
      </form>
      <ul className="mt-4 space-y-3">
        {(tokens ?? []).map(token => <li key={token.id} className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-3">
          <div><p className="text-sm font-medium">{token.label}</p><p className="panel-note mt-1">{token.prefix}… · {token.revokedAt ? "Revoked" : "Active"}</p></div>
          {!token.revokedAt && <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => void revoke(token.id)}>Revoke</Button>}
        </li>)}
        {tokens?.length === 0 && <li className="panel-note">No integration tokens yet.</li>}
        {tokens === null && <li className="panel-note" aria-busy="true">Loading integration tokens…</li>}
      </ul>
      </>}
    </CardContent>
  </Card>;
}
