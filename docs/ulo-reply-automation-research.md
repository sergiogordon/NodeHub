# ULO reply automation — research and build plan

**Status:** Research only (no feature implementation in this document).  
**Date:** 2026-10-15 UTC  
**Scope:** How a Unetwork UNO operator could automatically respond to ULO (licensee) messages using NodeHub (`manage.unetworknodes.io`) as the integration layer, with wallet-signed authentication to Unetwork (`manage.unetwork.io` / `api.unityedge.io`).

## Methodology

| Source | What we used it for |
| --- | --- |
| **REA** (`npx rea-agents@latest analyze-javascript-application`) | Static reconstruction of the public `manage.unetwork.io` Vite bundle (`index-GQeSp9_f.js`, HTML last-modified 2026-10-13). Graph build completed; markdown formatting hit a REA formatter stack overflow on this 4.4 MB bundle, so endpoint strings were corroborated with targeted extraction (`rg` / Node) on the same artifact. |
| **Public download** | `curl` of `https://manage.unetwork.io/` and `/assets/index-GQeSp9_f.js` (no login). |
| **This repository** | Wallet session broker, live-data messaging adapters, message scan, support brain, durable outbox, automation queue, and existing API evidence in `docs/unetwork-api/*`. |
| **Public legal pages** | `https://unitynodes.io/terms` (HTML text extraction; no account). |
| **Operator HAR (2026-10-15)** | Redacted `manage.unetwork.io` session: read thread + one `messaging_send_message` reply. **No sign-in or refresh** in capture. Not committed to the repo (tokens redacted). |

Initial research did not sign in. The HAR supplements messaging/send shapes only.

---

## Executive summary

| Question | Short answer |
| --- | --- |
| **Can NodeHub already talk to Unetwork messaging?** | **Yes, read path and draft/triage are largely built.** Sends are implemented behind strict human confirmation and a durable outbox; production send requires `NODEHUB_REVIEWED_MESSAGING=1` and accepted provider idempotency semantics. |
| **Can a bot run fully headless without ever touching a wallet?** | **Not with public evidence.** Auth is Supabase GoTrue **Web3 / SIWE-style** (`personal_sign` → bearer + refresh). NodeHub stores **encrypted** provider tokens server-side after one wallet approval; refresh extends life but still depends on a valid refresh token and operator session policy. **2026-10-15 HAR did not include sign-in/refresh.** |
| **Will the provider dedupe sends?** | **No** — live HAR shows `{ leaseId, body }` with **no idempotency key**; response `{ success, message }`. Bot must use NodeHub-style **outbox + readback** (§2.6). |
| **Delegation / API keys for a second actor?** | **No observed Unetwork delegation** (no team/API-key paths in the portal bundle; NodeHub `organization_members` is owner-only today). |
| **Feasibility verdict** | **Feasible as an operator-controlled automation layer on NodeHub** (poll/queue → classify → auto-send only for safe categories → approval queue otherwise), **not** as an unsanctioned scraper of `manage.unetwork.io`. Legal/ToS risk exists for unattended infrastructure; product risk exists for duplicate sends and account binding. |
| **Recommended auth model for automation** | **Rank 1:** Server-held **refreshable Unetwork session** established via normal NodeHub sign-in (wallet signs once per re-auth), tokens encrypted in D1, automation uses `requireTenantSession` — **never** place the operator’s seed phrase or private key on the server. **Rank 2:** **Re-auth via external secure signer** (hardware wallet, browser extension on an operator machine) when refresh fails. **Rank 3:** Separate wallet only if the business accepts **split identity/inventory** (not a drop-in for an existing UNO fleet). |

---

## 1. Wallet sign-in flow

### 1.1 Unetwork portal (official `manage.unetwork.io`)

**Evidence:** REA target bundle `/tmp/unetwork-portal/assets/index-GQeSp9_f.js` (downloaded from public HTML).

