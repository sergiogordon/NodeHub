# NodeHub agent

Run `npm ci`, `npm run typecheck` and `npm run eval:offline` with Node 24.
CI runs the approval and routing checks and starts a temporary Eve project with a scripted model.
The suite exercises the local Eve channel, tool dispatch and reply assertions against two synthetic accounts.
The fixture project inherits no service credentials. The build may request public model metadata.

For model quality testing, run `npm run eval` locally with an authorized AI Gateway connection.
This uses the real model and can incur inference charges. The same synthetic tool results and grading rules apply.
Only the local development authenticator permits tool replacements. Production uses NodeHub OIDC.
