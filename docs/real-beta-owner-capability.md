# Real owner capability for private beta

Status: architecture proposal only, reviewed against the local source on
2026-10-09. No broker, binding, credential grant, migration or deployment is
implemented or authorized by this document. Repository implementation approval
does not itself approve a new persistent production-data capability.

## Verified baseline and boundaries

Production source `bfd9384a1af34e889ac8d1ab08809a92ac6ad092` contains native Luna
runs, encrypted account settings, private knowledge, automation and migrations
through0024. It does **not** contain `server/account-acceptance.mjs`,
`src/lib/account-disclosure.mjs` or migration0025. Consent in the combined beta
source must not be mistaken for an existing production consent table or grant.

Private beta currently has its own D1 database and storage secret, exact-IP
protection, Worker-first assets, disabled workers.dev/previews, read-only
provider transport and disabled background consumers. Its existing state
cannot decrypt the production owner settings or knowledge. Copying those
settings into a second database would also create an independent spending
ledger. Removing the simulation does not create real credential access.

The proposed capability is limited to the existing CCV owner account
`acct_0a61587b405e4210b9fce96dbf3b498b`. The broker must resolve that account's
current subject, canonical wallet, active status and owner membership from
trusted canonical records. The client cannot select a tenant or supply the
subject/wallet mapping. These identifiers are authorization checks, not secrets
or sufficient proof of identity.

The production Worker release, bindings and scheduler remain unchanged in the
initial proposal. Real beta model calls would nevertheless append reservations
and native run results to canonical production D1. That owner-data effect must
be stated explicitly; unchanged production deployment does not mean unchanged
production data.

## Proposed topology

Keep the public private-beta Worker and its session/workflow D1 isolated. Add a
separate Worker provisionally named `nodehub-owner-beta-api`, exposing only a
named `OwnerBetaApi` RPC entrypoint. Add only the private-beta Worker's
`OWNER_BETA_API` service binding to that entrypoint. The release owner must
check the proposed name and actual deployed beta Worker identity before any
provisioning. The current recorded beta service is `nodehub-staging`; do not
assume an environment label identifies the deployed service.