**Signing standard:** Ethereum **EIP-191 personal_sign** over a **SIWE-shaped** multiline message (not full SIWE with nonce/expiry in the portal’s default template).

Portal message builder (minified name `vqt` / `cpn`), reconstructed from bundle strings:

```text
unitynodes.io wants you to sign in with your Ethereum account:
<lowercase 0x address>

I accept the Unetwork Terms of Service: https://unitynodes.io/terms
URI: https://unitynodes.io
Version: 1
Chain ID: <connected chain id>
Issued At: <ISO timestamp>
```

**Not present** in this portal template (contrast NodeHub): `Nonce`, `Expiration Time`, `Not Before`, `Resources`.

**Exchange endpoint** (Supabase Auth JS in the same bundle):

- `POST` `{supabaseUrl}/token?grant_type=web3`
- Body: `{ chain: "ethereum", message, signature }` (also `chain: "solana"` path exists)
- Optional: `gotrue_meta_security: { captcha_token }` when a captcha token is supplied
- Wallet call observed: `personal_sign` on the encoded message

**API host in bundle:** `https://api.unityedge.io` (matches NodeHub’s upstream inventory).

**Refresh / logout** (documented in repo from prior authorized captures, consistent with GoTrue):

| Endpoint | Purpose |
| --- | --- |
| `POST /auth/v1/token?grant_type=refresh_token` | Body `{ refresh_token }`; observed `expires_in: 3600`, bearer access token |
| `POST /auth/v1/logout?scope={global\|local\|others}` | Session teardown (revocation details partially verified in NodeHub tests) |
| `GET /auth/v1/user` | Identity; subject binding via `web3:ethereum:<lowercase wallet>` |

**Historical note:** Empty-account capture in `docs/unetwork-api/auth.md` used **World Mobile Chain (869)** at the portal while SIWE domain remained `unitynodes.io` — domain/origin mismatch is a known security review topic. NodeHub’s production path has been verified with **chain 1** for provider-audience login (`docs/unetwork-api/provider-audience-login.md`).

### 1.2 NodeHub sign-in (this repo)

NodeHub does **not** reuse the portal’s message verbatim. It issues its **own** challenge and binds it to an HttpOnly cookie before calling the same upstream exchange.

| Step | Route / action | Details |
| --- | --- | --- |
| 1 | `POST /api/auth/challenge` | Builds SIWE via `viem/siwe` with domain `unitynodes.io`, URI `https://unitynodes.io`, **cryptographic nonce**, **5‑minute** `expirationTime` / `notBefore`, statement naming **NodeHub origin**, optional “remember device 30 days”. Address line forced to **lowercase** (upstream identity sensitivity). Sets `nodehub_challenge` (or `__Host-` on HTTPS) cookie. |
| 2 | Wallet | Operator signs with `personal_sign` / wallet SDK (client-side in browser). |
| 3 | `POST /api/auth/verify` | Verifies signature, **consumes** challenge, `POST /auth/v1/token?grant_type=web3`, validates `GET /auth/v1/user` + `assertWalletIdentity`, provisions tenant, sets **session** cookie. |
| 4 | Session use | `GET /api/session` and all BFF routes use `walletSessions.requireSession`, refreshing access token when `accessExpires <= now + 60s`. |

**Code references:**

```112:157:server/wallet-session.mjs
  function challenge({ origin, address, chainId, rememberDevice = false, clientId = "loopback", cookieHeader }) {
    // ...
    const message = createSiweMessage({ domain: "unitynodes.io", uri: "https://unitynodes.io", address: walletAddress, chainId, version: "1", nonce: randomBytes(16).toString("hex"), issuedAt: new Date(issuedAt), notBefore: new Date(issuedAt), expirationTime: new Date(expires), statement: `Sign in to NodeHub at ${url.origin} to view my Unetwork account.${rememberDevice ? REMEMBER_STATEMENT : ""}`, resources: [`${url.origin}/`] })
      .replace(`\n${walletAddress}\n`, `\n${walletAddress.toLowerCase()}\n`);
    // ...
  }
```

