# Remember this device

Browser sign-in has an unchecked "Remember this device for 30 days" option.
Unchecked sessions keep the existing eight-hour lifetime. Checked sessions
expire 30 days after NodeHub creates the session. Provider token rotation never
extends that deadline or renews the browser cookie.

The preference is included in the server-issued SIWE statement and must be
signed with the rest of the challenge. The verify request cannot change it.
Challenges still expire after five minutes. Their existing encrypted message
field preserves the preference across Node restarts and D1 isolates, without a
schema migration. Existing sessions retain their original expiry.

HTTPS cookies remain opaque, host-only `__Host-nodehub_session` handles with
`Secure`, `HttpOnly`, `SameSite=Strict`, `Path=/`, and a maximum age of 28,800 or
2,592,000 seconds. Provider access and refresh tokens stay on the server, using
the existing encrypted storage adapters. The browser stores no provider tokens.

Session reads reject absolute expiry again after awaited tenant/provider work.
Browser bootstrap validates `/auth/v1/user`, so an upstream-revoked access token
cannot restore the browser UI before its advertised access expiry. A refused
refresh or invalid upstream identity ends the NodeHub session. Transport/service
outages remain errors instead of being presented as confirmed sign-out.

D1 cached handles are checked against the durable row. Refreshes update an
existing live row with a comparison of its refresh ciphertext and fixed expiry;
they cannot recreate a row deleted by logout or overwrite a newer rotation.
Sign-out clears both auth cookies, durably removes the handle, and attempts
upstream local-scope revocation, including any in-flight rotated token.
Auth success responses wait for storage flush, then use the same synchronous
publication guard as the pending reply-safeguard PR #41.

Thirty days is a NodeHub maximum, not a promise about Unetwork. An upstream
revocation, refresh/session policy, logout, invalid identity, or unavailable
provider can require sign-in sooner. No upstream authentication setting was
changed or inspected with privileged access for this feature.

## Local verification

Use the normal lint, typecheck/build, server/storage and CI-script checks. The
focused lifecycle tests are `node --test server/remember-device.test.mjs` and
`node --test server/storage/d1-cross-isolate.test.mjs`. Node 24 provides SQLite;
Node 23 needs `--experimental-sqlite` for the latter.

After building, run `node scripts/remember-device-browser-check.mjs`. It starts
an ephemeral loopback server with a synthetic wallet and provider, blocks
external browser requests, tests default/remembered login, reload, refresh,
expiry, invalid upstream refresh, logout and revoked-cookie replay, and captures
375/768/1280/1440-pixel login screenshots. Set `PW_MODULE` to an installed
Playwright module path when it is not resolvable by package name; `PW_CHANNEL`
defaults to installed Chrome. Results are saved under `artifacts/remember-device`.

The reviewed Windows portability overlay is a separate verification concern and
is not part of this feature branch. Live canaries and production acceptance need
separate authorization. No push, PR, merge, deployment, migration, provider grant,
or live account/security setting change is included in this task.
