# PR #62 owner-only Free pilot: Mac release handoff

> Historical audience optimization package. The current application includes
> knowledge-editor and Overview fixes: use
> [the correction handoff](../luna-support/knowledge-overview-correction-release.md). Its source
> differs from the earlier application, so the docs-only comparison below does
> not apply to that candidate. Mac now reports Workers Paid active; the earlier
> Free CPU stop gate and no-upgrade instruction below are historical.

**Focused audience CPU optimization for the approved owner-only Free pilot; Mac owns all production execution.**
Mac reports that b8d2392 deployed at 100% as Worker
`f00ad9c8-5c59-4a2a-9979-74cdf11c0c6d`, with migrations 0020–0024 applied and
zero foreign-key violations. Evaluation then stopped at the existing CPU gate:
two initial audience GETs returned HTTP 200/outcome `ok`, but reported 51ms and
532ms CPU. Each checked four of 3,346 bound/leased licenses with zero unresolved.
Those are parent/Mac observations, not production reads by this cloud task.
The new candidate reduces full-catalog sorting to bounded four-item selection,
preserving fresh complete membership, default locale ordering, exact totals,
cursor semantics, opt-outs and all owner/tenant/suppression checks. It does not
establish the cause of the full spike or a Cloudflare CPU pass.
This package performs no merge, deployment, remote migration, production setting
change, paid inference, outreach or billing upgrade from this cloud task. Use the
exact docs-only child head/tree announced in draft [PR #62](https://github.com/sergiogordon/unetwork-uno-dashboard/pull/62).
The focused application/security review binds **aba954b43dd7ebbc4838736b685c35362f732bff**;
its full reviewed tree is **c78b8ae4b8e00c0d46478b4952563671c955638d**.
The prior scoped access review remains historical at f1a52244; its runtime gates
and configuration are unchanged. Current tests and local CPU observations are in
[audience optimization evidence](../../archive/luna-community-evidence/audience-capacity-optimization.json).
Earlier bounded CPU/workflow measurements bind **3d1bbb74ad3ae9bd177d7c70ee3183d27d8cee47**
and remain historical estimates, not billed production CPU or a measurement of the new gate.
Main baseline is **072d17efa426de2de72962aceab39f2e162be71c**.

The published [pilot decision](../../archive/luna-community-evidence/free-pilot/decision.md),
[checked repeated evidence](../../archive/luna-community-evidence/free-pilot/summary.json) and
[source/migration inventory](../../archive/luna-community-evidence/free-pilot/release-inventory.json)
cover one synthetic authenticated owner and the complete preserved CCV archive.
Three runs passed 1,113 timed requests, 27 mocked replies, source preservation and
recovery; 38 focused safeguards passed. The earlier application passed 1,445
application + 131 script tests and 135 independent review tests. The replacement review-gate evidence is recorded in
[owner-review verification](../../archive/luna-community-evidence/owner-review-access.json).
A documentation child does not itself constitute a deployed candidate or billed CPU pass.
Complete local BFF timings still vary above 10ms. Keep evaluation paused until
Mac releases this exact reviewed replacement under its existing authority and
rechecks actual invocation CPU. Do not claim Free capacity from local estimates.

## Get the correct source on Mac

Use the existing authenticated GitHub route. No Library item was finalized after
the earlier transfer 403; do not restart that batch or switch to a direct-save
fallback. Old PR60 Mac artifacts and the d630 source package are historical and
**cannot deploy the combined PR62 candidate**.

From the operator's existing authenticated repository, after its release lane is
available, fetch `codex/luna-community-integration-20261007` and create a separate
detached worktree at the **full release SHA in the PR handoff**. Do not check out
or overwrite the occupied Mac release worktree. Record `git rev-parse HEAD` and
`git rev-parse HEAD^{tree}` and compare both with the handoff. Verify
`git diff --name-only aba954b43dd7ebbc4838736b685c35362f732bff HEAD` lists only docs;
compare the unchanged `server`, `src`, `migrations`, `support`, `scripts`,
`.github`, package and Wrangler Git objects with the inventory JSON.

Alternatively, use the existing authenticated GitHub session or `gh api` GET to
retrieve `repos/sergiogordon/unetwork-uno-dashboard/zipball/<full-release-sha>`.
Fetch the immutable SHA, not a moving branch archive. GitHub-generated ZIP bytes
can differ from a locally generated archive: verify commit/tree and the
individual SHA-256 inventory, not a checksum from a different ZIP container.
No login, token/key creation or Mac automation is part of this cloud task.

## Migration and source packet

Only these additive files belong to this combined release, in this order:

| Order | Migration | SHA-256 |
| --- | --- | --- |
| 1 | 0020_luna_knowledge.sql | c93b3fae2fead197244d738095a746214f1d52eaa32078637e075acf3d1c6475 |
| 2 | 0021_luna_guides.sql | 3f2f068f906cdaf9d4bc4a502dbf5b2ca2e7f3f5c4c5da84ccb89a1a8aaf34c9 |
| 3 | 0022_google_vision_reservations.sql | a0f93e86521823963d6bca03c6058804c605c65ce91a51e2c903064c70c7df62 |
| 4 | 0023_broadcast_community.sql | 745e2ab888493d0607048b89c153149a055ea4e0022815403f7beb1609352140 |
| 5 | 0024_community_delivery_reservations.sql | c112124e3f45e8a8a232b8ba766b1bc0d3a834339640caa8207f398e66858c47 |

0022/0024 do not enable OCR or delivery. Apply only the verified pending suffix,
never reapply existing files or edit applied migrations. Before any authorized
apply, compare exact production account, Worker `nodehub`, origin
`manage.unetworknodes.io` and configured D1 ID
`a271f28f-f14a-4ad4-996a-5da42b46418f`; these are configured targets, not fresh
remote verification. Obtain the actual applied migration list and compare
required pre-0020 schema/indexes, including 0017/0018/0019. Run the existing
read-only `node scripts/luna-release-inventory.mjs <applied-inventory.json>`.
Unknown, duplicate, missing-baseline or out-of-order inventories must stop the
release. Its generic historical staging/Google evidence list does not authorize
those actions or turn disabled binary/future-scale tests into pilot prerequisites.

Retain a protected export, current recovery bookmark, existing encryption-key
custody and an approved recovery/write window. Custody means preserving the existing
protected recovery path, not retrieving/exporting a wallet private key, provider
API key or Worker storage secret in plaintext. Owner status exposes no key;
Disable Luna retains the encrypted key without a provider call. Existing local restoration tests
do not establish remote restore authority/time. Free D1 Time Travel currently
covers seven days; a restore can discard unrelated transactions. No remote
staging prerequisite is added by this selected owner/text-only pilot.
[Cloudflare backup boundaries](https://developers.cloudflare.com/d1/reference/time-travel/).

The complete CCV packet is the unchanged four files under `support/knowledge/`
(**73,693 bytes**) and the [135-item reconciliation](../luna-support/ccv-private-reconciliation.json)
(SHA-256 `887af2e35ca235834a5caefa945f4b743812abb7026c29adac77a3fbee8bd426`).
The inventory JSON contains every source blob, SHA-256 and byte count. Runtime
JSON text exactly duplicates the complete Markdown; preserve its original
provenance without promoting executable instructions. Carry forward the already
resolved one-time $5 Early Operator Bonus after at least 5 UP earned from that
specific CCV-issued license; other UNOs' licenses do not qualify. Reconcile only
remaining undated/conflicting facts, contacts and applicability. Actual account
splits remain authoritative. Keep every native source block and explicit
retained/superseded/unknown disposition; never silently fit the archive into the
12k-character short editor. Local capacity surrogates are not the owner's private
publication. [Existing private migration procedure](../luna-support/ccv-private-knowledge-migration.md).
This handoff replaces that document's historical PR60-only migration/staging/
binary sequence for the selected combined text-only pilot; it retains owner,
source-completeness, recovery and exact-target requirements.

## Gates and disable/reenable sequence

| Gate | Scope and required pilot state |
| --- | --- |
| SUPPORT_ASSIST_SELF_SERVICE=1 | Global owner settings UI; not CCV enrollment or permission to generate. |
| Per-account Luna enabled/key/consent | Disabled by default; disable the verified CCV account during cutover, retain existing key/reservations. |
| SUPPORT_KNOWLEDGE_TEXT_ONLY=1 | Keep set; binary uploads/processors and OCR stay off. Text review and deterministic preview work while account Luna is disabled. |
| NODEHUB_COMMUNITY_REVIEW | Global review exposure; **leave absent** in this production pilot. Scoped configuration takes precedence even if this global flag is mistakenly set. |
| NODEHUB_COMMUNITY_REVIEW_TENANT_ID | Exact review allowlist: production config contains only the parent-verified CCV tenant `acct_0a61587b405e4210b9fce96dbf3b498b`. No code-hardcoded identity. Empty, malformed, padded or multi-tenant values disable review and cannot fall back to global access. |
| NODEHUB_COMMUNITY_DEFAULT_TENANT_ID | Production config names the same verified tenant for logical default inclusion of all enrolled ULOs. This policy default does not grant review access or execute planning. |
| COMMUNITY_BACKGROUND_ACCEPTED / COMMUNITY_DELIVERY_ACCEPTED | Both false in reviewed source; flags, QA approval, billing changes or upgraded hosting cannot activate them. |

1. Record the verified account/tenant, owner subject and lower-case wallet in a
   private operator record. Match persisted account and organization owner
   membership to the authenticated session. Branding/name/email or historical
   CCV messages alone cannot establish the mapping. Confirm the exact configured
   ID still matches that persisted owner binding. The new tenant review allowlist supplements,
   and never replaces, organization membership, owner subject/wallet and durable
   session checks. Other tenants and administrators cannot obtain owner review.
2. Read current owner Luna settings/revision and reservations. Under the approved
   Mac cutover, use the existing revision-guarded **Disable Luna** action for that
   account; verify `enabled:false`. Do not delete/reinstall keys, reset budgets or
   alter unrelated account/reward/withdrawal state.
3. Read the applied migration ledger first. Mac already reports 0020–0024 applied;
   do not rerun them, undo schema or restore the database. Apply only any separately
   approved genuinely pending migrations, then release the exact
   combined candidate through the approved production mechanism. Main's existing
   workflow still promotes staging to production, and Actions quota is exhausted
   through November 1: this package does not run/change it, merge, rerun CI or
   authorize a manual bypass. If a production-only mechanism is selected, its
   exact actions remain owned by the separately authorized Mac release task.
4. First recheck the initial audience GET under the existing CPU stop gate,
   then continue owner configuration/review only if that gate permits. Measure
   first/middle/final pages, exact totals and only four eligibility checks where
   available; preserve the actual production corpus rather than shrinking it.
   With Luna still disabled and the CPU gate passing, import/review the complete
   private sources and use free deterministic previews. Publication remains
   pending explicit owner decisions; publish only actually approved guidance and record
   active/shared snapshot IDs, source digests, actor and reconciliation decisions.
   Check source completeness and immutable recovery. Preserve full originals;
   raw download expiry is expected, while retained native pages/sections and
   publication rollback must remain readable. No production inference is needed
   to review, preview or publish text.
5. **Remain disabled for the no-charge owner evaluation.** Later reply-generation
   reenablement requires its separate bounded inference authority, existing
   provider/privacy/budget consent and current complete publication. The existing
   Enable action verifies the current key/model access and keeps cumulative
   reservations; do not use Save Key/Enable merely to test text processing. No new
   key, larger budget, live send or OCR approval follows from this release.

The global community review flag remains off, while the configured exact tenant
now has owner-only Community Manager review access. Its authenticated session
reports `communityAvailable:true`; navigation, Settings link and Messages unread
review alert follow that server decision. The owner can inspect controls, prepare
manual previews and approve/reject for QA. Planning and transport remain disabled.
Wrong tenants get no UI controls and 403 `COMMUNITY_REVIEW_UNAVAILABLE` from direct
review APIs; administrators get 403 `COMMUNITY_OWNER_REQUIRED`. Missing scope
with global review off, or any malformed scoped value, gives 503
`COMMUNITY_STORAGE_UNAVAILABLE`; revoked sessions give 401. Current private guidance still requires the owner's explicit
review/publication; this release does not publish it automatically.

Shared manual/support contact tracking uses the same configured tenant scope;
unrelated tenants' existing messaging is not enrolled or intercepted. Any future
planning/delivery activation still requires separate bounded authority and source
gate review. An owner's QA approval does not create that authority.

## Observe actual Free CPU and stop safely

Before cutover, capture normal existing-main owner CPU/errors as a baseline.
After an authorized release, use Workers & Pages → **nodehub** → Observability
and Metrics. Verify logs actually exist for the production deployment: the repo
contains observability configuration, but that alone does not prove deployed
logging. If missing, pause CPU sign-off and review an observation path without
silently changing logging, plan, limits or adding a paid service.

For ordinary sequential owner session, knowledge status, guide upload/step/page
review, free preview and publication requests, retain UTC time, method/path,
request ID, exact deployment version, reported CPU time, separate wall time,
status and invocation outcome. Separate first/cold observations where known from
subsequent warm actions; absence of a cold marker is unknown, not a warm pass.
Do not generate paid replies or synthetic load to fill a histogram. Warm local
review/config often fits; cold/imports and mocked reply paths exceeded 10ms.
No successful HTTP response or local timing substitutes for reported CPU.
Check `exceededCpu`/Exceeded CPU Time Limits and Error 1102 immediately.
[CPU limits/observation](https://developers.cloudflare.com/workers/platform/limits/),
[Workers Logs dashboard](https://developers.cloudflare.com/workers/observability/logs/workers-logs/).
Keep only metadata in the release record, no credentials, message/source bodies
or private wallet/tenant mapping in public PR logs.

On 1102 or a lost response, stop UI processing/retries and record the existing
operation's idempotency key, input/file digest and identifiers privately. Inspect
actual durable state before assuming nothing happened:

- **Knowledge/publication:** inspect current revision, active/history IDs and
  source refs through authenticated owner status. A committed publication with a
  lost response is not a second publication; reuse exact command/key/inputs.
  Resolve stale revisions deliberately, without inventing a new duplicate key.
- **Guide:** inspect same job ID, file digest, revision, completed pages and lease/
  pending phase via owner guide status. Partial uploads can resume only with the
  original key and identical file/name/mime. Do not run another step while its
  45-second lease is live. After expiry, use existing guarded recovery; a
  dispatched/uncertain attempt needs explicit review, not automatic refund/retry.
- **Support run:** read metadata for the same tenant/scope/key in `support_runs`,
  then approved recovery inspection. The run API refuses while Luna is disabled;
  do not reenable it merely to inspect state. If run lookup is separately allowed,
  `RUN_IN_PROGRESS` retains its reservation; expiry
  after the five-minute lease recovers to `SUPPORT_RUN_INTERRUPTED` with delivery
  prohibited. Run lookup can write this lease recovery, so it belongs to the
  approved recovery phase. Replaying that key cannot make another model call;
  a new key would be a new reservation/call and needs separate authority.
- **Outbox/community:** inspect existing states and reservations. `dispatching`
  or `unconfirmed` is a duplicate barrier and readback-only condition; never
  POST again or clear the ledger to retry. Community cannot dispatch under this
  release's false source gates. Existing unrelated manual-message state must be
  preserved, not treated as unused because this feature was disabled.

Stop the pilot on any resource-limit failure, lost source/recovery, unauthorized
access or unexpected provider call/send. Repeated actual CPU near/above 10ms,
a sustained p95 approaching 8ms, growing guides/history/concurrency, or approaching
Free usage quotas triggers review of optimization versus Paid. It **cannot**
automatically upgrade, increase CPU/quotas, reset reservations or activate any
feature. Any paid change still requires an explicit later decision.

Prefer feature pause/disable and recovery of the last reviewed publication while
preserving D1. If code rollback is separately authorized, use the recorded prior
**Cloudflare Worker version ID**, not a Git SHA as a deployment ID. Worker rollback
does not restore the application's D1 rows or reservations. Keep Luna disabled
when considering old main/static-CCV code; the observed old-main/new-schema read
compatibility is not a write/paid/tenant-policy rollback guarantee. Do not drop
0020–0024 or restore the whole database automatically. Any database restore
requires its own approved recovery point and reconciliation of every subsequent
reservation/uncertain send and unrelated transaction.
[Cloudflare version rollback constraints](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/).