```180:210:server/wallet-session.mjs
    const payload = await request("/auth/v1/token?grant_type=web3", { method: "POST", body: { chain: "ethereum", message, signature } });
    const tokens = validTokens(payload, now());
    // ... assertWalletIdentity via /auth/v1/user ...
    const sessionTtl = c.message.includes(`to view my Unetwork account.${REMEMBER_STATEMENT}\n`) ? REMEMBERED_SESSION_TTL : SESSION_TTL;
    const s = { ...tokens, origin, subjectId, walletAddress: c.walletAddress, chainId: c.chainId, tenantId: tenant.accountId, organizationId: tenant.organizationId, expires: now() + sessionTtl, refreshing: null };
```

**TTLs (`server/wallet-session.mjs`):**

| Token / cookie | Duration |
| --- | --- |
| Challenge | 5 minutes (`CHALLENGE_TTL`) |
| NodeHub session (default) | 8 hours (`SESSION_TTL`) |
| “Remember device” | 30 days (`REMEMBERED_SESSION_TTL`) |
| Upstream access (observed) | `expires_in` 3600s; refresh via `grant_type=refresh_token` inside `requireSession` |

**Where NodeHub stores credentials:**

| Store | Content |
| --- | --- |
| Browser | HttpOnly `nodehub_session` + ephemeral `nodehub_challenge` only — **no** upstream bearer in `localStorage` |
| D1 / file adapter (`sessions` table) | `encrypted_access_token`, `encrypted_refresh_token`, `access_expires_at`, `expires_at`, wallet, subject, tenant/org IDs (`server/storage/d1-session-store.mjs`, integration tests in `server/storage/d1-sqlite-integration.test.mjs`) |
| Process memory | Working set of decrypted tokens per isolate during requests |

**Automation-specific session read:** `walletSessions.requireTenantSession(tenantId)` loads the **best live encrypted session for that tenant** from D1 (for queue/cron paths without a browser cookie). Used by message-scan discovery when `context.automation === true` (`server/bff.mjs`).

**Replay caveat (documented):** Upstream may accept replay of a still-valid signed SIWE message; NodeHub consumes its own nonce but cannot force provider-side nonce consumption (`docs/unetwork-api/provider-audience-login.md`).

---

## 2. Message APIs

### 2.1 Upstream (Unetwork / Supabase)

**Primary host:** `https://api.unityedge.io`  
**Registry:** `server/route-registry.mjs`, `server/read-contracts.mjs`, `docs/unetwork-api/messaging-contracts.md`

| Operation | Method & path | Request shape (observed) | Response / notes |
| --- | --- | --- | --- |
| List conversations | `POST /rest/v1/rpc/messaging_conversations_list` | Portal (**HAR**): `{ "p_role": "uno" }`. Also empty body or PostgREST query filters (NodeHub scan path; **not in this HAR**). | `200` + JSON array (conversation list redacted in HAR). |
| Conversation for lease | `POST /rest/v1/rpc/messaging_conversation_get_for_lease` | `{ p_lease_id }` | Composite or all-null “no conversation” |
| Eligibility | `POST /rest/v1/rpc/messaging_contact_eligibility_get` | `{ p_license_id, p_role: "uno" }` | **HAR:** one-element array, e.g. `{ isEligible: true, reason: "OK", activeLeaseId, conversationId, unoUserId, uloUserId, unoOptedIn, uloOptedIn }`. |
| Get thread | `POST /rest/v1/rpc/messaging_conversation_get` | **HAR:** `{ p_conversation_id, p_take: 20 }` (cursor fields optional). | `200` + thread payload (redacted in HAR). NodeHub validates ≤100 messages. |
| Send reply | `POST /functions/v1/messaging_send_message` | **HAR:** `{ leaseId, body }` (JSON keys in that order in capture). Max **5000** chars (portal/NodeHub). | **HAR `200`:** `{ success: true, message: { id, body, readAt, sentAt, senderUserId, conversationId } }`. **No idempotency key** header or body field. |
| Mark read | `POST /rest/v1/rpc/messaging_conversation_mark_read` | **HAR:** `{ p_conversation_id }` | **HAR:** `204` No Content |
| Block | `POST /rest/v1/rpc/messaging_conversation_block` | `{ p_conversation_id, p_block }` | — |
| Opt-in (account) | `POST /rest/v1/rpc/messaging_opt_in_get` | **HAR:** `{}` | **HAR:** JSON boolean `true` |
| Opt-in (set) | `messaging_opt_in_set` | | Not in HAR |
| Unread total | `POST /rest/v1/rpc/messaging_total_unread_count` | empty body | scalar |
| Mass messaging | `messaging_mass_message_recipients_get`, `messaging_mass_message_send` | in bundle | **High risk** for automation policy; **not called** in HAR |

