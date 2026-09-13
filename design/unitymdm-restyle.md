# UnityMDM frontend adaptation

Reference: `sergiogordon/unitymdm-prod`, main commit
`c03367d25d4819d6ba246afb4b1e3ceac14791be` (inspected September 13, 2026).

The user approved adapting this repository's visual system. Its source components
are the design reference for this increment; the older generated NodeHub concepts
are not the specification for the new palette.

## Design comparison

| Element | Reference evidence | NodeHub implementation |
| --- | --- | --- |
| Palette | `frontend/app/globals.css`: neutral backgrounds and blue primary/ring | Shared light/dark variables, blue actions and reward charts, separate green status and uptime colors |
| Typography | Geist and Geist Mono theme mapping | Geist for content and controls; Geist Mono for identifiers, numerical values, and chart labels |
| Navigation | `frontend/components/sidebar.tsx`: 256px sidebar, collapse control, 20px Lucide icons | Collapsible desktop rail, labeled icon navigation, active neutral/blue states; existing modal navigation retained on mobile |
| Panels | `frontend/components/ui/card.tsx`: rounded bordered surfaces and subtle shadow | Existing data panels inherit the 14px radius, neutral border and subtle elevation |
| Buttons and fields | Reference shadcn button/input variants and focus rings | Token-based primary, secondary, destructive, outline, ghost and link variants; consistent input focus rings |
| Filters and tables | `frontend/components/filter-bar.tsx`: muted segmented controls | Existing reward selectors use the same muted track/raised selection pattern; dense license rows remain horizontally scrollable within their table |
| Settings | Reference compact controls | Native accessible switch with matching geometry; live source values remain separate from local drafts |
| Dialogs | Bordered neutral overlay surface | Shared license action dialog, Escape dismissal, focus containment and return to trigger |

Intentional adaptations: NodeHub keeps its own eight-page navigation, account
content, chart geometry and dense inventory workflows. Primary button and small
semantic text colors are adjusted for readable contrast. No reference mock data,
MDM operations, authentication code or provider credentials were imported.
Existing uncommitted palette, brand and chart-color changes were inspected and
preserved as part of this visual adaptation.

## Verification

- All eight authenticated pages loaded during browser inspection: Overview,
  Nodes, Rewards, Trends, Bridge, Licenses, Security and Settings.
- All eight pages had document width equal to viewport width at measured
  375px, 768px, 1280px and 1440px. Inventory overflow stays in its own scroller.
- Light and dark screenshots inspected for sidebar, typography, palette,
  panel treatment, controls, tables and charts. NodeHub headings and page copy
  remain intact; sidebar collapse deliberately hides visible link labels while
  retaining accessible labels and hover titles.
- Real inventory search reduced 20 returned rows to one. Selection opened
  account-scoped lease details. Escape returned focus to the invoking action.
- Settings switch produced an Enabled-to-Disabled local review; Reset restored
  the original value. No upstream mutation was submitted.
- `npm run verify`: 210 passing tests, build and all configured audits/canaries
  passed. No lint script exists.
- Browser console included invalidated third-party extension messages; these
  were not NodeHub application errors.

This verifies a frontend adaptation against inspected source patterns, not an
exact screenshot clone of a running UnityMDM deployment. Existing upstream
partial-data and write-authorization limitations remain visible and unchanged.
