# NodeHub product captures (v5)

Captured from the actual NodeHub application on 2026-11-21 UTC using the
repository's populated fixture backend (`BFF_MODE=fixture BFF_DEMO_SESSION=1`).
No provider account, wallet, license, or private conversation was used. The
demo wallet, `demo-node-*` nodes, `Cedar · License *` aliases, and the
`Synthetic license` conversation are repository fixture values. Demo labels
remain visible.

Each capture exists in light and dark mode, at 1× device scale:

| File | Size | Surface |
| --- | --- | --- |
| `overview-*` | 1440 × 1400 | Overview: reward cards, the 1D average per earning license, the 7D earnings trend, and Needs attention |
| `earnings-chart-*` | 1120 × 528 | Trends → Earnings & earning licenses card (30D), pointer resting on Nov 5 to show the tooltip |
| `nodes-*` | 1440 × 820 | Nodes → Rewards by node with node totals loaded |
| `licenses-*` | 1440 × 992 | Licenses inventory |
| `messages-*` | 1440 × 900 | Messages with the synthetic ULO conversation open |
| `license-pass-*` | 1440 × 1200 | License Pass with an enabled dispenser and its website embed |
| `license-pass-frame-*` | 380 × 442 | The visitor-facing embed frame, loaded by `/widget.js` from a separate local origin |
| `og-v5.png` | 1200 × 630 | Social card (PNG, not WebP): the light Overview top area, captured at 1440 × 756 and scaled to 1200 × 630 |
| `overview-blue-*` | 1440 × 1400 | Overview with the Blue accent preset selected in Settings |

Two capture edits, both on `license-pass-*`: the one-time integration token is
replaced with bullets, and the snippet origin `http://127.0.0.1:5199` is shown
as `https://manage.unetworknodes.io`, the origin an operator would copy in
production. Nothing else is altered.

Use the versioned `*-v5.webp` URLs under `/assets/landing/`. These routes are
cached immutably; publish new filenames when replacing captures.

Reproduction:

1. Run `PORT=8799 UNETWORK_ALLOWED_ORIGINS=http://127.0.0.1:5199 BFF_MODE=fixture BFF_DEMO_SESSION=1 node server/index.mjs`.
2. Run `VITE_BFF_URL=http://127.0.0.1:8799 npm run dev -- --host 127.0.0.1 --port 5199`.
3. Open `http://127.0.0.1:5199/#/overview` in a dedicated browser session at 1440 × 1000, with the theme stored as `light` or `dark`.
4. Overview: wait for the dashboard to finish loading (no loading states), then capture at 1440 × 1400.
5. Nodes: wait for "Showing 5 of 5 nodes" (totals load automatically), capture at 1440 × 820. Messages: open the synthetic conversation and never send anything.
6. License Pass: fill the pass name and visitor guidance, select Create paused pass, Create integration token, then Resume pass, and capture at 1440 × 1200. Apply the two edits above before capturing. For the frame, serve a page containing the snippet from another local origin with the script pointed at the BFF.
7. Accent: select the Blue preset in Settings, capture Overview as in step 4, then reset to Green.
8. Encode each PNG with `sharp` (`.webp({ quality: 88, effort: 6 })`) and inspect the result. cwebp is not required.