**Portal session flow (HAR order, ~2026-10-15 UTC):** `messaging_conversations_list` → `messaging_opt_in_get` → (user opens thread) → `messaging_conversation_get` → `messaging_contact_eligibility_get` → `messaging_conversation_mark_read` → (compose) → `messaging_send_message`. Incidental: `GET https://unityedge.io/api/v1/bridge/requests?owner=<wallet>` (empty `[]`).

**Transport:** Supabase JS `2.87.1` — `apikey` + bearer session (values redacted in HAR). **No** `x-turnstile-token` or `gotrue_meta_security` on any messaging call in this capture.

**Portal client (bundle):** `sendMessage` → `functions.invoke("messaging_send_message", { body })`; `getConversations` → `rpc("messaging_conversations_list", …)`.

### 2.2 NodeHub BFF (same-origin)

| Route | Role |
| --- | --- |
| `GET /api/licenses/messaging?licenseId=&page=` | Per-license thread + eligibility |
| `GET /api/licenses/messaging/inbox` | 7-day window, keyset-paginated inbox (`server/message-inbox.mjs`) |
| `POST /api/licenses/messaging/scan` | Account-wide unread discovery + support-brain triage (`server/message-scan.mjs`) |
| `GET /api/licenses/messaging/assist/draft` / `assist/batch` | Deterministic suggested replies |
| `GET /api/licenses/messaging/support-brain/draft` | Luna / policy-backed drafts |
| `POST …/send/preview` + `…/send/confirm` | Human-reviewed send (`server/license-messaging.mjs`, `server/durable-license-messaging.mjs`) |
| `GET/POST /api/automation/*` | `message_triage` runs, preferences (`server/reward-review-service.mjs`) |

**Discovery for scans** uses a **bounded** unread page, not full inbox in one call:

```774:801:server/live-data.mjs
  async function readUnreadMessagingConversationPage(session, { afterId = null } = {}) {
    const path = "/rest/v1/rpc/messaging_conversations_list?select=id,licenseId,licenseAlias,lastMessageAt,unreadCount,isArchived"
      + "&unreadCount=gt.0&order=id.asc&limit=5" + (afterId ? `&id=gt.${afterId}` : "");
    const rows = await request(path, { method: "POST", accessToken: session.accessToken, body: {} });
    // ... max 4 candidates per page, nextCursor when 5 rows returned ...
  }
```

### 2.3 Realtime vs polling

| Mechanism | Evidence |
| --- | --- |
| **Realtime** | Portal bundle contains Supabase **realtime / phoenix / websocket** strings; `docs/unetwork-api/auth.md` notes messaging channel subscription after login. **No verified NodeHub consumer** of push events. |
| **Polling** | NodeHub inbox resource and scan/automation **poll** upstream HTTP. Cron + `AUTOMATION_QUEUE` can process `message_triage` work on sign-in or schedule (`server/reward-review-service.mjs`, `server/runtime/cloudflare-runtime.mjs`). |

