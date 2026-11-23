# Combined Luna knowledge and Community Manager review

This is an isolated local integration of PR60 `b89d7e5d25e59c451bda7a25915b5dca220c97da`
and PR61 `1ddec4e2eb00cdcf2ad457695cdc24847df88c8b`, based on main
`072d17efa426de2de72962aceab39f2e162be71c`. The two-parent merge keeps the
original feature histories. Original branches, PR59, main and remote deployments
were not modified. Local branch: `codex/luna-community-integration-20261007`.
This supersedes the earlier PR61 statement that real BFF knowledge binding awaits
PR60. It is not release acceptance or permission to send.

## Integration and threat model

The authenticated BFF supplies the actual encrypted tenant knowledge service and
bounded retrieval function to Community Manager, including when paid support is
disabled. It pins immutable publication IDs. Neutral fixed message categories do
not copy private knowledge prose or invent reward promises. Draft edits are not
publications. Other owners retain their own private policies and settings.

Protected assets include private sources, encrypted knowledge/guide/history
records, recipient contact state, review jobs, sessions, budgets and outbox
receipts. Actors include anonymous callers, non-owner members, other tenants'
owners, recipients sending new messages/STOP, mistaken operators, and concurrent
or interrupted Workers. Provider data, files/text, model output and browser IDs
remain untrusted. Authorization relies on server tenant/owner mapping, encrypted
D1 records with row identity as AAD, reviewed evidence and atomic D1 claims.

Production keeps `SUPPORT_KNOWLEDGE_TEXT_ONLY=1`; binary providers are not
initialized or dispatched. Shared text/import routes inspect bounded metadata to
identify supported text commands. The dedicated disabled quick processor rejects
before reading JSON. Community background planning and delivery remain disabled
by source constants. Environment flags, QA approvals and browser commands cannot
activate them. Future delivery tests use finite synthetic internal activations
and intercepted transport, never real sessions or customer messages.

## Reproduced findings and fixes

| Finding before correction | Impact under current gates | Correction and evidence |
| --- | --- | --- |
| Knowledge archived after its final service check but before community approval/final dispatch CAS. | Stale QA approval; stale synthetic future delivery. High consequence if delivery were enabled later. | Ephemeral checked aggregate revision is bound in the same atomic SQL as policy/contact/session guards. Real encrypted SQLite/workerd regressions block late archive, publish and rollback with zero POSTs. |
| Support confirmation did not revalidate an approved run's publication. | A human could send an approved draft based on subsequently archived knowledge through the separately accepted support transport. | Authorization checks immutable publication IDs; durable confirmation fences the checked revision after contact callbacks. Actual BFF tests cover archive, publish and rollback after approval. |
| Cross-isolate logout after contact persistence bypassed a cached session check and allowed a support POST. | Blocking authorization race in initial combined candidate `005f29b`; one mocked send occurred before the eventual 401. | All BFF hosted confirmations now bind the durable active session/account, subject, wallet and expiry in their final outbox SQL, together with optional knowledge evidence. Support and ordinary manual probes reject revocation, suspension, identity changes and short TTL before POST. |
| Disabled quick extraction consumed malformed JSON before its disabled gate. | Bounded unnecessary body work and inconsistent 400 response; no extraction occurred. | Text-only `/process` rejects before iteration. Body-read spies prove zero reads/provider calls. |
| PR60 release inventory expected community migrations already applied for the combined candidate. | Legitimate pre-0020 inventory would be rejected. | Combined inventory includes additive 0020–0024 and rejects unknown, duplicate, missing baseline and out-of-order inventories; no apply path. |

The knowledge proof is transient, not a publication version, browser parameter or
persisted permission. Earlier draft edits do not invalidate a pinned publication;
a write during the final guard window conservatively rejects the operation.
`IS NULL` fences an absent aggregate against a concurrent first publication.
Missing schema/malformed proof prevents dispatch. Older Luna runs without knowledge
provenance must be regenerated. Pre-dispatch failures retain conservative budget
and contact protections rather than refunding uncertain reservations.

## Executable coverage

