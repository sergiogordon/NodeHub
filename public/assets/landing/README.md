# NodeHub product captures (v1)

Captured from the actual NodeHub application on 2026-09-18 UTC at 1440 × 1000,
using the repository's fixture backend (`BFF_MODE=fixture BFF_DEMO_SESSION=1`).
No provider account, wallet, license, or private conversation was used.
The `fixture-license-1` identifier and `REDACTED` conversation are repository
fixture values. Demo labels remain visible. Metrics and unavailable states were
not altered for marketing.

Surfaces: Overview, Licenses, Insights, and the selected synthetic Messages
conversation, each in light and dark mode. Captured with agent-browser and
encoded with `cwebp -q 85`. Dimensions are shared across all eight images.

Use the versioned URLs under `/assets/landing/`. These routes are cached
immutably; publish new filenames when replacing captures.

Reproduction:

1. Run `PORT=8799 UNETWORK_ALLOWED_ORIGINS=http://127.0.0.1:5199 BFF_MODE=fixture BFF_DEMO_SESSION=1 node server/index.mjs`.
2. Run `VITE_BFF_URL=http://127.0.0.1:8799 npm run dev -- --host 127.0.0.1 --port 5199`.
3. Open the actual demo workspace at `http://127.0.0.1:5199/#/overview` with a dedicated browser session at 1440 × 1000.
4. Capture each route after its fixture reads finish; use the theme control for each variant.
5. For Messages, search for `Synthetic`, open the synthetic license conversation, and capture without sending anything.
6. Encode each PNG as WebP at quality 85 and inspect the resulting capture.
