# NodeHub documentation

Start with the root [README](../README.md) for what NodeHub is and how to run it. This index points at the documents that describe how it works today. Anything older lives in [archive](archive/).

## Runtime and architecture

- [Vercel runtime](vercel-runtime.md): how the Next.js app, API Functions, cron and queue consumer run on Vercel and Turso.
- [NodeHub agent](eve-agent.md): the eve agent, its isolation rules, inactive-license reviews and revokes, configuration and release. The original [plan](eve-agent-plan.md) has the later phases.
- [Reply drafting on AI Gateway](drafts-on-gateway.md): which accounts use it, its limits and release.
- [Vercel front door](vercel-front-door.md): how the hostname reaches Vercel and why the Worker origin sits behind its own host.
- [Vercel backend migration](vercel-backend-migration.md): the cutover plan and its record.
- [Cloudflare migration](cloudflare-migration.md): the frozen Worker and D1 rollback, and the hostname cutover order.
- [Next.js migration](nextjs-migration.md): how the Vite client moved behind App Router.
- [Multi-tenant SaaS notes](multi-tenant-saas.md)
- [Storage re-keying](storage-rekey.md)

## Release and operations

- [Production release](production-release.md)
- [Nightly auto-fix lane](nightly-autofix.md)
- [Code review automation](code-review.md)
- [Operations runbooks](operations/)
- [Release migrations](release-migrations/)

## Security

- [OWASP Top 10 (2025) audit](security/owasp-top-10-2025-audit.md)
- [License Pass security review](license-pass-security-review.md)
- [Remember this device](remember-device.md)
- [Sign-in timeout recovery](sign-in-timeout-recovery.md)

## Product areas

- **License Pass:** [validation](license-pass-validation.md), [wallet schema](license-pass-wallet-schema.md), [rollout controls](license-pass-rollout-controls.md), [admin tools](license-pass-admin-tools.md), [operator revoke API](operator-revoke-api.md), [operator reissue](operator-reissue.md).
- **Messages:** [reviewed messaging](reviewed-messaging.md), [two-click messaging](nodehub-two-click-messaging.md), [triage coverage](message-triage-coverage.md).
- **Support assistant (Luna):** [integration](luna-support-integration.md), [knowledge](luna-support-knowledge.md), [self-service](luna-self-service.md), [release readiness](luna-release-readiness.md).
- **Community manager:** [ULO community manager](ulo-community-manager.md).
- **Billing:** [readiness plan](stripe-billing-readiness-plan.md), [readiness QA](stripe-billing-readiness-qa.md).
- **Settings and sign-in:** [settings readiness](settings-readiness.md), [sign-in preloading](sign-in-preloading.md).

## uNetwork API

- [API map](unetwork-api-map.md) and the [contract notes](unetwork-api/README.md).

## Performance

- [License index](performance/license-index.md) and [License Pass latency](performance/license-pass-latency.md).

## Archive

[archive](archive/) holds the pre-cutover [runtime profiles](archive/legacy-runtime-profiles.md), per-PR review notes, screenshot evidence and early design concepts. They are kept for history and are not maintained.
