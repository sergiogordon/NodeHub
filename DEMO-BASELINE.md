# Vite baseline (demo only, do not merge)

This branch is the last client-rendered Vite build of NodeHub (commit `89b6d20`,
before the Next.js migration in #198). It exists only so its Vercel preview can
be compared side by side with the Next.js version in production.

Its Routing Middleware proxies `/api/*` to `https://manage.unetworknodes.io`
(branch-scoped preview env `NODEHUB_ORIGIN_URL`), so both versions read the same
API. Only the public demo works here: live sign-in is refused because the
preview host is not an allowed origin, which is intended.

Wallet sign-in works here too: the middleware presents this site's own requests
to the API with the API's origin (`manage.unetworknodes.io`), so the API's
same-origin sign-in check passes without any production change. Requests from
any other site keep their origin and are refused as before.
