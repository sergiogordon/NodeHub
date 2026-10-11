# Community Manager finite control handoff

The follow-up [scoped production executor implementation](community-production-executor-handoff.md)
now supplies the production authority/dispatch wiring described below. This file
records the earlier disabled-preparation package; follow-up runtime flags remain off.

Base: e6b7e0d941615d117a29a92d436b12342c62bcc8 (combined beta, preserved).

The owner can review/approve recipient messages, then open **Activation** to select
up to 25 approved jobs, prepare a finite disabled scope with daily/total caps of
1–25 and an expiry within 24 hours, refresh status, or pause it. The scope is
stored in the existing encrypted tenant/owner-bound activation record. No schema
or migration changes are needed. POST preparation always writes `enabled:false`.
An activation record alone never appears as connected or deliverable.

`GET /api/licenses/messaging/broadcast/community/activation` returns the revision,
empty/prepared/paused/expired state, a bounded scope, `executorConnected:false`,
`liveDispatchEnabled:false`, and `COMMUNITY_EXECUTOR_NOT_CONNECTED`. A legacy
internally enabled record is labeled `executor_authority_unverified`.

`POST` accepts exactly one of:

- `{action:"prepare",revision,jobIds,startsAt,expiresAt,dailyLimit,cumulativeLimit}`.
  Times are integer milliseconds. Jobs must belong to the authenticated owner
  tenant and be approved. Recipient hashes/categories are derived server-side.
- `{action:"pause",revision}`. CAS disables the record and marks it paused.

The existing same-origin/CSRF, live-mode, owner-role, exact review-tenant access,
session and bounded JSON boundaries apply. CAS rejects stale/concurrent updates.
Final read/session checks precede persistence and the BFF checks again before
returning. Preparation is **not** a durable session-fenced authority write: a
session revoked during encryption/SQL might leave a disabled record while the
response fails. It cannot grant executor authority. Future activation must add
its own durable current-session and job/policy/evidence fences.

## Executor handoff still required

This package intentionally leaves `COMMUNITY_DELIVERY_ACCEPTED` and
`COMMUNITY_BACKGROUND_ACCEPTED` false and all runtime flags untouched. Beta uses
`betaReadOnlyFetch`; `assertBetaSafety` still requires live messaging, reviewed
messaging and community background off. `OwnerCommunityApi` remains generation
only. No direct beta provider send or scheduler is added.

Only release owner thread 01a12663-4b2a-7200-a689-2a9ffc6fa0d8 may coordinate a
separately reviewed production executor package. That package must establish an
exact tenant/owner executor, exclusive production scheduling (beta excluded),
source/runtime acceptance, an authenticated finite authority transition, and
fresh job review/body/recipient/category/policy/knowledge/session checks. It must
use the existing atomic caps, shared contact barrier and durable single-thread
outbox; uncertain delivery permits receipt readback only. Pausing or expiry must
prevent new POSTs while preserving safe uncertain receipt reconciliation.
There is no HTTP `activate`, `dispatch`, or send action in this package.

Real acceptance remains owner-only, after that executor package is approved:
select a naturally eligible record and exact reviewed copy, use the smallest
finite cap/window, then verify one durable outbox receipt and shared contact
cooldown, duplicate no-send behavior, pause and expiry. Preserve Mon/Wed/Fri UTC,
quiet 22:00–08:00, seven-day unanswered followup and thirty-day second pause,
STOP/mute and support holds. Sunday 2026-10-11 excludes recipients naturally;
next global window is Monday 2026-10-12 08:00 UTC. Re-evaluate then; this is not a
claim that any live record will be eligible. No eligibility or schedule bypass,
customer messages, campaign writes or paid calls were performed here.

## Evidence

Focused tests cover authenticated HTTP preparation/restart/expiry/pause,
CSRF/injection/unapproved jobs/finite limits/logout, exact owner/tenant/admin
access, source/runtime-off truthfulness, parser phantom-authority rejection,
revocation before save, disabled accepted-executor suppression, legacy status,
and existing uncertain outbox/race/idempotency protections.

Native Chrome local synthetic flow: preview → QA approve → disabled preparation
→ paused. Screenshots and report under `artifacts/community-activation`, light
and dark at 375/768/1280/1440; no horizontal overflow. Updated reusable browser
check script includes the same synthetic activation flow. All provider data is
synthetic and no dispatch transport is installed in that browser fixture.