**Webhooks:** None observed for inbound ULO messages.

### 2.4 Rate limits (visible)

| Layer | Limit |
| --- | --- |
| NodeHub auth | 15 attempts / minute / client (`wallet-session.mjs`) |
| Messaging preview | 15 / minute / session (`license-messaging.mjs`) |
| Messaging outbox | 15 previews/min tenant, 2048 rows (`server/storage/d1-messaging-outbox.mjs`) |
| Message scan | Concurrency 4, 5000 candidates, 256 runs (`server/message-scan.mjs`) |
| Upstream (HAR) | **No** `Retry-After`, `X-RateLimit-*`, or `429` on the 14-entry trace (one send + RPC reads). High-volume / burst behavior **not** characterized. |
| Upstream (general) | NodeHub send path treats `429` as terminal (no transport retry). |

### 2.5 Live HAR validation (operator capture, 2026-10-15)

Authenticated portal traffic to `api.unityedge.io` only; **sign-in and token refresh not present.**

| Finding | Detail |
| --- | --- |
| Captcha on messaging | **None** observed (`x-turnstile-token`, captcha query params absent). Does **not** answer web3 sign-in (OQ-1). |
| Send contract | Confirms `{ leaseId, body }` and response wrapper `{ success, message }`. |
| Provider idempotency | **None** — no `Idempotency-Key` or request UUID; bot must assume **duplicate POST can create duplicate messages**. |
| Mark read | Portal marks thread read **before** send in this session (may affect unread-based pollers). |
| Post-send readback in HAR | Send response already includes full `message` object; capture has **no** follow-up `messaging_conversation_get` after send. |

NodeHub’s `assertMessagingSendResponse` validates `message` only; implementers should accept optional top-level `success: true` from the edge function.

### 2.6 Duplicate-send guard (required for any reply bot)

Unetwork does not expose a send idempotency key (HAR + bundle). A bot **must not** rely on “retry the POST until 200.” NodeHub’s reviewed path is the reference design:

1. **Preview / intent record** — Bind exact `body`, `leaseId`, conversation scope, and transcript fingerprint (`messagingInputHash` over observed message ids/bodies) to tenant + session (`server/durable-license-messaging.mjs`, `server/storage/d1-messaging-outbox.mjs`).
2. **Durable claim before POST** — Transition outbox `preview` → `dispatching` in D1 with CAS so only one isolate performs the provider call (`createD1MessagingOutbox`).
3. **At-most-one per transcript** — Unique index `messaging_outbox_once_per_input` on `(tenant_id, scope_hash, input_hash)` for states `dispatching` \| `verified` \| `unconfirmed` prevents a second send for the same thread snapshot.
4. **Unresolved thread barrier** — Unique index `messaging_outbox_unresolved_thread` blocks a new send while any row for `(tenant_id, scope_hash)` is `dispatching` or `unconfirmed`.
5. **No transport retry** — On timeout or ambiguous HTTP, **one** POST only; reconcile via `messaging_conversation_get` readback (`sentMessageFromConversation` / `readback` in `durable-license-messaging.mjs`). Return `unconfirmed` to the operator rather than resend.
6. **Re-confirm after inbound change** — If `messagingInputHash` changes (new ULO message), prior preview is invalid (`MESSAGING_INPUT_CHANGED`).
7. **Automation dedupe** — Message scan already dedupes by provider message id + conversation (`message-scan.mjs`); auto-reply should record **last processed inbound message id** per thread and skip if unchanged.
8. **Human/auto policy** — Auto-send only when eligibility `OK`, opt-ins true, and outbox not blocking; kill switch disables dispatch without deleting unresolved rows (`docs/reviewed-messaging.md`).

