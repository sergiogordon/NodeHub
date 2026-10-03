# Settings and authenticated data readiness

## Failure cases to verify before implementation

- A signed-out, expired, revoked, cross-origin, demo, or unentitled session must never save real account preferences.
- The browser cannot select another wallet, token, owner, RPC, or account. Only four complete, typed preference values may reach the provider.
- Missing preferences must stay unknown. Invalid percentages, durations, booleans, partial objects, and extra fields must fail before writing.
- A changed provider value between review and save must reject the stale review. An unchanged submission must not make a provider write.
- A save makes one attempt; network loss cannot cause an automatic retry. Success requires all four values from a new authenticated, wallet-bound provider read.
- Failed, mismatched, partial, or unauthorized readback cannot show a saved success. Unconfirmed writes require refresh before another submission.
- Rapid double clicks, leaving the page, account changes, refreshes, and validation errors must not overwrite a newer draft or leave controls stuck.
- Terminal message-scan history at exactly the retention limit must make room for new scans. Running work and deduplication items must survive retention and D1 rehydration.
- Authenticated pages must never silently use synthetic data, fabricated zeroes, example rows, or local placeholder charts after a failed provider read.
- A stale public-demo cookie must not override an authenticated account, and sign-in/sign-out must clear it. Starting a demo during a real session must require leaving that session first.
- Settings must remain usable at 375, 768, 1280, and 1440px, with keyboard labels, visible save/error states, and no horizontal overflow.
- Deployment acceptance must require separate session, expired challenge, and expired demo cookie headers; joined or missing headers must fail.
- An explicit live lease-default acceptance run must refuse production, reused wallets, mismatched sessions, incomplete/nonempty inventory, and unavailable original values before writing. It changes one uptime point on a freshly generated empty staging wallet, checks persistence and stale-review rejection, then restores the original defaults. An uncertain response is never retried; an unexpected concurrent value is never overwritten during restoration.
- A clean draft must follow newly returned account values without becoming an operator edit. A draft the operator has actually edited must survive a refresh for another review.
- An unauthorized save or preference refresh must clear the signed-in UI and return to the existing sign-in flow, without leaving stale account controls on screen.

## Provider contract evidence

The public Unetwork client at `https://manage.unetwork.io/assets/index-BGqiL0r9.js`,
inspected on October 2, 2026, submits `wallet_settings_save` with exactly:
`licenseLeaseDefaultSharePercentage`, `licenseLeaseDefaultDurationMonths`,
`licenseLeaseDefaultMinUptimePercentage`, and `licenseMarketplaceOn`.
Its wallet view labels the stored percentage as UNO share and the complement as ULO share.
The request carries no wallet selector; account identity comes from authenticated authorization.
The client invalidates its wallet query after saving and does not return an authoritative changed record.
NodeHub therefore requires fresh wallet-bound readback. The narrow
`NODEHUB_ACCOUNT_SETTINGS_ENABLED=1` rollout enables only this typed wallet
command; existing mutation registries and loopback-only gates remain unchanged.

## Evidence and remaining checks

Local provider simulation is not production proof. No real account preference was
changed, no customer message was sent, and no migration or deployment was performed
for this change.

The request-boundary E2E script signs a real wallet challenge and exercises the
actual BFF and provider transport with synthetic upstream responses. It verifies
authentication/origin isolation, complete typed values, stale reviews, unchanged
submissions, exact fresh readback, ambiguous network results without retries,
missing/foreign inbox fields, a 2,205-conversation paginated count, demo/live cookie
coexistence, and scan retention through an actual SQLite-backed D1 restart.

The browser script exercises the same live-mode BFF with synthetic upstream
records and a real encrypted SQLite Luna settings store. Eleven flows passed:
discard, four preference boundaries and reload persistence, stale review recovery,
unconfirmed saves, accent/custom/reset persistence, automation threshold and triage
opt-in persistence and manual triage, authenticated home entry, and failed session
recovery, clean-draft account refresh, unauthorized save recovery, and unauthorized
preference refresh recovery. Dark and light layouts passed at 375, 768, 1280, and 1440px without
horizontal overflow. The existing Luna browser/service checks also passed 32/32
after incorporating the latest main branch.

Final `npm run verify` passed: lint, typecheck/build, 1,284 server checks,
121 script checks plus seven explicit Windows POSIX skips, provider-drafting
checks, the Settings request-boundary E2E, contract/security/client/bundle audits,
and the public read-only provider canary. Staging Worker packaging dry run passed.

Evidence is under ignored `artifacts/settings-readiness/`: `report.json`,
`browser-check.log`, eight `after-*` screenshots, `verify.log`, and
`worker-dry-run.log`. The acceptance follow-up also passed full verification,
recorded in `verify-continuation.log`. Existing Windows checks now use native absolute paths,
close SQLite handles before cleanup, normalize workflow line endings, and reserve
POSIX permission/executable checks for Linux. Seven POSIX OCR fixtures explicitly
skip on Windows and still run in Linux CI. No OCR model review was invoked.

