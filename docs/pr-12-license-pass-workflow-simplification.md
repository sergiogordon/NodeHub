# PR #12 Agent Plan: License Pass Pool Configuration

## Objective

Rebuild License Pass as the UNO control plane for an automated public license dispenser.

The operator should configure which licenses are eligible to be handed out, confirm the lease terms those licenses will use, and publish a dispenser configuration that a website hero/button can call later.

The user-facing public artifact is a **lease code**, never a license ID.

The guiding rule:

> The UNO manages the pool. The public requester never chooses or sees the underlying license.

PR #15 is a prerequisite. The verified provider contract in `docs/provider-lease-code-contract.md` is authoritative for lease creation behavior.

---

## Verified provider contract this PR must respect

From PR #15 discovery:

- Lease-code creation is license-scoped.
- The selected license ID is sent directly to the provider RPC.
- Creation is ordered:
  1. `licenses_save_license_settings`
  2. `licenses_create_license_lease`
  3. authoritative readback through `get_lease_id_by_license`
- The readback returns the lease code and observed lease terms.
- The generated lease exists before any ULO/device claim.
- The generation request has no recipient email, wallet, or device field.
- Lease codes are bearer credentials and must not appear in logs, analytics, URLs, or error text.
- The provider does not expose a verified idempotency/reservation contract.
- Ambiguous create outcomes must be resolved by one readback, not by retrying the create write.

Do not reinterpret or weaken these rules.

---

# Product model

License Pass is not primarily a manual one-time handoff builder.

It is the UNO configuration surface for this future public flow:

`Visitor clicks Request License -> NodeHub chooses one eligible license -> NodeHub creates a provider lease/code for that license -> NodeHub returns only the lease code`

The UNO-facing page therefore owns:

- Which licenses are in the dispenser pool
- Which licenses are excluded and why
- Which lease terms will be applied when a license is issued
- Whether public requests are enabled
- What embed/public endpoint configuration exists
- Operational pool health

It does **not** ask the UNO to manually pick a specific license for every public requester.

---

# Scope

## 1. Replace manual-pass language with pool language

Update user-facing concepts:

- `License Pass` remains the feature name.
- `Pass-ready` becomes `Available for pool` where the operator is configuring inventory.
- `Selected` means `Included in pool` when editing the dispenser pool.
- `Prepare pass` is removed from the primary workflow.
- `Pass label` becomes a dispenser/public experience label only if that value is actually needed by the public configuration.
- `Delivery format` should mean how the public request experience is exposed, not how a preselected license is delivered.

Avoid using `draft`, `handoff`, or `distribution` for the core public dispenser model.

---

## 2. Build a clear pool configuration workflow

The page should be structured around three operator tasks:

### A. Pool inventory

Show the licenses that can safely participate in automated allocation.

Default view:

- Available for pool
- In pool
- Needs review / unavailable

Eligibility remains fail-closed. A license cannot be placed into the pool when the freshest trustworthy state says it is:

- leased
- bound/assigned
- awaiting claim / existing generated lease
- flagged
- in transit
- unknown/unverified

Do not treat missing provider fields as availability.

### B. Lease terms

Show the exact terms that will be applied when NodeHub issues a lease code:

- ULO share
- Duration
- Minimum uptime
- Marketplace visibility/default-setting behavior

The provider flow writes per-license settings immediately before lease creation. The UI must make that clear without exposing RPC details.

If the product chooses one global dispenser term set, make it explicit that these terms will be written to the selected license immediately before issuing its code.

Do not imply existing active leases can be rewritten.

### C. Public dispenser configuration

Configure the request experience that will eventually be placed on a UNO website.

Expected concepts:

- Dispenser name/label
- Enabled/disabled state
- Hosted request URL and/or embed integration when implemented in PR #13
- Optional allowed-origin configuration for embeds
- Pool size and current availability

Do not generate fake public URLs or embed snippets in this PR unless the actual public route from PR #13 exists on the branch.

---

## 3. Make pool membership explicit and durable

Pool membership must be NodeHub-owned configuration, separate from provider lease state.

Requirements:

- Persist the set/rules in D1 or the existing tenant configuration layer.
- Scope it to the authenticated UNO/account/tenant.
- Never infer pool membership merely because a license is currently unleased.
- Removing a license from the pool must not mutate the provider lease by itself.
- A license whose provider state changes must automatically become non-allocatable even if it remains configured in the pool.
- The UI should distinguish `Configured in pool` from `Currently allocatable`.

This distinction matters because availability can change after configuration.

---

## 4. Support explicit pool strategies

Prefer a simple initial model:

- Include selected eligible licenses in this dispenser pool.

If the current product architecture benefits from a rule-based pool, it may additionally support an `all currently eligible licenses` mode, but only if the semantics are unambiguous and tested.

