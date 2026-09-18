# NodeHub product captures (v3)

Captured from the actual NodeHub application on 2026-09-18 UTC at 1440 × 1000,
using the repository's populated fixture backend (`BFF_MODE=fixture BFF_DEMO_SESSION=1`).
No provider account, wallet, license, or private conversation was used.
The `fixture-license-1` identifier and `REDACTED` conversation are repository
fixture values. Demo labels remain visible. The aggregate reward fixture covers
180 UTC days, so the 30D Insights comparison is complete and the captures do not
show an unavailable metric.

Surfaces: Overview, Licenses, Insights, and a populated leased-operator Messages
view, each in light and dark mode. The demo account contains 1,000 synthetic
licenses, 781 leased and active licenses, 23,450 reward allocations across the
most recent 30 UTC days, and 180 days of aggregate reward history. The nominal
average is near $0.60 per leased license per day.
Captured with Playwright Chromium because the installed agent-browser binary was
unavailable in this environment, then encoded with `cwebp -q 90`. Dimensions are
shared across all eight images.

Use the versioned `*-v3.webp` URLs under `/assets/landing/`. These routes are
cached immutably; publish new filenames when replacing captures.

Reproduction:

1. Run `PORT=8799 UNETWORK_ALLOWED_ORIGINS=http://127.0.0.1:5199 BFF_MODE=fixture BFF_DEMO_SESSION=1 node server/index.mjs`.
2. Run `VITE_BFF_URL=http://127.0.0.1:8799 npm run dev -- --host 127.0.0.1 --port 5199`.
3. Open the actual demo workspace at `http://127.0.0.1:5199/#/overview` with a dedicated browser session at 1440 × 1000.
4. Capture each route after its fixture reads finish; use the theme control for each variant.
5. For Messages, leave the search clear to show the populated 781-target queue; open a synthetic license conversation only when checking the deeper detail state, and never send anything.
6. Encode each PNG as WebP at quality 90 and inspect the resulting capture.
