NodeHub is a Unetwork operator dashboard with a same-origin BFF. This is a pre-production audit, not a style review.

Product boundary:
- Browser never receives provider access/refresh tokens, signatures, lease IDs as authorization material, or raw upstream cookies.
- Session transport is an opaque HttpOnly cookie; SameSite=Strict in the live adapter; Secure and __Host- on HTTPS.
- Account reads are explicitly allowlisted. Failed or partial reads must not look like successful empty data.
- Mutations (alias, lease, messaging send) require source-controlled acceptance, one-use confirmation, ownership recheck, and verified readback. Environment flags are not sufficient authority.
- The client must not supply owner wallet, arbitrary upstream URLs, or bearer tokens.
- Do not invent Unetwork routes or turn the BFF into a generic RPC proxy.
- Synthetic fixture/demo modes must stay out of the production profile.
- Logging and diagnostics must not emit tokens, signatures, message bodies, or account identifiers.

Report only concrete defects with file and line. Prioritize authz bypass, session leakage, XSS, injection, SSRF, cookie weakening, production-guard bypass, and data-integrity bugs.