The requested Code Review found two Settings recovery defects before merge: a
new account observation incorrectly made a clean draft look edited, and a 401
from save/refresh did not clear the authenticated UI. Both were corrected and
covered by rendered browser reproductions through the actual BFF. The failed
clean-draft reproduction is retained in `review-before/`; all eleven flows and
eight layouts passed in `review-after/`. Full follow-up verification is recorded
in `verify-review.log`. Code Review's CI diagnostics reported only existing
GitHub runner upgrade notices for the original reviewed head.

## Signed-in production audit, October 2, 2026

The existing authorized production session was inspected through rendered browser
UI. Provider values were inspected without copying credentials or private message
content into this report. New releases arrived during the audit; the latest
Settings page was inspected again after the Luna release completed.

| Page | Observed account data and unavailable states |
| --- | --- |
| Overview | Real balances, reward windows and UTC history; no synthetic account rows. |
| Nodes | A live complete ownership-checked calculation finished, returning 23 node groups. Totals were withheld until completion. |
| Licenses | Complete 5,005-license owned inventory, provider assignment/lease/flag states and explicitly labelled ULO estimates. |
| Insights | Returned period comparisons and fleet coverage; Network incentives shows returned hourly/withdrawal records. Reward review explicitly reports not evaluated. |
| Trends | Returned UTC history; absent observations and per-license history remain unavailable, without backfilled data. |
| Rewards | Real withdrawal and allocation pages; page scope, completion status and missing availability timestamps are explicit. |
| Messages | Real returned conversations and Needs reply/Waiting counts. Missing operator names say Unnamed operator. No outgoing message was sent. |
| License Pass | Real complete inventory and allocatability. Unconfigured dispenser and provider issuance gate are explicit. |
| Tasks | Returned allocation families and records; stopped history walk retains discovered families with unavailable totals. No fake aggregate task ranking. |
| Bridge | Provider network configuration and actual empty request/transit results. Transactions remain explicitly read-only. |
| Security | Actual KYC and account/plan status; oversized message count source was unavailable. The bounded replacement is covered locally and awaits release. |
| Settings | Actual account defaults, local accent, persisted automation settings and real run history. Capacity failures are addressed by terminal scan retention. Luna correctly reports no configured key and remains disabled until the owner completes setup. |
| Privacy / Terms | Published NodeHub policy and service boundaries; no example account data or placeholder sections. |

Two lazy page chunks failed after concurrent releases (Insights and License Pass).
Reloading restored each page. The error boundary now offers an explicit reload
action. Real signed-in home navigation now opens Overview, and a session lookup
failure shows recovery instead of marketing example captures. Demo cookies no
longer take precedence over live authentication.

## Remaining external evidence

Daily reward review still requires the provider statement and account comparisons
specified in `docs/reward-review-provider-gate.md`. Its owner-attribution,
UTC-boundary and pending/settlement semantics have not been confirmed; enabling
that automation would present uncertain classifications as verified findings.
The gate remains closed. No provider inquiry has been sent.

Live preference save/readback and the repaired production triage/count workflows
must be verified after the reviewed change is released through the normal
staging-first workflow. Local simulation and a packaging dry run do not establish
those live results. Luna's real API key and data/spending acceptance belong to the
account owner, as documented in `docs/luna-self-service.md`.

The deployment sign-in check now validates all three separate cookies, including
the expired demo cookie. The Settings request E2E also exercises the exact live
acceptance helper against the actual BFF with a simulated provider: target and
wallet guards, incomplete inventory, missing defaults, verified save/restore,
lost responses, ignored writes, unreadable results, and concurrent changes.

After release authorization, an explicit staging acceptance run can enable
`ACCEPT_ACCOUNT_SETTINGS_WRITE=1` on `scripts/cloudflare-acceptance.mjs`, with
`ACCEPT_BASE_URL=https://staging.unetworknodes.io` and a temporary
`ACCEPT_STATE_FILE` outside the checkout. Do not set `ACCEPT_PRIVATE_KEY` or
`ACCEPT_RESUME`. The helper requires a fresh wallet and a complete empty inventory,
changes minimum uptime by one percentage point, verifies a new provider read and
stale-review refusal, and restores the exact original preferences. It fails closed
if the original values are unavailable. A restoration failure requires operator
attention; it never retries or overwrites an unexpected value. This opt-in check
has not been run against a remote provider, and normal deployment does not opt in
automatically.


## October 3 staging acceptance reconciliation

The newer 03:19:22 UTC staging receipt reports 43/44 checks passing, with
`ACCOUNT_SETTINGS_REQUEST_INVALID` before the first preference save. This
supersedes the earlier statement above that the explicit live check had not run.
The helper requires complete original values; fresh wallets with absent or
partial provider preferences reproduce this pre-write refusal locally. It now
reports `LEASE_PREFERENCES_UNAVAILABLE` and regression checks assert no save or
restore occurs. Original preferences are not guessed. Exact live provider
content and any later deployment/acceptance receipt remain unverified here.
See [the bounded assessment](overnight-nodehub-assessment.md) for the source
receipt, proof limits and release prerequisites. Reward review remains gated.
