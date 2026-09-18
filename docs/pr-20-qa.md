# PR20 browser acceptance

Local Chromium checks against the fixture/demo BFF, September 17, 2026. Production release verification is separate.

## Verified

- Public root renders with signed-out, signed-in, and HTTP 503 session responses. Signed-in sessions change the action to Return to NodeHub without redirecting.
- Initial public network activity requests only `/api/session`; no workspace/provider API reads or `App.tsx` request occurs. React StrictMode duplicates the session read in development only.
- Built HTML references the index JavaScript/CSS only. App is a dynamic import with an empty preload dependency list; no workspace modulepreload appears. Initial index JavaScript is approximately 279 KB raw, including React.
- Open NodeHub enters the existing workspace connection flow. A browser without an injected wallet displays actionable wallet-extension guidance.
- Real fixture demo enters Overview with persistent Demo data / Local fixture / Demo session indicators. No mocked dashboard is used.
- Demo-unavailable and failed-session responses stay public, with distinct honest feedback. Feedback receives focus and scrolls into view after a hero demo click.
- Direct `#/licenses` entry and refresh retain the route and demo workspace. Browser back after entering the workspace returns to the public landing page.
- All images load and document scroll width equals viewport width at 375, 430, 768, 1024, 1280, 1440, and 2560 pixels, in both light and dark themes.
- One H1, visible first-Tab skip link focus, and reduced-motion `scroll-behavior: auto` verified in all 14 viewport/theme cases.
- A three-second image delay leaves heading and CTA visible and reserves image dimensions.
- Final axe-core 4.12.1 scan: zero violations, zero incomplete checks, 41 passes. The capability strip uses a semantic list.

## Evidence

`artifacts/pr20/landing-{light,dark}-{width}.png` contains full-page screenshots for all seven widths. `artifacts/pr20/responsive-results.json` records dimensions, image decoding, focus outline, and reduced-motion state. These local artifacts are review evidence rather than deployment proof.

Native 200% browser zoom passed using a disposable MV3 extension calling chrome.tabs.setZoom. chrome.tabs.getZoom returned 2; the 1440px window reported innerWidth 720, devicePixelRatio 2, and scrollWidth 720. Screenshot: artifacts/pr20/landing-native-200-cdp.png. Final release verification remains separate.

## Primary verification and design comparison

- `npm run verify` passed: 872 BFF/storage tests, 112 CI/tooling tests, lint, build/typecheck, contract audit, secret scan, client audit, complete upstream bundle audit, and public canaries. Final UI refinements also passed lint, build/typecheck, focused public-entry tests, and `git diff --check`.
- Lighthouse against the local production build: performance 95, accessibility 100, SEO 92; FCP 1.7s, LCP 2.9s, total blocking time 0ms, CLS 0. SEO's remaining robots.txt finding is from Vite preview's HTML fallback; this is not a deployed-origin measurement.
- The primary task exercised actual demo entry and browser back in the Codex in-app browser. Independent Chromium automation supplied repeatable viewport, network, accessibility, and native-zoom evidence. Neither method required production account data.
- ImageGen concept reference: `/Users/serg/.codex/generated_images/01a0b252-0572-7f82-a1a6-9f5064782458/exec-08cbb044-81c3-4738-be15-63aed942a6b9.png` (859×1831 composition canvas). `view_image` inspected this reference and final desktop, mobile, dark, and native-zoom screenshots directly. Desktop implementation was checked at 1440px; the concept canvas represents the entire desktop composition, not a literal 859px browser breakpoint.

| Comparison | Evidence and resolution |
| --- | --- |
| Hero copy and hierarchy | Headline and supporting copy match the concept; the primary/secondary CTA pair remains clear. Authenticated sessions intentionally show Return to NodeHub. |
| Composition and section order | Split hero, capability strip, three alternating editorial stories, demo band, feature columns, audience band, and closing CTA preserve the concept rhythm. |
| Typography and palette | Existing Geist, white light-mode surface, neutral text, and restrained green tokens are retained. Dark mode uses the application's existing theme. |
| Product assets | Generated sample interfaces were deliberately replaced by actual synthetic NodeHub screenshots; no invented metrics or private account content ships. |
| Responsive framing | Mobile screenshots now crop the sidebar and enlarge the work area rather than shrinking a complete dashboard. Seven widths and native 200% zoom remain free of page overflow. |
| Accessibility and interaction | Fixed below-fold demo-error feedback by focusing and revealing the status; semantic capability list and keyboard skip target pass the final accessibility scan. |

Above-the-fold copy review: the specified headline, supporting copy, and View demo label are preserved. Intentional differences are the actual NodeHub mark, Pricing navigation to an honest unpublished-plans notice, and the authenticated Return to NodeHub/Workspace labels. Lower-page copy intentionally avoids broadcast-delivery and automatic License Pass dispensing claims. The demo button is outlined consistently with the other demo entry points. These product-truth and existing-design-system adjustments are intentional; no material visual mismatch remains.

## Handoff boundary

Implemented from plan commit `3ec9600223fbd18362335b48379e885a1830335d` on isolated branch `codex/pr20-public-landing`. The original dirty checkout was preserved. The public demo uses an explicit HTTPS-only `NODEHUB_PUBLIC_DEMO=1` deployment flag and an HttpOnly same-origin cookie; its workspace reads remain synthetic and read-only. No D1 migration, provider write, or pricing/backend expansion is part of this change.
