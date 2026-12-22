# NodeHub agent

Run `npm ci`, `npm run typecheck` and `npm run eval:offline` with Node 24.
CI runs the approval and routing checks and starts a temporary Eve project with a scripted model.
The suite exercises the local Eve channel, tool dispatch and reply assertions against two synthetic accounts.
The fixture project inherits no service credentials. The build may request public model metadata.

For model quality testing, run `npm run eval` locally with an authorized AI Gateway connection.
This uses the real model and can incur inference charges. The same synthetic tool results and grading rules apply.
Only the local development authenticator permits tool replacements. Production uses NodeHub OIDC.

## Deployment and account checks

The existing Vercel project `nodehub-agent` builds this repository with the Eve framework. The Next.js project `nodehub` serves the dashboard, the public guided demo and the authenticated agent gateway. The public demo uses synthetic data and works independently of model availability.

- Use a GitHub-verified commit email linked to a Vercel team member. Confirm the commit has an associated GitHub author. A machine-local hostname can leave the author unlinked and block a build.
- The configured ignored build step accepts `main` and `bundle/*`. Use a bundle branch to verify a preview. Other branches can show a canceled build even when CI passes.
- On the agent project, set `NODEHUB_URL`, `NODEHUB_OIDC_TEAM`, `NODEHUB_PROJECT_ID` and `NODEHUB_PROJECT_NAME` for the production dashboard. Never set local development credentials on Vercel.
- In the dashboard project, check the reciprocal agent URL and project identity, the enabled flag and the approved tenant list. Start with writes disabled. Check the agent project's AI Gateway budget and model availability before testing a real owner session.
- After an authorized release, verify the production alias, commit and a read-only owner request. A ready preview cannot establish the production OIDC round trip.

See [NodeHub's agent runbook](https://github.com/sergiogordon/NodeHub/blob/main/docs/architecture/eve-agent.md) for configuration, database prerequisites and rollback.
