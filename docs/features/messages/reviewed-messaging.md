# Reviewed single-thread messaging

Hosted sending is disabled by default. The old loopback-only messaging flags and
the generic mutation registry remain closed. This implementation uses the
observed provider command `messaging_send_message` with `{ leaseId, body }`; the
provider has no observed idempotency contract.

An existing owned conversation is required. Preview stores the exact reviewed
text encrypted in D1, bound to tenant, owner, browser session, lease, recipient,
conversation and the observed transcript. Confirmation rechecks those bindings,
opt-ins, archival/block status and any model draft's current consent and approval.
A durable conditional update claims the dispatch before the single provider POST.
Unique indexes prevent a second attempt for the same observed transcript and
prevent any new send while the thread has an unresolved attempt.

Success requires fresh owner-scoped history containing a new exact-body message
from the owner, with a recent timestamp. A timeout, malformed response, restart
or unavailable readback never permits a transport retry. Read-only refresh can
reconcile a delayed message. Until then the UI preserves the unknown-delivery
warning across reload and blocks sending. Expired previews are removed; resolved
receipts retain the duplicate barrier for 30 days. Unknown dispatches keep their
barrier until verified, with a 2,048-row account cap and 15 previews per minute.

## Release sequence

1. Review and merge this implementation with sending still disabled. Verify the
   normal staging acceptance and production deployment.
2. Dispatch the separate `Messaging schema` workflow on main with the exact
   reviewed main SHA, `operation=inspect`, first staging and then production.
   Review the printed migration inventory and schema. The script refuses any
   pending migration other than `0019_messaging_outbox.sql` and any existing
   conflicting schema object. It does not apply held or unrelated changes.
3. Apply only the reviewed additive migration through that same pinned workflow,
   first staging, then production. Production checks staging's complete schema.
   This operation neither deploys code nor activates sending.
4. In a separate reviewed change, set `NODEHUB_REVIEWED_MESSAGING=1` in the intended
   Worker environment. Normal main deployment must pass staging's signed
   acceptance before production. Activation requires the Cloudflare/D1 profile;
   request config cannot override it. Both unique indexes must match the reviewed
   schema or preview and confirmation fail closed.
5. In the authenticated browser, inspect one suitable conversation, generate and
   edit a draft, approve its exact recipient and text, then use the separate
   Send confirmation. Record actual readback. Synthetic tests do not establish
   live delivery. No customer message is sent without action-time approval.

Rollback removes the environment activation flag. Keep the additive outbox table
and unresolved receipts: deleting them would remove duplicate protection. Use
owner-scoped read-only history to resolve an uncertain delivery; do not erase a
claim and resend to make the warning disappear.
