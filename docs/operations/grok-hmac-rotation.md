# Rotating the Grok automation HMAC secret

`NODEHUB_GROK_BOT_HMAC_SECRET` signs every Grok automation call to NodeHub
(`x-grok-signature`, see `docs/features/stale-leases/grok-stale-report.md`). The callers are the
Grok Bot agents' Python scripts, which today read the value from
`/workspace/secrets/nodehub_grok_hmac` on the bot's own machine.

## Overlap

While `NODEHUB_GROK_BOT_HMAC_SECRET_NEXT` is set (at least 32 characters),
NodeHub accepts a signature made with either the primary or the next secret
(`server/ulo-reply-hmac.mjs`). Unset, behaviour is exactly as before. A next
value shorter than 32 characters is ignored, and the next secret on its own
never enables the routes.

Only signatures overlap. Keys derived from the secret (stale-report cursors,
lease refs, revoke confirm tokens) always use the primary, so a cursor or
confirm token issued before step 4 below stops verifying after it. They are
short-lived; re-run the report.

## Steps

1. Generate a new value (`openssl rand -hex 32`) and store it in the
   password manager as the single source of truth.
2. Add it to Vercel as `NODEHUB_GROK_BOT_HMAC_SECRET_NEXT` (Production,
   sensitive), then redeploy and promote NodeHub. Both secrets now verify.
3. Switch the callers to the new value (overwrite the bot's secret file, or
   have the scripts read it from the password manager). Confirm signed calls
   still succeed.
4. Replace `NODEHUB_GROK_BOT_HMAC_SECRET` with the new value, remove
   `NODEHUB_GROK_BOT_HMAC_SECRET_NEXT`, redeploy and promote. The old value
   is now refused.
5. Delete every copy of the old value.

Never print, log or commit either value. Pipe values into
`vercel env add ... --sensitive` from a file or the password manager.
