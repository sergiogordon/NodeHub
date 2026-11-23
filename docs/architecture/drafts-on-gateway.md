# Reply drafting on AI Gateway

"Suggest reply" and the queued ULO drafts can call their model through Vercel AI
Gateway instead of an owner's own OpenAI key. It replaces only the model call:
context building, knowledge retrieval, prompt-injection and claim-grounding
checks, the tone review, run limits, human approval and delivery are the same
code (`server/support-providers/openai-responses.mjs`).

It is off by default and applies only to listed accounts. Any other account
keeps its Luna settings. A listed account never falls back to an OpenAI key.

## Configuration (Vercel, Production, project `nodehub`)

| Name | Value |
| --- | --- |
| `NODEHUB_DRAFTS_GATEWAY_ENABLED` | `1` to turn it on |
| `NODEHUB_DRAFTS_GATEWAY_TENANT_IDS` | Comma-separated `acct_…` ids |
| `NODEHUB_DRAFTS_GATEWAY_MODEL` | Optional. One of `GATEWAY_DRAFT_MODELS` in `server/support-gateway.mjs`; default `openai/gpt-6-luna`. An unknown id turns drafting off |

None is a secret. Requests use the Function's short-lived Vercel OIDC token, so
there is no key to store. The Cloudflare Worker has no such token and cannot
use the gateway.

Listing an account is the owner's consent to send that account's conversation
context to the chosen model. Only Serg's account may be listed until the
consent screen and the legal pages name the gateway and its providers.

## Limits

- Each request asks for zero data retention and is tagged `nodehub-drafts`.
- At most two calls per run, 96,000 request bytes and 2,200 output tokens each.
  At the listed models' prices that is about two cents.
- Each run reserves ten cents as platform funding in `ai_run_reservations`,
  under the account's monthly run limit and the $25 monthly platform ceiling.
  The ledger's `provider` stays `openai-responses`: it names the wire protocol.
- Queued drafts are prepared on a schedule, so they spend without a click, under
  the same limits.
- The gateway's own project budget is separate. The agent's budget is on the
  `nodehub-agent` project and does not cover this project: set one on `nodehub`
  before turning this on.

A suggested reply records the model as its settings revision. Turning the
gateway off, removing the account or changing the model retires it before it can
be approved or sent. A draft already in the ULO queue carries no revision (the
same as with an owner's key): it stays there for a person to approve or reject.
Changing these settings stops new queued drafts, not existing ones.

## Live test, 2026-11-22

Synthetic messages only, about five cents in total. The runs predate the final list-number fix. The transport worked on
both models and every response confirmed zero data retention.

- Before the reply-check fix: no usable draft in 14 runs on either model.
- `anthropic/claude-haiku-5.5`: with reasoning at "low" it used up its output on
  thinking; with reasoning off it added sentences no source states. No usable
  draft in 12 runs after the fix. It stays selectable, not the default.
- `openai/gpt-6-luna`: 2 or 3 usable drafts of 6 per run after the fix (set-up,
  low rewards, uptime sometimes). Withdrawal status and "which SIM should I buy"
  were refused each time and go to a person.

A refused draft leaves the owner to write the reply. No accepted draft was seen with
an unsupported fact. This is a small sample with no account evidence
or owner knowledge.

## Release

1. Merge, let Verify pass on the `main` commit, promote that Vercel deployment.
   Nothing changes yet.
2. Set an AI Gateway budget on `nodehub`, then the variables above.
3. Redeploy and promote. Suggest a reply on a test conversation and check the
   provenance line reads `ai-gateway`.

To turn it off, remove `NODEHUB_DRAFTS_GATEWAY_ENABLED` and redeploy.

Not done here: the Luna settings page and wording, community replies, knowledge
image extraction, and removing the OpenAI path (after the Worker rollback is
retired). Internal names such as the `luna_*` tables and `luna-knowledge-v1` stay:
the latter is part of an encryption key derivation.

## Reply checks

`server/support-claim-grounding.mjs` compares each sentence with the cited source
clause by clause. It used to compare a claim with a whole policy, which refused
ordinary guidance (20 of 22 policies contain a word such as "not") and let an
invented sentence ride along with a supported one. Support must now be local,
agree in polarity, and include every number. `server/support-claim-relevance.test.mjs`
holds the sweep over the real policies, as written and flattened to one line as
the engine sends them. It is still word matching, so a person reviews every draft.
