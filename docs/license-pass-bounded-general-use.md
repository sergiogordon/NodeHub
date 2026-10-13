# Bounded License Pass general-use gate

The one-license cap-one pilot remains a separate source-approved mode. This
document describes the later multi-prospect mode for a reviewed CCV replacement.
It is closed in source today: `LICENSE_PASS_GENERAL_USE_APPROVED` is `false`.
Runtime configuration cannot override that approval.

## Finite profile

`NODEHUB_LICENSE_PASS_GENERAL_USE=1` selects this mode. The operator also pins
`NODEHUB_LICENSE_PASS_GENERAL_PROFILES` to a JSON array of existing widget and
inventory profiles. Each object has exactly these fields:

```json
[
  {
    "tenantId": "acct_<32 lowercase hex characters>",
    "widgetId": "lpw_<32 lowercase hex characters>",
    "licenseIds": ["0x<64 lowercase hex characters>"],
    "hardLimit": 1,
    "expiresAt": "<explicit ISO UTC stop timestamp>",
    "origin": "https://unetwork.crowncapitalventures.us"
  }
]
```

The source rejects unknown fields, malformed JSON, duplicate widgets or license
IDs, foreign origins, expired admission windows, and any profile/config mismatch.
The widget must already exist; the owner must create it and add its pool while
general mode is off. Once selected, a profile limits every pool addition and
every provider write to its pinned IDs. A read before admission also rejects a
pool containing an unpinned or duplicate license.

The code caps each rollout at five widgets, 25 inventory IDs per widget, and 100
inventory IDs total. The operator must also supply
`NODEHUB_LICENSE_PASS_GENERAL_ROLLOUT`, with exactly these two fields:

```json
{"admissionLimit": 50, "expiresAt": "<explicit ISO UTC stop timestamp>"}
```

The admission limit is a selected rollout budget from 1 to 100, and must cover
the sum of the widget lifetime limits. Each profile's stop timestamp must be
within the selected rollout window. **50 admissions and 30 days are possible
initial selections, not defaults or a permanent service lifetime.** The source
requires a finite selected window and budget; it never silently renews either.
Each profile
uses the cap-one terms (45% share, 12 months, 50% minimum uptime, marketplace
off) and the CCV origin above. No database migration is required; the existing
policy hard limit and per-widget admission counter remain authoritative.

## Renewing or changing a rollout

The existing owner License Pass editor exposes **Lifetime hard issuance limit**,
**Stop new requests at (UTC)**, **Save configuration**, and **Pool inventory**.
These settings edit the durable widget. They cannot change the separately pinned
runtime authorization by themselves. While general mode is selected, mismatched
policy changes are refused rather than widening a running rollout.

To renew or expand: stop issuance (`NODEHUB_LICENSE_PASS_ISSUING=0`), deselect
general mode while retaining the existing widget, then use that editor to save
the new explicit stop date and lifetime limit and to add selected eligible
inventory. Keep the hard limit at or above the current admitted count; raising
it grants only the difference. Reconcile the exact saved widget/pool against the
new runtime profile and rollout record before selecting general mode and
resuming issuance. The deployment-wide write freeze must be unfrozen for these
owner preparation writes; frozen requests remain recovery-only.

This flow never resets durable admission counts, reuses issued or uncertain
licenses, rotates the integration token automatically, or changes issued lease
terms. A larger inventory envelope requires a separately reviewed source change.
The cap-one pilot widget and license must stay separate from customer profiles;
retain their pilot pins for the disjointness check and choose fresh inventory
explicitly. No customer license IDs or cap are selected by this code.

## Additional gates

After the successful cap-one issue/replay/email/cadence acceptance, the general
mode still requires a separate reviewed source change that approves
`LICENSE_PASS_GENERAL_USE_APPROVED`. It also requires
`NODEHUB_LICENSE_PASS_ISSUING=1` and `UNETWORK_LIVE_MUTATIONS=1`; the broad
`LICENSE_PASS_WRITE_APPROVED` contract remains false. Cap-one and general-use
vars cannot be active together.

Before setting those runtime vars, the operator must verify the exact production
tenant, widget, eligible license IDs, D1 migration ledger, and provider session
readback. Keep general mode off while creating the widget, token, and pool. The
issued widget token is shown once and is a public browser bearer credential;
the human operator enters it directly in the CCV Preview Secret field. NodeHub
does not send it to the agent or email it to prospects. The CCV email cadence and
its existing OFF/protection pins are not changed by this profile.

When the profile expires, new admissions and provider writes stop. Exact replay
of a previously confirmed request may still read the durable assigned result
while the existing write freeze is active; recovery never admits or issues a
second license.
