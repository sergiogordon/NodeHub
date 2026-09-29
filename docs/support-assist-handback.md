# Native ULO reply assistance: review notes

## Failure modes checked before implementation

- **Identity and role:** a forged tenant, UNO, ULO, license, lease, conversation, or sender identity must not enter a run. A run lookup must repeat authorization. A client body must not replace the authenticated session.
- **Stale results:** an older message watermark, a reply already sent by Serg, a different conversation, or a late model result must not become a sendable draft or overwrite typed text. Repeated idempotency keys must refer to one durable run.
- **Secrets and claims:** messages containing credential values or requests for credentials must be withheld. Missing ULO email, ULO share, and withdrawal facts must stay unknown. The model may cite only supplied sources and may publish only verified destinations.
- **Policy and availability:** current CCV tenant policy must take precedence over the extension reference. A missing model key, model refusal or timeout, optional Jev outage, and truncated history must produce distinct states or review reasons. A safe draft can remain editable when Jev is unavailable.
- **Delivery:** a draft, approval, copy, provider send, and verified readback are separate events. A copy-only or historical run must not authorize NodeHub sending. An uncertain send must not trigger an automatic retry.

## Repeatable evidence

- `node scripts/support-assist-scenarios.mjs` produces [the synthetic case record](support-assist-scenarios.md): greeting, follow-up, low rewards, withdrawal, historical lease, unavailable judge/model, copy-only, and already-answered cases. These are fixtures, not a live-model quality measure.
- Focused support, messaging, BFF, and D1 migration checks passed: 189 checks after updating the storage read count. A real SQLite probe confirmed a single claimed run under concurrent requests and a cross-instance update read.
- Browser inspection of the local fixture composer at 375, 768, 1280, and 1440 pixels found no horizontal overflow. At 375 pixels the draft, review reason, disabled send action, and copy action remained readable. The current fixture produced a contextual offline reply and confirmed a successful copy.
- `npm run lint` and `npm run typecheck` passed. `npm run verify` ran 1,098 tests; 1,087 passed and 11 failed in existing Windows paths: esbuild `/C:/` resolution in four render/client suites, encrypted file path validators, a production encrypted-storage test, and a temporary-directory permission error in the D1 license-pass suite. The support-run and real SQLite migration checks passed. The full gate is therefore not green on this host.

## Representative wording change

Synthetic offline case before the new run path (legacy generic fallback):

> Thanks for the note. I’m reviewing the provider-reported account and conversation context. Please share the specific status or period you want me to check; I won’t change account or lease settings from a message alone.

Synthetic offline case after the new run path:

> I understand the node went offline after the router restart. Please check that the Unetwork app is connected, the license remains bound, and background operation is allowed. If it still shows offline, email support@unetwork.io from your registered account address and include verified license ID fixture-license-1 with a screenshot of the current status. Regards, Serg

The after text comes from a local synthetic provider for interface and policy checks. Live Luna wording remains unmeasured.

## Release boundary

- Production assistance stays off until `SUPPORT_ASSIST_ENABLED=1` and `SUPPORT_ASSIST_TENANT_ID` select the authenticated CCV tenant. `OPENAI_API_KEY` must be supplied as a server secret. No local key or listed repository secret was present, so live Luna acceptance is pending.
- Apply `migrations/0015_support_runs.sql` through the normal D1 migration process before enabling the feature. This PR does not apply it remotely.
- No approved historical conversation/reply examples were supplied; example retrieval is disabled and the proposed approval-rate gate is **unmeasured**.
- The supplied short claim and guide links remain unpublished because their destinations were not verified. The published `https://manage.unetwork.io` address resolved to the Unetwork site during review; the flow behind login was not independently exercised.
- Human review and the existing exact-message confirmation/readback gates remain required. This PR does not send automatically, merge, or deploy.
