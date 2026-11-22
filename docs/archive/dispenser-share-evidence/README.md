# Dispenser sharing UI

These captures use synthetic local fixture data. The before view is frozen at `96bcc5e`; the after view promotes Public link and Embed on your website into the main sharing surface. Tokens remain masked until the operator reveals them. The yellow demo notice appears only for synthetic demo credentials.

| View | Before | After |
| --- | --- | --- |
| Desktop, 1440 px | [Before](before-desktop.png) | [After](after-desktop.png) |
| Mobile, 375 px | [Before](before-mobile.png) | [After](after-mobile.png) |

Local browser verification covers 375, 768, 1280 and 1440 px with no horizontal overflow or page errors. It checks copied URL/embed contents, keyboard tab navigation, explicit reveal/hide, placeholder-only AI prompts, clipboard denial recovery, rotation confirmation/cancellation, missing-token guidance and no credential persisted in browser storage.

The browser harness models an existing saved `readyLeaseLimit: 0` and verifies the Advanced settings input remains `0`. This UI change does not alter new-pass defaults, API payloads, provider settings, refill, leases or issuance. These screenshots do not establish production behavior.

After `npm run build`, run `node scripts/dispenser-share-browser-check.mjs` with `PLAYWRIGHT_MODULE_PATH` and `BROWSER_EXECUTABLE_PATH` pointing at installed browser dependencies. The harness starts its own loopback fixture server, rejects provider transport and blocks external browser requests. Set `LICENSE_PASS_EVIDENCE_DIR` to save the full screenshots and report somewhere specific.