| Failure or misuse | Local evidence |
| --- | --- |
| Forged tenant/recipient, owner changes, guessed jobs, cross-tenant images/history/source isolation, row replay/tamper | Community and knowledge BFF/service, guide/storage suites; independent boundary probes. |
| Real BFF dependency with support disabled; private prose absent from community output | `broadcast-community-bff.test.mjs` publication/archive integration case. |
| Malicious instructions, fabricated provenance, conflicting claims, unreviewed/incomplete publication | Knowledge, guides, support claim-grounding and provider suites. Community output stays closed neutral templates. |
| Archive/publish/rollback races; independent draft edits | `community-knowledge-integration.test.mjs`, support BFF confirmation and `broadcast-community-workerd.test.mjs`. |
| Foreign origin/session, malformed bodies, disabled extraction before body/provider work | Body-read probes in `community-knowledge-boundaries.test.mjs`; existing BFF suites. |
| Partial migration prefixes; missing final reservation table | Prefixes 19–24 boundary tests; missing migration 24 integration test. Legacy session reads stay available. |
| Concurrent planner/delivery claims, leases, restart, lost response and unknown outcomes | Planner, delivery, durable messaging/outbox and workerd suites. One POST attempt; uncertain sends only read back. |
| STOP/mute, support/manual collisions, new inbound, replacement lease/recipient, stale input | Community policy/delivery, support and durable messaging suites. Shared contact records serialize activity; STOP is sticky. |
| IANA timezone/DST, quiet hours, cadence, first/second nonresponse and open issues | Community policy tests. Configurable defaults: 7 days before one useful follow-up, then a 30-day pause. |
| Concurrent tenant/project/platform quotas, failure/replay reservation retention | Mock-only Google OCR, support budget, community planner and finite activation tests. |
| Large/malformed files and extraction interruption | Bounded parser/guide and real workerd suites. Binary imports remain disabled in deployment configuration. |
| Backup/restore and uncertain reservations | Isolated SQLite recovery suite. Remote export/restore capacity remains unverified. |
| Owner access, unread review alerts, responsive UI, navigation and accessibility | Community browser checks at 375/768/1280/1440; Luna UI with authenticated BFF/synthetic adapters. |

Independent GPT 6.1 Sol HIGH review uses separate synthetic reproductions and
source inspection. Initial exact-head review of `005f29b` found the additional
durable logout race, so that intermediate commit was not security-cleared. Final
counts and the corrected exact SHA are recorded in the handoff. This
is supporting evidence, not a claim the system is exploit-proof.

## Verification and remaining limits

Local verification covers lint, typecheck/build, application/script tests,
contract audit, secret scan and client artifact audit. Public upstream bundle
audit/canaries are excluded from this task's no-production-probing scope and must
not be reported as passed for this exact candidate. Worker bundling is staging
`--dry-run` only. No paid CI, Actions rerun, deployment or migration was performed.

Review and dispatch linearize at their D1 statements. Later archive, mute or
logout cannot recall an already dispatched request. The provider has no observed
atomic message-history precondition: inbound activity can change after the final
external read and before POST. This external window requires staging freshness
and acceptance before live activation. The local knowledge race is closed because
the checked aggregate and final guard share D1.

Local workerd establishes runtime/SQL behavior, not the Free Worker 10ms CPU or
production memory budget. Authorized staging must measure encrypted status,
discovery/review and storage limits. Target schema inventory, protected export/key
custody, write-freeze/restore rehearsal, verified owner mapping, reviewed private
publication and a coordinated exact-SHA release remain required.

QA rollout, background planning and outreach have separate acceptance gates.
Outreach additionally requires explicit finite recipients/categories/messages and
verified transport/outbox behavior. Default-enabled settings for the designated
owner's enrolled ULOs do not authorize unbounded dispatch. Binary extraction and
richer paid inference require separate future capacity/provider/consent/budget
acceptance. No merge, remote changes, new credentials, production recurring job,
customer outreach or paid provider call was performed.

## Local verification record

- Corrected-candidate offline verify exited 0: **1,442 application tests and 131
  script tests**, zero failures/skips; lint, typecheck/build, contract audit,
  secret scan and client artifact audit passed. Log:
  `/tmp/nodehub-combined-verify-release-candidate.log`. Public upstream audits were excluded.
- Community browser: **46 checks**, four widths, zero browser errors or sends.
  [Report](../archive/luna-community-evidence/community-report.json).
- Production text-only browser: **3 workflows**, four widths, complete **58,292
  byte Markdown guide / 10 reviewed blocks**, zero extraction/model calls.
  [Report](../archive/luna-community-evidence/text-only-report.json),
  [375px](../archive/luna-community-evidence/knowledge-375.png),
  [1440px](../archive/luna-community-evidence/knowledge-1440.png).
- Existing optional binary-profile browser: 8 workflows, four widths, all
  provider adapters synthetic. This does not enable binary processing.
- Independent initial follow-up review passed 88 cases, then exact-head review
  found the additional logout race (88 pass / 1 fail). After correction, **21/21
  actual BFF contact-race probes** and the updated **real workerd outbox fence**
  pass; the combined reviewer/targeted rerun is **107/107**. Final exact-head
  confirmation follows in the handoff. Evidence under
  `/tmp/nodehub-adversarial-review/`; intermediate `005f29b` is superseded.
- Actual old main `072d17e` handler read new-schema (through 0024) sessions and
  Luna settings, then the combined handler retained its encrypted publication;
  zero model calls. `/tmp/nodehub-old-new-compat.log`. This is read compatibility,
  not authorization to run old support delivery against new private policies.
- Corrected staging Worker dry-run exited 0: **4,888.65 KiB / 1,139.04 KiB gzip**.
  This includes the optional parser dependencies and does not establish hosted
  CPU/cold-start capacity. `/tmp/nodehub-combined-dry-run-final.log`.

An optional non-blocking diagnostic inconsistency remains: missing knowledge
tables in the Node SQLite shim can surface `ERR_SQLITE_ERROR` with no SQL or
private data. Dispatch stays rejected and no provider POST occurs. Production
D1 error normalization and runtime capacity need staging evidence.
