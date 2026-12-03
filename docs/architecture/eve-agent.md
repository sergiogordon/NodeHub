# NodeHub agent

An [eve](https://eve.dev) agent that answers questions about one owner's NodeHub account and prepares
replies to license users for that owner to approve. Models run through Vercel AI Gateway.

```
Browser panel (app/agent/)
   | same-origin, session cookie
   v
app/eve/v1/[...path]  ->  server/agent/gateway.mjs      NodeHub, Vercel project "nodehub"
   | Vercel OIDC + the owner it resolved. The cookie stops here.
   v
nodehub-agent repo (eve)                                Vercel project "nodehub-agent"
   | Vercel OIDC
   v
POST /api/agent/v1/*  ->  server/agent/service.mjs      back in NodeHub
```

## Isolation

| Rule | Where | Test (`server/agent-bff.test.mjs`) |
| --- | --- | --- |
| Off unless switched on, and only for listed accounts | `config.mjs`, `service.mjs` `allowed()` | an owner without an agent ... sees nothing |
| A conversation is bound once, to the owner whose browser opened it | `agent_conversations`, `bindConversation` | answers only for the owner who opened it |
| The account never comes from the model, a client field or a header a browser can set | `gateway.mjs`, `servicePrincipal` | the gateway forwards a clean request |
| Provider reads use that owner's own durable session, re-read each time | `contexts.mjs` | removing an owner, or signing out |
| Reads are a fixed catalogue of existing GET routes | `reads.mjs` | tools take only declared fields |
| Only the agent project's production deployment can call back | `oidc.mjs` | only the agent project's production deployment |
| Limits are per owner | `store.mjs` | limits are counted per owner |
| The panel holds nothing of a previous owner | `agent-dock.tsx` (`subscribeSessionScope`, keyed by `ownerKey`) | browser check |

A context is recognised by object identity in a private `WeakMap`, so nothing in a request can imitate one.

The agent project holds no NodeHub credential and no database access. In the `nodehub-agent` repository a
contract test fails if the agent gains an environment variable, a shell or web tool, or a tool without a tier.

## Acting

1. `prepare_reply` or `prepare_queue_reply` stores the exact text, recipient and conversation state.
2. `send_prepared_action` asks. Its policy has NodeHub check that the stored action can still be approved,
   before the card and again after approval. One already carried out is denied with what became of it,
   read back first, so a lost answer cannot turn into a second message.
3. The card is read from NodeHub by id. **Approve** records a decision with the owner's cookie and exact
   Origin. The agent's own credential cannot record one, and nothing runs without it.
4. The action is claimed by compare-and-set and sent through the existing durable outbox, once. It fails if
   the conversation changed since the owner read it. An uncertain send is only ever read back. The same text to
   the same license is refused for six hours after it was, or may have been, sent.

Message text from license users is marked `untrustedText`. The panel renders no links, images or HTML.

## Inactive licenses

The agent can find licenses with no activity and, with the owner's approval, end their leases. Nothing here is
a new write path: the end is the same `licenses_end_license_lease` call the Licenses page uses, made with the
owner's own session.

1. **Survey** (`survey_inactive_licenses`). Two account-wide reads that already exist: fleet performance and the
   license inventory. It counts, for each definition below, how many leased licenses could be inactive. These are
   upper limits. Leases already younger than the window are left out. The agent must ask the owner which
   definition they mean when they did not say.
2. **Check** (`check_inactive_licenses`). For the survivors only, each license's own daily history is read, in
   short steps of about 18 seconds that save their progress. No license is started after 26 seconds, so a step
   stays inside the function limit even when uNetwork is slow. The agent calls it until the review is complete.
3. **Report** (`get_inactive_report`). Totals, the reasons licenses were held, and a short page of named
   licenses. The owner can see every row on the card in the panel.
4. **Prepare** (`prepare_lease_revoke`). Freezes the proven list, at most 1,000, longest silent first. Each entry
   is bound by a digest to that license's lease through a keyed reference (never the lease code). The report must
   be complete and less than 24 hours old.
5. **Approve.** The owner reads the list on the card and types the phrase shown, for example `REVOKE 3 LEASES`,
   exactly. The decision is recorded with the owner's cookie and exact Origin. The agent's own credential cannot
   record one. The card expires after 15 minutes.
6. **Run** (`run_lease_revoke`). The agent calls it until it reports done. A list that has not finished 12 hours
   after approval stops; the rest needs a new approval.

### Definitions

A window is 30, 60, 90 (default), 120 or 180 days. Three signals are measured over it: **uptime** (no day with
positive uptime), **rewards** (no reward on any day) and **check-in** (the last successful check-in is older than
the window, or there never was one).

| Definition | Inactive when |
| --- | --- |
| `all_three` | no uptime, no rewards and no check-in |
| `uptime_and_rewards` | no uptime and no rewards |
| `rewards_only` | no rewards, even if online |
| `uptime_only` | no uptime, even if it earned |
| `either` | no uptime or no rewards |

A review keeps the definition it started with. Another definition is a new review.

### What counts as proof

Silence is not proof. A day uNetwork returns no row for is unknown, not zero.

- **Observed:** at least 80% of the window's days were reported, and they show the silence.
- **Corroborated:** few days were reported, but the last check-in is older than the window.
- **Never active:** no days reported, never checked in, and lifetime rewards are zero.

Anything else is held (`evidence_insufficient`, or `evidence_conflict` when the sources disagree).

**History controls.** Before trusting any silence, the check reads the same window for up to six leased licenses
known to have earned before the last 30 days. uNetwork's history reaches back as far as the second-furthest of
them, and that must be within 3 days of the window's first day. If it is not, or fewer than two controls exist,
the review fails (`history_window_unproven`, `history_controls_unavailable`) and nothing is marked inactive. The
agent then offers a window the history can prove.

Group filters use the groups uNetwork listed at survey time, and are refused when it did not list every license's.
A license added to an excluded group after the survey is not noticed; run the survey again.

### Holds

A license is never ended, and the report says why, when it is: issued through License Pass; has an Early Match
claim that is paid, qualified, open, in review or unknown; has no current lease, an ended lease, a lease with
unknown start, or a lease younger than the window; has an unreadable check-in or lease; is not in the account;
could not be read; or has an earlier end that is unresolved. Only the claim statuses `none` and `rejected_only`
release a lease. Early Match claims are read from the program's own service, and only for the account named in
`NODEHUB_GROK_BROADCAST_TENANT_ID`. For every other account the status is unknown, so every license is held.

### Safety

- **One attempt.** Each lease gets one end call, ever, however many approved lists name it; the database enforces
  it. A call turned away before it was tried (429 or 401, lease read back unchanged) waits for its turn again. A
  timeout, a 5xx or a lost connection may still complete, so it stays `unconfirmed` and blocks every later end.
- **Live session.** Right before each end the owner's session is checked in memory and, in the same statement that
  claims the license, in the database, so signing out anywhere stops the next end.
- **Read back.** After the call the lease is read again. It counts as ended only if that read returns no lease.
  A lease still there, or a read that failed, is `unconfirmed` and is never sent again.
- **Rechecked live.** Immediately before each end the lease, license row, history, claim status, License Pass
  status and earlier attempts are read again. A license that changed since the report is skipped with its reason
  (`lease_changed`, `activity_resumed`, a new claim, and so on).
- **First confirmed.** The first end must read back as ended before a second is sent.
- **Breaker.** Two ends in a row that are not confirmed stop the list.
- **Pace.** Reads are spaced 100 ms apart and ends 1 second apart. A rate limit pauses the run for as long as
  uNetwork asks, up to 10 minutes; a lost session pauses it until the owner is signed in again.
- **Pause, stop, resume.** Calling `run_lease_revoke` again continues the same list on the same approval. The
  owner can **Stop** from the card at any time, including while the revoke switch is off. A stopped list cannot
  be restarted.
- **Another path.** The Grok stale-lease revoke and this one exclude each other: each claims a license in one SQL
  statement that also checks the other's ledger for an end in progress, unresolved, or made in the last 24 hours.
  The Grok path therefore needs 0067 applied; without it, its execute refuses (fails closed).
- **What is stored.** Per review: the counts, and for each candidate its name, groups, check-in and lease times,
  the proof and a keyed lease reference. Never a lease code, a bearer or a wallet. Per list: each license's state
  and reason. Audit rows (`agent_lease_review`, `agent_lease_batch`, `agent_lease_revoke`) hold states and counts
  only. Reviews are kept for 90 days, or longer when a revoke refers to them.

### Cost

The survey is two reads for the whole account. A check reads the membership list once per step, then each
candidate's history once; a license that survives that also costs a lease read and a license row read. The claim
service is asked for 20 licenses at a time. A run rereads three things per license before its end and two after
it. A long list is paced by the provider and by one end per second: expect roughly 2 to 4 seconds per license. At 100 ms a read, 1,000 candidates of which 800 are proven take about five minutes to check. At most 12
reviews an hour per account, and at most 20,000 licenses per review.

### Switches

| Name | Effect |
| --- | --- |
| `NODEHUB_AGENT_LEASE_REVIEW` | `1` allows surveys, checks and reports. Reads only; nothing can be ended. Default off. |
| `NODEHUB_AGENT_LEASE_REVOKE` | `1` allows preparing, approving and running a revoke. Default off. It also needs `NODEHUB_AGENT_WRITES=1` and `UNETWORK_LIVE_MUTATIONS=1`, and the review switch. |

If the feature cannot be built at startup, it logs `agent_lease_review_unavailable` and stays off; the rest of NodeHub
is unaffected. Turning a switch off mid-run pauses the list at its next step, and Stop keeps working.

With any of these off the call is refused before a provider is read, and the panel shows no revoke controls.

### Release and rollback

1. Apply `migrations/0067_agent_lease_review.sql` to production first. It adds four tables and rebuilds
   `agent_actions` with the same columns to allow the new action kind. As with `0066`, apply that one file.
2. Deploy NodeHub, then the agent project (push to `main` in `sergiogordon/nodehub-agent`, or `vercel deploy --prod` from a checkout of it). Both ship with the
   switches off.
3. Set `NODEHUB_AGENT_LEASE_REVIEW=1` and redeploy. Run reports only until the numbers look right against the
   Licenses page.
4. Set `NODEHUB_AGENT_LEASE_REVOKE=1` (with writes and live mutations on) only when an owner is ready to approve a
   first, small list.

Roll back by unsetting the flags and redeploying. The tables are additive and can stay. `agent_actions` was
rebuilt with the same columns, so earlier NodeHub versions read it unchanged.

### Not yet confirmed

Nobody has confirmed against live uNetwork that it returns 90 days of daily history. The history controls exist
for that reason: the first review on a real account proves the window or refuses it, and the report says which.
Treat the first real review as that test, in report-only mode.

## Configuration

NodeHub (`nodehub`, Production):

| Name | Value |
| --- | --- |
| `NODEHUB_AGENT_ENABLED` | `1` to enable. Anything else: no agent, no panel. |
| `NODEHUB_AGENT_WRITES` | `1` to allow prepared replies. Reading stays on without it. |
| `NODEHUB_AGENT_LEASE_REVIEW`, `NODEHUB_AGENT_LEASE_REVOKE` | Inactive-license reviews and revokes. Both default off. See [Inactive licenses](#inactive-licenses). |
| `NODEHUB_AGENT_TENANT_IDS` | Comma-separated account ids. Empty is nobody. |
| `NODEHUB_AGENT_URL` | `https://nodehub-agent.vercel.app` |
| `NODEHUB_AGENT_OIDC_TEAM`, `NODEHUB_AGENT_OIDC_TEAM_ID`, `NODEHUB_AGENT_PROJECT_ID`, `NODEHUB_AGENT_PROJECT_NAME` | Identify the agent project in its OIDC token |
| `NODEHUB_AGENT_OWNER_MONTHLY_USD` | Per-owner monthly limit, default 25 |

Agent (`nodehub-agent`, Production): `NODEHUB_URL`, `NODEHUB_OIDC_TEAM`, `NODEHUB_PROJECT_ID`,
`NODEHUB_PROJECT_NAME`. None is a secret.

AI Gateway: a $50 monthly budget on `nodehub-agent`, shared by every enrolled owner (raise it before adding
a second or third owner at $25 each), and every request asks for zero data retention.
**Both the models and zero data retention need purchased AI Gateway credits**; on the free tier the agent
answers with a credits message. Switching model is a setting in the panel.

## Release

1. Migration `0066_agent.sql` first. It only adds tables. Apply that one file: production deliberately
   never applied `0047`, so do not run `libsql:migrate -- --apply` there.
2. Deploy the agent: push to `main` in `sergiogordon/nodehub-agent` (private repository, connected to the Vercel project `nodehub-agent`), which builds a production deployment.
3. Promote NodeHub. Add to the API and keep it backward compatible; a parked conversation can outlive a release.

Stop: set `NODEHUB_AGENT_WRITES` or `NODEHUB_AGENT_ENABLED` to `0` and redeploy NodeHub. Roll back: promote
the previous deployment; the tables can stay.

The agent works while the owner has a live NodeHub session: 8 hours, or 30 days with "remember this device".

## Running it locally

The local harness that ran both halves on synthetic data moved out with the agent code. The NodeHub side is
covered by `server/agent-bff.test.mjs` and `server/agent-lease-bff.test.mjs`, which use synthetic principals.
