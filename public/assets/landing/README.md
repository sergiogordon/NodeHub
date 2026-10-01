# NodeHub product captures (v4)

Captured from the actual NodeHub application on 2026-10-01 UTC using the
repository's populated fixture backend (`BFF_MODE=fixture BFF_DEMO_SESSION=1`).
No provider account, wallet, license, or private conversation was used. The
demo wallet, `demo-node-*` nodes, `Cedar · License *` aliases, and the
`Synthetic license` conversation are repository fixture values. Demo labels
remain visible.

Each capture exists in light and dark mode, at 1× device scale:

| File | Size | Surface |
| --- | --- | --- |
| `overview-*` | 1440 × 1240 | Overview after a complete fleet analysis: reward cards, the 1D average per earning license, and the 7D earnings trend |
| `earnings-chart-*` | 1120 × 524 | Trends → Earnings & earning licenses card (30D), pointer resting on Sep 20 to show the tooltip |
| `nodes-*` | 1440 × 900 | Nodes → Rewards by node after node totals were calculated |
| `licenses-*` | 1440 × 1000 | Licenses inventory |
| `messages-*` | 1440 × 900 | Messages with the synthetic ULO conversation open |
| `license-pass-*` | 1440 × 1000 | License Pass with an enabled dispenser and its website embed |
| `license-pass-frame-*` | 380 × 362 | The visitor-facing embed frame, loaded by `/widget.js` from a separate local origin |
| `overview-blue-*` | 1440 × 1240 | Overview with the Blue accent preset selected in Settings |

Two capture edits, both on `license-pass-*`: the one-time integration token is
replaced with bullets, and the snippet origin `http://127.0.0.1:5199` is shown
as `https://manage.unetworknodes.io`, the origin an operator would copy in
production. Nothing else is altered.

Use the versioned `*-v4.webp` URLs under `/assets/landing/`. These routes are
cached immutably; publish new filenames when replacing captures.

Reproduction:

1. Run `PORT=8799 UNETWORK_ALLOWED_ORIGINS=http://127.0.0.1:5199 BFF_MODE=fixture BFF_DEMO_SESSION=1 node server/index.mjs`.
2. Run `VITE_BFF_URL=http://127.0.0.1:8799 npm run dev -- --host 127.0.0.1 --port 5199`.
3. Open `http://127.0.0.1:5199/#/overview` in a dedicated browser session at 1440 × 1000, with the theme stored as `light` or `dark`.
4. Overview: select Refresh fleet, wait for the analysis, then capture at 1440 × 1240.
5. Nodes: select Calculate node totals. Messages: open the synthetic conversation and never send anything.
6. License Pass: fill the dispenser name and visitor guidance, save, create an integration token, and enable requests. Apply the two edits above before capturing. For the frame, serve a page containing the snippet from another local origin with the script pointed at the BFF.
7. Accent: select the Blue preset in Settings, capture Overview as in step 4, then reset to Green.
8. Encode each PNG with `cwebp -q 88 -m 6` and inspect the result.
