# Owner workflow integration

This candidate starts from deployed beta source
`02eb8d3bf8712ce68b9579482e8112b28ce8f6b9` and incorporates production's
existing in-place private draft capability from
`d3b24176008f818ac3d9ce941873e594bcfbc9a6`.

The production private modules retain the existing production HTTP, cron and
queue handler. Normal support persistence excludes private beta runs, including
known-ID recovery and forged overwrite. Beta keeps its newer account acceptance,
session update pin, read-only transport, public canonical-host gate and disabled scheduler.
The private session-proof module retains production's redacted transport imports
and the beta session update pin. Local tests use the integrated migrations once;
they do not recreate acceptance/testing tables through production-only fixtures.

Workstream ownership is isolated: Messages owns beta migration 0031, Community
0032 if needed, OCR 0033, and email 0034 if needed. Shared BFF, Worker entrypoints,
private RPC boundaries and configuration are combined and reviewed centrally.
Production scheduling stays unchanged. Canonical migration 0028, executor cutover
and legacy retirement remain inactive. Beta finishes paused with no cron or queue
consumers. No provider credentials are copied.

Local fixture/browser checks establish code behavior. Actual recipient eligibility,
provider dispatch and consent are verified separately against the deployed exact
candidate. Email readiness alone does not enable email delivery. Dormant Community
generation/delivery and OCR code do not authorize provider calls or persistent
bindings. New activation requires an exact reviewed scope, current account proof,
and existing canonical budget authority; no automatic refill or failure refund.
