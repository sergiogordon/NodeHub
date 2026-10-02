# Luna account setup and release

Account owners configure Luna at `https://manage.unetworknodes.io/#/settings`.
The operator personally submits their OpenAI key over HTTPS; agents must never
request or inspect it. The server checks `GET /v1/models/gpt-6-luna` without
customer data or generation. This verifies model visibility, not billing balance,
Responses permissions or output quality. The page requires separate data and
spend acceptance before enablement. Every draft still needs human review and the
existing delivery confirmation. No automatic sends or account/financial actions.

## Credential and consent boundary

`support_ai_settings` has one account/owner-bound encrypted envelope. It includes
the key, enabled state and accepted version/time. AES-256-GCM uses the shared
Worker storage secret with a distinct HKDF purpose. Tenant, subject, revision and
timestamp form authenticated additional data. Each update uses a fresh nonce and
compare-and-set revision; a late model check cannot undo a concurrent disable.
Credentials are read per request and never hydrated into global store caches.
Settings responses contain only configuration/access/consent status and quota.
The password input clears immediately on submit and unmount; keys never enter
React state, browser persistence, URLs, notices or analytics.

Native runs use the owner's freshly decrypted key rather than a deployment-wide
key. Owner, current session, consent/pricing version and settings revision are
checked before each OpenAI request and before draft publication. Disable, delete
and rotation invalidate in-flight generation. Rotation disables Luna and requires
new acceptance. None of these operations delete or refund `support_runs`.

The exact consent covers the selected last-48-hours customer/operator transcript
(100-message ceiling), current support skill/policy, operator draft guidance and
selected owned-license online/flag/lease facts plus available UTC daily uptime,
UNO license reward aggregates and recorded task categories. Owner KYC/withdrawals
remain operator-only. ULO account values/open inventory remain unknown. No
cross-thread support examples or external judges are used. Recognized identifiers,
secrets/contact details/URLs are redacted, but residual text is not fully anonymous.
`store=false` is not a promise of zero retention; the owner accepts their OpenAI
project's retention/processing/region terms.

## Reviewed pilot allowance

Ten cumulative tenant reservations at US$0.10 each, including errors/no-reply and
interrupted attempts, survive days, instances, key changes and restarts. Existing
atomic D1 claims enforce this before any token-count or generation request. Each
run allows two generations and two preflights, 128k input tokens and 2,200 output
tokens including reasoning per generation, 96k request bytes and a 30s shared
model deadline. Standard processing is explicitly requested; no fast lane.

[OpenAI's model pricing](https://developers.openai.com/api/docs/models/gpt-6-luna)
was checked 2026-10-02: US$0.10 input, 0.01 cached input, 0.125 cache-write and
0.50 output per million tokens, plus a possible 10% regional premium. Even
conservatively treating both count requests as billable input at the largest
input rate, `(4*128000*0.125 + 2*2200*0.50)/1e6*1.10 = US$0.07282` per run,
below the US$0.10 reservation. The feature pauses at 2026-11-01 pending reviewed
pricing refresh. This is not an OpenAI project-wide billing limit; taxes and
other usage are excluded, and the owner confirms Standard project rates and
uses their own project spending controls. No live paid/customer-data acceptance
has been performed by the implementing agent.

## Separate schema and Worker release

The Settings implementation first lands with `SUPPORT_ASSIST_SELF_SERVICE`
unset, so the reviewed PR43 release remains on deterministic assistance. The
separate **Luna schema** workflow has explicit `inspect`/`apply` operations, target
`staging`/`production` and a reviewed exact `main` SHA. It checks out only main,
verifies the SHA before credentials, installs with scripts disabled, and uses
existing repository Cloudflare secrets only. Schema logs contain metadata only.
It refuses any pending migration beyond reviewed `0017_support_runs.sql` and
`0018_support_ai_settings.sql`, or a conflicting existing table. Production apply
requires both tables already verified in staging. Existing PR39 migration0016
records are preserved. Deployment never applies a migration automatically.

1. Obtain official Code Review, full verification and browser/security evidence.
2. Merge the implementation with self-service off; monitor the usual staging and
   production deployment workflow.
3. Dispatch `Luna schema` in inspect mode for both targets. Review pending names
   and table schemas; stop on missing prior schemas or collision.
4. Dispatch apply for staging, inspect the verified receipt, then production.
5. Submit the small reviewed config change setting self-service to `1` for both
   targets. Merge only after review/verification. Normal deployment remains
   staging-first with wallet-signed acceptance, followed by production smoke.
6. Verify the live Settings route and unauthenticated API protection. The owner
   personally saves their key and accepts the listed terms to enable Luna.

Rollback disables self-service in reviewed configuration and redeploys current
main through the normal workflow. Retain the additive schema, encrypted settings
and cumulative reservations; do not drop tables or reset budgets. The owner can
disable/delete their key without a Worker release. No migration or release
enables an account without its own key and explicit accepted terms.