Do not create hidden automatic membership rules.

The operator must always be able to understand which licenses can be issued by the dispenser.

---

## 5. Redesign inventory rows for pool management

Primary row information:

- Alias + masked ID for the UNO only
- Pool membership
- Current eligibility
- Assignment/lease state
- Optional short reason when unavailable

Do not put license IDs into any public preview or public configuration object.

For eligible rows, keep the presentation compact.

For unavailable rows, explain exactly why they cannot currently be allocated.

---

## 6. Reuse Licenses inventory and live state

License Pass must reuse the complete account inventory and shared live fleet/provider state already established by the Licenses work.

Do not trigger a separate full-account scan solely because the operator opens License Pass.

Pool configuration should remain responsive with thousands of licenses.

Use the same virtualization/windowing patterns already established on Licenses where applicable.

---

## 7. Replace old handoff behavior

The Licenses -> License Pass handoff can still be useful as an admin shortcut:

- select licenses in Licenses
- choose `Add to License Pass pool`
- arrive at License Pass with those licenses preselected for pool configuration

But this is an **admin configuration shortcut**, not the public issuing model.

Requirements:

- preserve account/session scoping
- revalidate handed-off IDs
- clearly identify any row that is no longer eligible
- allow one-click removal
- never issue a lease code merely because the UNO navigated here

---

## 8. Remove obsolete local-draft UX

Delete or retire UI whose purpose was to create a browser-only pass draft:

- `Prepare local draft`
- local draft success callout
- local draft staleness based on label/format
- selected-license pass artifact pretending to be the eventual public result
- large `Publishing unavailable` section based on the former unknown provider contract

PR #15 has now verified a narrow internal issuing adapter. The product should move toward the actual dispenser architecture instead of preserving the old placeholder model.

---

## 9. Keep lease-code secrets out of this page

This admin configuration page should not normally display generated lease codes.

Codes are created only in response to an actual issuance/request flow.

If later admin diagnostics expose a code, that must be a separate trusted/restricted flow with explicit security review.

No code may appear in:

- DOM attributes unrelated to the response display
- query strings
- analytics
- logs
- error messages
- client persistence

---

# Accessibility and responsive behavior

Verify:

- pool membership controls have meaningful accessible names
- eligibility is not communicated by color alone
- bulk add/remove operations announce their result
- keyboard selection remains usable with virtualization
- focus remains stable when eligibility changes
- mobile supports pool review without horizontal table dependence
- 200% zoom works
- dark/light/custom accent contrast remains acceptable

---

# Edge states

Test at minimum:

1. No pool configured
2. Pool with one eligible license
3. Pool with thousands of eligible licenses
4. Configured pool member becomes leased externally
5. Configured pool member becomes bound
6. Configured pool member becomes flagged
7. Configured pool member receives an existing generated lease/code
8. Inventory building
9. Inventory unavailable with prior pool config present
10. Live overlay unavailable
11. Foreign-account handoff
12. Handoff with stale/ineligible rows
13. Missing provider terms
14. Partial provider terms
15. Account switch/sign-out
16. Mobile
17. Keyboard-only

---

# Implementation order

1. Read `docs/provider-lease-code-contract.md` completely.
2. Remove obsolete local-draft concepts.
3. Define durable account-scoped pool configuration model.
4. Build pool inventory UI.
5. Add provider-term configuration/summary.
6. Rework Licenses handoff into `add to pool` semantics.
7. Add large-account virtualization/reuse.
8. Add public-dispenser configuration shell for PR #13.
9. Accessibility/responsive pass.
10. Regression tests.

---

# Likely files

- `src/components/dispenser-workspace.tsx`
- `src/lib/license-pass.ts`
- `src/App.tsx`
- D1/schema or tenant-config modules for pool membership
- shared inventory/fleet resources
- `src/index.css`
- tests
- `docs/provider-lease-code-contract.md`

---

# Non-goals

PR #12 does not expose a public unauthenticated request endpoint.

Do not yet:

- return a lease code to a public visitor
- create leases from the admin configuration screen
- implement claim/bind detection
- invent code expiration
- invent provider idempotency
- expose license IDs publicly

Those belong to PR #13/#14.

---

# Acceptance criteria

PR #12 is complete when:

- License Pass clearly functions as the UNO's dispenser-pool configuration page.
- Pool membership is durable and account scoped.
- Pool membership and current allocatability are visibly distinct.
- Ineligible licenses cannot be accidentally treated as allocatable.
- Provider lease terms are represented accurately.
- Old browser-only pass-draft UX is gone.
- No lease code is generated from normal admin configuration interactions.
- The page is ready for PR #13 to attach the actual public `Request License` issuance flow.