**Gap for a minimal portal scraper:** repeating the HAR’s bare `functions.invoke` without the outbox stack can double-send on retries, cron overlap, or worker restarts. **Use NodeHub confirm path or replicate the same indexes and state machine.**

---

## 3. Delegation and headless auth options

### 3.1 Unetwork / portal

| Mechanism | Finding |
| --- | --- |
| Sub-accounts / team | **Not in portal bundle** (`organization_members` string absent). NodeHub DB has `organization_members` with **owner** role only in production flows (`docs/multi-tenant-saas.md`: team invitations **gated**). |
| API keys for operator API | **Not observed** for `api.unityedge.io` messaging; bundle `apikey` references are **Supabase realtime**, not operator REST keys. |
| Second wallet acting for UNO | Identity is **`web3:ethereum:<address>`**; different casing can mean **different user IDs** (`provider-audience-login.md`). No “delegate wallet” RPC found. |
| Wallet settings RPC | `wallet_settings_get` / `wallet_settings_save` — **defaults for leasing**, not auth delegation (`server/route-registry.mjs`). |

### 3.2 Ranked headless options (safest first)

1. **Encrypted refreshable session (NodeHub on Cloudflare)**  
   - Operator signs in once via normal UI (or future “connect wallet” on NodeHub).  
   - Automation cron/queue uses `requireTenantSession` + existing token refresh.  
   - **Risks:** Refresh revocation, 30-day remember vs 8h session, no provider idempotency on send, ToS on automated infrastructure.  
   - **Mitigation:** Kill switches, audit log, approval queue, no seed on server.

2. **External secure signer for re-auth only**  
   - When refresh fails, automation pauses and notifies operator to sign again (browser, WalletConnect, hardware).  
   - **Risks:** Operational friction. **Benefit:** Private key never on disk in the Worker.

3. **Dedicated low-value hot wallet**  
   - Only viable if licenses and UNO identity can live on that wallet **by design**.  
   - **Risks:** Split fleet, transfer mechanics, social engineering (“send seed to server”). **Do not** import main-wallet seed to VPS/Worker.

4. **Scraping `manage.unetwork.io` with stolen session cookies**  
   - **Out of scope / unsafe** — violates design of NodeHub BFF, likely ToS, brittle vs API.

**Never recommend:** storing the operator’s **seed phrase** or **private key** on a server, in Worker secrets, or in automation env vars.

---

## 4. Terms of Service and anti-automation signals

**Source:** `https://unitynodes.io/terms` (public HTML, 2026-10-15 fetch).

Extracted prohibitions relevant to automation:

- Use of **VPS, VPN, proxy services, or any automated infrastructure** is described as **strictly prohibited** (infrastructure section).
- General **“Prohibited Use”** — lawful use required; platform may terminate for breach including prohibited use (Section 3 referenced in page structure).

**Technical anti-abuse (portal bundle):**

- **Cloudflare Turnstile** tokens on some mutations (`x-turnstile-token`, `captcha_token` on KYC, lease claim, withdrawals).
- Web3 exchange **may** include `gotrue_meta_security.captcha_token` (optional in client).

**NodeHub product signals:**

- `docs/multi-tenant-saas.md`: **automated message sending** explicitly **gated**.
- `docs/reviewed-messaging.md`: production send requires review flag + migration + human confirmation.
- Community manager: **kill switch** env vars, no standing permission to dispatch.

**Interpretation:** A **prudent** automation design stays on **official APIs**, **operator-controlled** NodeHub, with **human approval** for non-safe categories, and documents compliance review with Unetwork terms — this research is not legal advice.

---

## 5. Proposed architecture and phased build plan

### 5.1 Target architecture (logical)

