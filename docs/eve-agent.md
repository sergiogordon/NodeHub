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
agents/nodehub  (eve)                                   Vercel project "nodehub-agent"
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

The agent project holds no NodeHub credential and no database access. `scripts/agent-contract.test.mjs`
fails if it gains an environment variable, a shell or web tool, or a tool without a tier.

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

## Configuration

NodeHub (`nodehub`, Production):

| Name | Value |
| --- | --- |
| `NODEHUB_AGENT_ENABLED` | `1` to enable. Anything else: no agent, no panel. |
| `NODEHUB_AGENT_WRITES` | `1` to allow prepared replies. Reading stays on without it. |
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
2. Deploy the agent: `cd agents/nodehub && vercel deploy --prod`. It is not connected to Git.
3. Promote NodeHub. Add to the API and keep it backward compatible; a parked conversation can outlive a release.

Stop: set `NODEHUB_AGENT_WRITES` or `NODEHUB_AGENT_ENABLED` to `0` and redeploy NodeHub. Roll back: promote
the previous deployment; the tables can stay.

The agent works while the owner has a live NodeHub session: 8 hours, or 30 days with "remember this device".

## Running it locally

`node scripts/agent-local.mjs` runs both halves on synthetic data at `http://localhost:3100`. It sends no
message and touches no uNetwork account. Model calls are real: pick a cheap one with `AGENT_LOCAL_MODEL`.
