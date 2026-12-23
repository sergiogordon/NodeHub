@AGENTS.md

# NodeHub: Claude Code notes

NodeHub (UNO dashboard) for Unetwork rewards, licenses and node analytics.
Repo: `sergiogordon/unetwork-uno-dashboard`. The rules in AGENTS.md (imported
above) apply in full; this file only adds where things live.

## Production layout (since the 2026-11-21 Vercel cutover)

| Piece | Where | Identifiers |
| --- | --- | --- |
| Public host `manage.unetworknodes.io` | Vercel project `nodehub` (team `sergiogordons-projects`) | `prj_6TR8PigfArh7PUACfKWohFqML4c5`; DNS-only CNAME in Cloudflare |
| Frontend + `/api/*`, `/widget.js` proxy | Vercel static build + `middleware.ts` | `autoAssignCustomDomains` off: a merge never goes live until promoted |
| API, `*/15` cron, queue, D1 | Cloudflare Worker `nodehub` on `origin.manage.unetworknodes.io` | Account `02f254b7029867c10f7bd62a56ec8ecc`, zone `unetworknodes.io` `e21a3f126b5bee59b88bea245caec694`, D1 `nodehub-production` |
| Trust between them | `NODEHUB_ORIGIN_SECRET` (Vercel Production env + Worker secret) | Never print, copy or commit it |

The release path, rollback order and deploy-freeze rule are in AGENTS.md and
`docs/cloudflare-migration.md` ("Vercel front door", "Hostname cutover").

## Everyday commands

```bash
npm ci
npm run dev            # Vite frontend
npm run dev:bff        # local BFF (fixture-safe profiles in package.json)
npm run verify         # must pass before any PR is ready
npm run cf:smoke       # GET-only check of the live host
```

## Guardrails for agents

- No production deploys, Vercel promotes, DNS, Cloudflare rule or secret
  changes without Serg's explicit OK in the conversation.
- Guide uploads are capped at 2.75 MiB so the base64 JSON request stays under
  Vercel middleware's ~4 MB body limit. Keep any new upload route under it too.
- Runtime changes touch the pinned source graphs in
  `scripts/context72-production-preservation.test.mjs`; add a delta under
  `docs/context72-production/` the way #192 and #194 did. Never weaken it.
- Commits use the GitHub noreply email
  (`13407640+sergiogordon@users.noreply.github.com`); Vercel blocks Git
  builds from commit emails not linked to the team.

## Notes and history

Notion, "Vercel | Interview & Hands-on Migration Lab":
- "NodeHub → Vercel: same-day game plan (Grok + Codex)" (runbook, log, follow-ups)
- "NodeHub to Vercel: behind the scenes (lab)" (lessons)