```mermaid
flowchart LR
  subgraph operator
    W[Wallet sign-in]
  end
  subgraph nodehub_worker
    BFF[BFF / Worker]
    SESS[Encrypted session store D1]
    Q[Automation queue]
    SCAN[Message scan / triage]
    BRAIN[Support brain + Luna]
    RULES[Auto-send policy engine]
    OUT[Messaging outbox]
    AUD[Audit events]
  end
  subgraph unetwork
    API[api.unityedge.io RPC + functions]
  end
  W -->|SIWE once / refresh| BFF
  BFF --> SESS
  Q --> SCAN
  SCAN --> API
  SCAN --> BRAIN
  BRAIN --> RULES
  RULES -->|safe category| OUT
  RULES -->|else| APPROVAL[Approval queue UI]
  APPROVAL --> OUT
  OUT -->|single POST| API
  BFF --> AUD
```

**Reuse existing modules:**

| Capability | Existing code / docs |
| --- | --- |
| Auth + refresh | `server/wallet-session.mjs` |
| Unread discovery | `readUnreadMessagingConversationPage`, `POST /api/licenses/messaging/scan` |
| Drafting | `server/message-assist.mjs`, `server/support-brain.mjs`, Luna settings |
| Send safety | `server/durable-license-messaging.mjs`, `messaging_outbox` |
| Scheduled work | `reward-review-service` `message_triage`, `AUTOMATION_QUEUE`, cron hook in `cloudflare-runtime.mjs` |
| Approvals | Preview/confirm pattern, support runs (`authorizeLunaDelivery`) |

### 5.2 Phased plan

