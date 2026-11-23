# Sign-in timeout investigation

Production telemetry on October 24, 2026 showed `/api/session` and
`/api/auth/challenge` being canceled after approximately 15 seconds. Successful
challenge and verification requests on the same day took 614 ms and 1,364 ms
respectively. Cancellations were present before the workspace-preloading release
as well as after it. The failing challenge never reached wallet verification.
Only paths, durations, response status, outcome and Worker version were inspected;
cookies and authentication payloads were not retrieved.

The BFF previously made every API request wait for the complete dashboard storage
registry to hydrate, then join its shared flush queue. Authentication therefore
depended on earnings history, fleet jobs, assistance data and message scans even
when issuing a fresh challenge or checking an anonymous session. The Worker also
did not retain the foreground operation with `waitUntil`, although hydration and
flush promises are shared across requests. A browser disconnect could abandon
work that a later request still awaited.

Session checks and authentication now hydrate and flush just the existing tenant,
session and audit adapters. Tenant writes still precede session writes, session
publication guards still run after commit, and failures still fail closed. Billing
refresh and the initial sign-in commit use this same boundary. Explicit auth
commands also avoid the unrelated demo-session conflict check, which could attempt
provider refresh before issuing a new challenge.

The Worker retains the full API operation with `waitUntil`, while continuing to
await that operation before responding. This protects shared work on disconnect;
it does not publish a cookie before its durable write completes. The existing
15-second browser deadline and upstream wallet-identity checks are preserved.

Regression coverage stalls the earnings-history hydration indefinitely and checks
that a session read and durably committed challenge still complete. Runtime tests
verify lifetime registration before the storage wait, delayed publication until
commit, and observed background failures with an opaque HTTP 500 response. Existing
Worker route tests cover challenge, signature verification, session readback,
cross-isolate persistence and logout. Local Workerd acceptance remains synthetic;
production smoke checks alone do not prove a user completed wallet sign-in.
