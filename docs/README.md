# NodeHub documentation

Start with the [root README](../README.md) for what NodeHub is and how to run it, then the [code tour](walkthrough.md) for a guided read of the source.

## Architecture

[`architecture/`](architecture/) describes how the system is built and how it got here.

- [Vercel runtime](architecture/vercel-runtime.md): the Next.js app, API Functions, cron and queue consumer on Vercel and Turso.
- [Vercel front door](architecture/vercel-front-door.md): how the hostname reaches Vercel and why the frozen Worker origin sits behind its own host.
- [Next.js migration](architecture/nextjs-migration.md): how the Vite client moved behind the App Router, including Partial Prerendering and the CSP nonce.
- [Vercel backend migration](architecture/vercel-backend-migration.md): the plan and the cutover record.
- [Cloudflare migration](architecture/cloudflare-migration.md): the frozen Worker and D1 rollback and the hostname cutover order.
- [Multi-tenant foundation](architecture/multi-tenant-saas.md) and [storage re-keying](architecture/storage-rekey.md).
- [NodeHub agent](architecture/eve-agent.md) and its [original plan](architecture/eve-agent-plan.md); [reply drafting on AI Gateway](architecture/drafts-on-gateway.md).
- [Backend requirements](architecture/backend-requirements.md), [Unetwork API map](architecture/unetwork-api-map.md) and [API gap analysis](architecture/api-gap-analysis.md).

## Features

[`features/`](features/) has one folder per product area. Each holds the design notes, rollout plans and review records for that area.

- [`license-pass/`](features/license-pass/): the embeddable dispenser, wallet inventory, bulk create and revoke, reissue, rollout controls.
- [`messages/`](features/messages/): reviewed single-thread messaging, drafting, triage coverage.
- [`luna-support/`](features/luna-support/): the support assistant, its knowledge packs and releases.
- [`community-manager/`](features/community-manager/): community broadcasts and delivery recovery.
- [`stale-leases/`](features/stale-leases/): stale-lease reports and the approved revoke flow.
- [`rewards/`](features/rewards/): daily earning licenses, reward review, the operator console audit.
- [`billing-and-settings/`](features/billing-and-settings/): tiers and Stripe billing, settings, sign-in loading.

## Security

[`security/`](security/): the [OWASP Top 10 (2025) audit](security/owasp-top-10-2025-audit.md), the [License Pass security review](security/license-pass-security-review.md), [remember this device](security/remember-device.md) and [sign-in timeout recovery](security/sign-in-timeout-recovery.md).

## Operations

[`operations/`](operations/): [production release status](operations/production-release.md), the [nightly auto-fix lane](operations/nightly-autofix.md), [code review automation](operations/code-review.md), the [automation HMAC rotation](operations/grok-hmac-rotation.md) and other runbooks. SQL for coordinated schema releases is in [`release-migrations/`](release-migrations/).

## Unetwork API

[Contract notes](unetwork-api/README.md): authentication, license management, messaging, and what each route returns.

## Performance

[License index](performance/license-index.md) and [License Pass latency](performance/license-pass-latency.md).

## Other folders

- [`context72-production/`](context72-production/): per-change release records that a preservation test (`scripts/context72-production-preservation.test.mjs`) reads, so they stay where they are.
- [`investigations/`](investigations/): root-cause write-ups.
- [`archive/`](archive/): the pre-cutover runtime profiles, per-PR review notes, screenshot evidence and early design concepts. Kept for history and not maintained.