The broker has no public routes, custom hostname, assets, workers.dev, previews,
cron, queue consumer or public HTTP API. A default HTTP handler, if necessary
for deployment, refuses every request. Its entrypoint exposes reviewed methods,
not a generic proxy. Service-binding RPC supports named role-specific
entrypoints; private instance fields are not returned automatically. Plain
objects are serialized by value, so returning an entire runtime settings object
would still disclose its key. See the official
[service-binding RPC documentation](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/rpc/)
and [RPC security model](https://developers.cloudflare.com/workers/runtime-apis/rpc/visibility/).

Only the broker receives a canonical production D1 binding and the existing
production `NODEHUB_STORAGE_KEY` as a Worker secret. The public beta Worker
receives neither. Model API keys and knowledge stay in their existing encrypted
canonical records; no export, re-entry or copied allowance is required.

**The broker's infrastructure privilege is broad.** A D1 binding permits SQL
against the whole database, and the storage key can derive keys for other
stored record purposes. An owner predicate in application code does not make
these grants database-enforced row permissions. A compromised broker could
access other tenants and provider sessions. The narrower RPC surface reduces
exposure to the beta caller but does not eliminate this underlying privilege.
The approver must see and accept that distinction.

Do not instantiate `createBffRequestHandler` against canonical D1. Existing
support-brain/message-scan adapters hydrate whole tables, generic stores have
unconditional upsert paths, and sign-in hooks resume automation. Instead build
small direct adapters with fixed-owner predicates, the existing authenticated
encryption formats, canonical native reservation SQL and guarded completions.
No general `hydrate`, `saveRun`, arbitrary SQL, URL or transport method crosses
the RPC boundary.

## Identity, consent and operation fences

Every method requires a live beta owner session. The public beta Worker first
checks its ingress policy, exact origin, session, owner and beta consent. The
broker separately checks the isolated beta session row and consent receipt,
including stored beta origin, tenant/subject/wallet binding, expiry, provider
access expiry and revocation. It revalidates the runtime provider bearer with
the reviewed `/auth/v1/user` read and compares the result with the canonical
owner account. A service binding is a capability to call methods; it is not
proof that the caller's selected user is the owner.

If independent durable session/consent checks are used, the broker additionally
needs isolated beta D1 read access. Prefer direct row checks plus provider
identity validation rather than another storage-key grant. The provider token
may pass transiently from authenticated beta server code over internal RPC; it
must not reach browser responses, logs or a copied credential record. Confirm
the exact proof format and revocation behavior in implementation review; do not
substitute caller-supplied identity headers or an unsigned consent boolean.

Repeat the session and relevant settings/knowledge revision checks immediately
before provider dispatch and before accepting the result. Missing, expired,
revoked or changed authority fails closed. Public beta's provider transport
remains read-only; a distinct broker transport admits only the reviewed OpenAI
operations behind canonical reservation and consent checks. No arbitrary
provider host, redirect, credential, recipient or model is accepted.

Keep new beta privacy/terms receipts and audit events in isolated beta D1, bound
to beta sessions. No canonical acceptance migration or backfill is included.
Do not infer agreement from signing in or from the existing Luna approval.
The existing canonical Luna terms, consent, enabled state and pricing validity
must still pass. New beta disclosure acceptance must come from the owner.
Google OCR is absent from this initial capability; a beta Google choice neither
authorizes an OCR call nor creates a canonical provider grant.

## Initial methods and canonical budget

The first implementation can expose a bounded redacted status, authorized
knowledge reads/snapshots and native draft create/get/review/copy operations.
Never return `apiKey`, storage keys, provider tokens, full settings runtime
objects or unsanitized provider errors. Knowledge publication, replacement,
archiving, key replacement/deletion and enable/disable commands affect canonical
owner state and require separately specified operations; read parity does not
silently authorize them.

Draft creation uses real owner-owned license targets, current conversations,
reviewed support evidence and the current canonical knowledge snapshot. There
is no synthetic provider, fixture target or example.invalid recipient.
Persist native runs with `deliveryPermission: "copy_only"`. Existing production
`authorizeDelivery` checks that persisted field; a beta draft must not acquire
send permission merely because production later reads it. No customer-send,
payout, reward-claim or broadcast method is exposed.

All reservations use the single existing `support_runs` ledger and its native
idempotency/claim/completion boundaries. Preserve original reservations and
failed or uncertain attempts. The reviewed CCV policy is **50 cumulative native
runs, USD5 total reserved, with at most10 daily**; each native run reserves
USD0.10 without refund. Preserve the existing two model-generation-call limit,
input/output bounds and pricing/revision guards. Read the actual used/remaining
counts afresh at provisioning and dispatch; this document does not assert that
a historical remaining count is still current. Never reset on a new day,
origin, release, reconnect, timeout or retry, and never give beta a second50-run
allowance.

The existing Google allowance of100 pages / USD0.15 is separate and remains
absent from broker methods. No OCR credential copy, quota reset, paid probe or
permission change is included.

## Scheduling and compatibility limits

A broker without cron or a queue consumer cannot provide autonomous scheduled
execution. The first real capability can support owner-triggered native work
and honest read-only automation status. Present beta provider connectivity and
canonical automation connectivity separately; beta sign-in is not proof that
canonical scheduling has reconnected.

The actual production executor currently:

- Uses `supportBrain.prepare` with the deterministic default provider for
  message triage, rather than the native Luna/settings/knowledge reservation
  lane. See `createSupportBrain` and the BFF's message-scan `triage` callback.
- Uses `requireTenantSession(tenantId)` / `loadSessionByTenant` without an
  origin selector. A shared session table can select a production-origin or
  beta-origin bearer based on expiry rather than workflow authority.
- Calls `rewardAutomation.onSignIn` after authentication; that resumes paused
  and retry work and can create catch-up jobs. The broker must not call it.
- Drains canonical ready jobs and queues them through the existing production
  executor. Existing slot/work CAS protects its own ledger, not two copied
  ledgers or two independent scheduling implementations.
- Uses Central-time schedule slots, not the former simulation's UTC slots.

Do not add beta cron, write canonical scheduling preferences, resume canonical
jobs, insert beta-origin sessions into canonical sessions, or place new jobs
where the unchanged production consumer can process them as part of this
initial grant. A prefix or service-binding label alone is not an executor fence.

Full scheduled Luna parity needs a separately reviewed single-executor plan:
owner-scoped schedule authority, explicit origin-bound session selection and
reconnect, fresh revocation checks, no incidental sign-in catch-up, shared
slot/job deduplication, bounded native reservations and recovery after unknown
outcomes. Prefer a coordinated canonical executor change. An alternative
owner-only scheduler cutover needs explicit approval for its state changes,
old pending/in-flight work reconciliation and queue/cron grants. Neither is
implemented by this document, and neither can be promised while the existing
production executor is unchanged.

Real Community Manager audience inspection, planning and review can use actual
owner data without delivery authority. Its existing source/delivery/background
gates remain separate from this credential capability. Automatic customer
delivery needs independently verified contracts and explicit release scope.
Reward provider semantics remain unverified; real records may be inspected
with honest unknown/provisional states, without fabricated certification,
claims or payout activation.

## Minimal exact approval package for a later release

Prepare and independently review implementation and exact artifacts before
asking the owner to approve external provisioning. Record the following in a
private operator worksheet and user-visible approval text; no approval is
recorded by this proposal:

1. Create the named RPC-only broker at an exact reviewed source SHA/artifact
   digest, with every public entrypoint and background trigger disabled.
2. Grant the broker the identified canonical production D1 database and
   installation of its existing storage secret. Explain that this permits
   whole-database access/decryption technically, with owner-only code controls.
3. Grant isolated beta D1 read access for the specified beta session/consent
   proof. This is also technically a database-wide binding, not an IAM-enforced
   SELECT-only or row-scoped grant; implementation must expose no beta writes.
4. Add the named RPC service binding only to the verified private-beta service,
   preserving its exact-IP, cache, alternate-host and production-release fences.
5. Permit bounded real Luna calls and canonical owner run/reservation writes
   within the existing50 cumulative /10 daily policy. State that these calls
   consume the owner's existing allowance and send reviewed customer context
   to the already selected provider. No automatic paid verification is implied.
6. Specify recovery, capability removal and how in-flight/uncertain reservations
   remain accounted for. Removing a binding or rolling back beta does not undo
   provider calls, erase reservations or recall transmitted data.

The source of the existing production storage key for secure provisioning is
**unknown**. Standard Worker-secret bindings are not automatically inherited
through service binding. Do not read/export a production secret, rotate it,
copy a model API key, invent a source, or create a new secret-sharing product
without its own reviewed provisioning authorization. If the operator cannot
securely install the existing key, real canonical credential access remains a
blocker. Source inspection, local implementation and tests can continue.

No production release/configuration change, production migration, scheduler
cutover, customer send, OCR call, payout, knowledge publication, budget increase,
new provider grant or public broker exposure belongs to this initial package.
Private beta requires a new exact-source/artifact acceptance target after the
real capability changes; earlier simulation acceptance cannot stand for it.

## Required evidence before saying real beta is ready

Use local provider stubs for exhaustive negative verification, but report them
as tests rather than real capability proof. Verify workerd RPC boundaries,
fixed-owner authentication, beta session/consent revocation, canonical
ciphertext/AAD, settings/knowledge changes, stale/concurrent writes, shared
production/beta budget contention, unknown outcomes and non-sending persistence.
Inspect all broker entrypoints/bindings and actual alternate-host denial. Verify
responsive real UI without demo routing, false-success notices or copied state.

Only after the approved capability is provisioned should bounded live owner
reads and an explicitly authorized real generation demonstrate credential,
knowledge and ledger continuity. Verify exact versions and fresh canonical
reservation deltas; do not claim full parity from a redacted keyConfigured flag,
a successful stub, or a simulation.

An ordinary browser reload recovered the recent Comet incident without settings
changes. Its cause remains unproved. This is not evidence that any policy block
was safely bypassed, nor authorization to retry a denied action by another path.