**Phase 0 — Close evidence gaps (operator-assisted)**  
See [Open questions](#open-questions). Messaging/send shapes partially closed by 2026-10-15 HAR; sign-in/refresh still need a logged-out capture.

**Phase 1 — Observability and kill switches**  
- Tenant flags: `auto_reply_enabled`, `auto_reply_kill_switch`, category allowlist.  
- Audit: `auto_reply.decision`, `auto_reply.send`, `auto_reply.blocked` tied to `acct_` + conversation id hash.  
- Metrics: scan coverage state, queue depth, refresh failures.

**Phase 2 — Poller / worker (read-only)**  
- Enable cron path to run `message_triage` on interval **only if** `messageTriageEnabled` + valid `requireTenantSession`.  
- Persist last-seen inbound message id per thread (extend `message_scan_items` or support thread context).  
- **No send**; surface “drafts ready” / “needs you” in Messages UI (already aligned with PR #19).

**Phase 3 — Approval queue UX**  
- Single inbox view: thread, draft, policy reason, evidence, one-click approve → existing `send/preview` + `confirm`.  
- Wire `support-brain/runs` + feedback loop for edited approvals.

**Phase 4 — Auto-send (narrow)**  
- Allow **only** deterministic safe routes (e.g. `nodehub-policy-v1` “general follow-up” with no escalation, no credential/payment keywords, eligibility `OK`, opt-ins true).  
- Cap: N auto-sends per UTC day per tenant.  
- Still use **durable outbox**; never bypass confirm for other categories.  
- Require `NODEHUB_REVIEWED_MESSAGING=1` + operator opt-in flag.

**Phase 5 — Luna-assisted (optional)**  
- `authorizeLunaDelivery` + budget caps for drafted auto-replies.  
- Post-send `support-brain/feedback` for retrieval.

**Phase 6 — Production hardening**  
- Legal/compliance review of ToS vs hosted automation.  
- Load test PostgREST scan pagination on large inboxes.  
- Runbook: refresh failure, `unconfirmed` send, provider 429, kill switch.

---

## Feasibility verdict

| Dimension | Assessment |
| --- | --- |
| Technical | **High** — NodeHub already implements auth, inbox, scan, draft, guarded send, and queue hooks. |
| Security | **Medium** — Depends on session storage, refresh lifecycle, and strict send gates; seed-on-server is unacceptable. |
| Legal / ToS | **Medium–high risk** for unattended “bot” on shared infrastructure; mitigate with official API, operator control, approval defaults, and explicit policy review. |
| Product | **Medium** — Wrong auto-reply is reputational harm; escalation paths already exist in assist policy. |

**Recommendation:** Proceed with **Phase 1–3** as product engineering on NodeHub; treat **Phase 4 auto-send** as a flagged beta requiring operator opt-in, allowlists, and captured live send/readback evidence per `docs/reviewed-messaging.md`.

---

## Open questions

Provide redacted **HAR** or structured notes from an authorized session (wallet you control). Do **not** share seeds, refresh tokens, or raw bearer tokens in git.

| # | Question | Status | Notes |
| --- | --- | --- | --- |
| OQ-1 | Does production `grant_type=web3` require Turnstile/captcha? | **Open** | 2026-10-15 HAR has **no** sign-in. Messaging calls had **no** captcha headers. |
| OQ-2 | PostgREST filter pagination on `messaging_conversations_list` (NodeHub scan path) | **Open** | HAR used RPC body `{ p_role: "uno" }` only, not `?unreadCount=gt.0&limit=5` style queries. |
| OQ-3 | Upstream rate limits on send and RPC | **Partially closed** | HAR: **no** `Retry-After` / `X-RateLimit-*` on 14 requests. Burst/429 behavior still unknown. |
| OQ-4 | Realtime channel + payload for new inbound messages | **Open** | No WebSocket traffic in HAR. |
| OQ-5 | Refresh token rotation / one-time use | **Open** | No `grant_type=refresh_token` in HAR. **Needs logged-out or session-expiry capture.** |
| OQ-6 | Send idempotency | **Closed** (negative) | HAR: no idempotency key; `{ leaseId, body }` only. Duplicate POST outcome **not** exercised—assume duplicates possible. |
| OQ-7 | Mass-message RPCs enabled for UNO? | **Open** | Not invoked in HAR or this UI path. |
| OQ-8 | Readback delay after send | **Partially closed** | HAR: synchronous `200` with full `message` (ids/timestamps). No post-send `conversation_get` in trace; delayed-indexing edge case untested. |

### Still needed: sign-in and refresh capture

Start **logged out**, record through wallet connect → `POST /auth/v1/token?grant_type=web3` → dashboard, then optionally two refresh exchanges. Redact tokens; retain header names, captcha fields, `expires_in`, and error shapes.

---

## Appendix: Operator HAR (2026-10-15)

Redacted capture from live `manage.unetwork.io` (read + one reply). Stored outside the repo by the operator; summarized in §2.5.

| # | Time (UTC) | Request | Status |
| --- | --- | --- | --- |
| 1 | 01:27:44 | `POST …/messaging_conversations_list` `{"p_role":"uno"}` | 200 |
| 2 | 01:27:44 | `POST …/messaging_opt_in_get` `{}` | 200 → `true` |
| 3 | 01:27:52 | `POST …/messaging_conversation_get` `p_take: 20` | 200 |
| 4 | 01:27:53 | `POST …/messaging_contact_eligibility_get` | 200 → `OK` |
| 5 | 01:27:53 | `POST …/messaging_conversation_mark_read` | 204 |
| 6 | 01:28:41 | `POST …/messaging_send_message` `{ leaseId, body }` | 200 → `success` + `message` |

## Appendix: REA artifact

- **Command:** `npx rea-agents@latest analyze-javascript-application /tmp/unetwork-portal`  
- **Input:** `manage.unetwork.io` → `assets/index-GQeSp9_f.js` (4 431 969 bytes)  
- **Result:** Analysis graph sealed successfully; use bundle string extraction above for API surface when REA markdown export fails on large tables.

## Appendix: Key repo documents

- `docs/unetwork-api/auth.md`, `provider-audience-login.md`, `messaging-contracts.md`  
- `docs/reviewed-messaging.md`, `docs/pr-19-manual-message-scan-triage.md`  
- `docs/multi-tenant-saas.md`, `docs/ulo-community-manager.md`
