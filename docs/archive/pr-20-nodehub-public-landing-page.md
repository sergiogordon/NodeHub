# PR #20 Agent Plan: NodeHub Public Landing Page

## Objective

Create a polished public landing page for NodeHub that explains the product clearly, feels consistent with the application itself, and gives a prospective UNO an immediate path to understand, try, and access the product.

The landing page should feel like it was designed by the same product team that built the NodeHub application, not bolted on afterward.

Primary goals:

1. Explain what NodeHub is in one screen.
2. Make the target user obvious: Unetwork Node Operators managing licenses and ULO operations at scale.
3. Show real product capability, not generic SaaS language.
4. Give visitors a credible way to preview the product through Demo mode.
5. Provide a direct sign-in path for existing operators.
6. Establish the structure needed for future pricing/signup without inventing unsupported commercial functionality.

Guiding rule:

> Show the product. Explain less.

---

## Product positioning

NodeHub is an operations workspace for Unetwork Node Operators.

The landing page should communicate that NodeHub helps a UNO manage:

- fleet health
- license inventory
- rewards and trends
- ULO messaging/support
- license distribution / License Pass
- tasks and operational signals
- account and security state

Do not describe NodeHub as the Unetwork platform itself.

Do not imply NodeHub controls:

- Unetwork rewards
- task assignment
- withdrawals
- provider bugs
- network policy

NodeHub is an operator-management layer built around the UNO workflow.

---

## Audience

Primary:

- Unetwork Node Operators
- operators managing dozens, hundreds, or thousands of licenses
- operators supporting many ULOs
- operators who have outgrown the provider's basic management surface

Secondary:

- prospective UNOs evaluating what operating at scale looks like
- support/team members who may later work inside a UNO organization

Do not position this as a generic crypto dashboard.

---

## Routing architecture

### Public root

Make the public landing page the signed-out root experience.

Preferred behavior:

- public root renders landing page
- authenticated app hash routes continue to use the existing workspace routes
- direct authenticated deep links remain unchanged

Do not make the landing page depend on an authenticated account read.

Do not start dashboard/provider reads merely because the public landing page loaded.

### Sign in

Primary CTA:

**Open NodeHub**

This should move the visitor into the existing secure wallet/account connection flow.

If there is a clean route/state boundary, prefer a dedicated sign-in surface rather than embedding a giant wallet-connect card directly into the hero.

### Demo

Secondary CTA:

**View demo**

Reuse the existing fixture/demo session path.

Do not build a fake static dashboard.

The visitor should enter the actual NodeHub application populated with synthetic demo data, with clear persistent indication that the data is demo/synthetic.

If Demo mode is unavailable in the deployed backend, degrade honestly.

---

## Visual direction

NodeHub's current visual identity should drive the page:

- slate / neutral palette
- restrained accent color
- Geist typography
- crisp borders
- generous whitespace
- minimal shadows
- calm, dense product screenshots
- dark and light compatibility
- subtle interaction, not marketing animation

Avoid:

- huge gradient blobs
- glassmorphism
- crypto/neon aesthetics
- floating 3D tokens
- overused dashboard mockup perspective transforms
- generic startup illustrations
- excessive card grids
- decorative animation that slows first paint

The product itself is the visual.

---

## Page structure

### 1. Navigation

Minimal public header.

Left:

- NodeHub mark / name

Center or optional desktop links:

- Product
- Features
- Demo
- Pricing

Right:

- Sign in
- primary CTA: Open NodeHub

Requirements:

- sticky only if it improves navigation
- collapse cleanly on mobile
- no authenticated sidebar on the public site
- no unnecessary hamburger complexity for four links

If pricing is not yet final, link to the pricing section only if the section clearly reflects the actual product state.

---

### 2. Hero

The hero must answer:

**What is NodeHub?**

Recommended positioning direction:

#### Headline

> Run your Unetwork operation from one place.

Alternative if the final copy review supports the stronger statement:

> The operating system for Unetwork Node Operators.

#### Supporting copy

Explain the outcome, not every feature.

Example direction:

> Monitor fleet health, manage licenses, review rewards, support ULOs, and distribute licenses without bouncing between disconnected tools.

Keep this to roughly two lines on desktop.

#### CTAs

Primary:

**Open NodeHub**

Secondary:

**View demo**

Do not add four competing CTA buttons.

#### Hero product visual

Use the actual product interface.

Preferred:

- one polished browser-frame representation of the Overview page
- real NodeHub components/data using synthetic demo fixtures
- no fake metrics that cannot exist in the application

If static screenshots are used, capture them from the real current application after the Overview/Insights/Licenses work.

A live embedded dashboard is not required for this PR.

---

### 3. Product proof strip

Immediately below the hero, add a very short capability strip.

Example concepts:

- Fleet operations
- License management
- ULO support
- Rewards analysis
- License distribution

This should not become a logo wall unless real partner/customer logos are authorized.

Do not manufacture user counts, revenue, licenses managed, or testimonials.

---

### 4. Product story

Use 3-4 large editorial sections instead of a 12-card feature grid.

Each section should pair concise copy with a real product screenshot or tightly recreated product frame.

#### Section A: Know what needs attention

Feature surfaces:

- Overview
- fleet health
- attention signals
- Insights

Message:

NodeHub brings fleet state, rewards, and exceptions into one operator view.

Avoid promising predictive intelligence that does not exist.

#### Section B: Operate thousands of licenses without losing context

Feature surfaces:

- Licenses
- filtering/search
- license detail workspace
- groups / lease state where supported

Message:

Search and operate the complete inventory rather than paging through a small provider list.

Use scale language only where the app's implementation supports it.

#### Section C: Support your ULOs from the same workspace

Feature surfaces:

- Messages
- conversation workspace
- support triage direction

Message:

Keep conversations tied to the licenses and operational context behind them.

Do not advertise automated AI sending until that functionality actually ships.

If Support Brain work has not landed yet, omit AI claims or label them clearly as future functionality only if the product intentionally wants roadmap messaging.

#### Section D: Put unused licenses to work

Feature surfaces:

- License Pass

Message:

Configure eligible license pools and distribute access through the NodeHub workflow.

Do not expose license IDs publicly in the marketing flow.

Do not claim automatic lease-code dispensing until the provider-backed implementation is actually in production.

---

### 5. Interactive demo section

Create a dedicated demo section instead of relying only on the hero CTA.

Explain:

- Demo uses synthetic data
- no wallet required if backend demo mode supports it
- no provider changes are made
- visitor can explore the actual application

CTA:

**Explore NodeHub demo**

If supported, deep-link directly into the demo Overview.

If entering demo requires the existing account-connect surface first, simplify that transition.

---

### 6. Feature summary

After the visual product story, include one compact feature matrix.

Suggested groups:

#### Operate

- Fleet health and exceptions
- Complete license inventory
- License detail and lease review
- Tasks and network participation

#### Analyze

- Reward history
- Trends
- Insights
- fleet-level comparisons

#### Support and distribute

- ULO conversations
- broadcast messaging
- support triage
- License Pass

#### Control

- account security
- settings
- operator preferences
- data freshness and provider-source transparency

Do not list unfinished features as currently available.

For partially built features, either omit them or label them clearly.

---

### 7. Who NodeHub is for

Keep this short.

Example:

#### Built for operators who manage more than a handful of licenses

Use three scenarios rather than fictional personas:

- Growing UNO: visibility across an expanding license fleet
- Support-heavy UNO: many ULO conversations and recurring issues
- Large operator: hundreds or thousands of licenses requiring search, analysis, distribution, and repeatable operations

Avoid fictional customer names.

---

### 8. Pricing

The product direction includes pricing plans, but the agent must first find an authoritative current pricing model.

Before implementing final pricing cards:

1. search the repository for current pricing data
2. if none exists, do not invent prices
3. create the section structure only with approved plan data

Preferred presentation:

- maximum 3 plans
- one recommended tier only if that is a real business decision
- monthly price
- intended fleet/operator size
- 4-6 differentiated capabilities
- simple CTA

Avoid feature-checkbox walls.

If pricing is not finalized, use a concise pricing-coming-soon or contact-for-access state only if that matches the actual launch plan.

Do not expose mock prices in production.

---

### 9. Final CTA

One simple close.

Headline direction:

> Spend less time managing the dashboard. Spend more time operating the network.

Use a quieter alternative if it better matches the final copy tone.

Actions:

- Open NodeHub
- View demo

No extra marketing form unless a real lead-capture backend exists.

---

### 10. Footer

Minimal:

- NodeHub
- Product
- Demo
- Sign in
- Privacy / Terms only when real documents/routes exist
- GitHub only if the product intentionally wants to expose the repository

Do not add fake social links.

Include a brief relationship disclaimer if appropriate:

NodeHub is an independent operator-management product and is not the Unetwork platform itself.

Use final legal wording only after review.

---

## Product screenshots

### Requirement

The landing page should use real NodeHub UI.

Do not rely on generic placeholder rectangles in the finished PR.

Preferred screenshots / frames:

1. Overview
2. Licenses
3. Insights
4. Messages or License Pass, depending on implementation state at merge time

Requirements:

- synthetic/demo data only
- no real wallet addresses
- no real license identifiers
- no private conversation content
- consistent light/dark treatment
- crop to meaningful UI
- optimize image sizes

If practical, create reusable ProductPreview components from static captured images rather than importing full authenticated workspaces into the landing-page bundle.

---

## Performance architecture

The landing page should be cheaper than the authenticated application.

Requirements:

- do not load authenticated workspace bundles before interaction
- do not start provider/session reads beyond the minimum needed to determine auth state
- lazy-load below-the-fold screenshots where appropriate
- responsive images
- explicit dimensions to avoid layout shift
- no autoplay video in this PR
- minimize landing-specific JS
- preserve existing route-level lazy loading

Target:

- public page should feel instant on ordinary mobile broadband
- authenticated app bundle should not become part of the initial public-page critical path unnecessarily

Run Lighthouse/performance checks where available.

---

## Authenticated-user behavior

If a currently authenticated NodeHub user visits the public root:

Preferred:

- keep the landing page viewable
- change the primary CTA to Return to NodeHub or send Open NodeHub directly to Overview

Do not automatically redirect unless there is a strong UX reason.

---

## SEO / metadata

Add appropriate:

- title
- meta description
- canonical metadata if deployment domain is known
- Open Graph title/description/image
- social card metadata where useful
- favicon/app mark
- meaningful heading hierarchy

Suggested title direction:

NodeHub | Operations for Unetwork Node Operators

Do not add structured data that claims unsupported business details.

---

## Accessibility

Verify:

- skip link
- semantic landmarks
- one H1
- correct section heading order
- visible keyboard focus
- mobile navigation keyboard behavior
- CTA labels make sense out of context
- screenshots have useful alt text or are decorative when surrounding copy already conveys the meaning
- sufficient contrast in light/dark modes
- 200% zoom
- reduced motion
- no content only revealed by hover

---

## Responsive requirements

Test at minimum:

- 375px
- 430px
- 768px
- 1024px
- 1280px
- 1440px
- ultrawide

Hero should not simply shrink a desktop mockup until text becomes unreadable.

On mobile:

- copy first
- CTA pair
- product screenshot below
- screenshots may crop intelligently rather than displaying an unreadably tiny full dashboard

---

## Interaction polish

Add subtle details only where they help:

- nav section highlight while scrolling if inexpensive
- gentle screenshot hover/focus treatment
- smooth but reduced-motion-aware anchor navigation
- CTA state when already authenticated
- clear demo badge when launching demo

Avoid elaborate scroll animation libraries.

---

## Implementation architecture

Create a dedicated public landing component rather than putting hundreds of marketing lines into App.tsx.

Suggested files:

- src/components/landing/landing-page.tsx
- src/components/landing/landing-header.tsx
- src/components/landing/product-preview.tsx
- src/components/landing/landing-footer.tsx
- src/components/landing/landing.css or equivalent scoped styles
- public screenshot assets
- routing/public-entry helper as needed

Reuse:

- BrandMark
- Button primitives
- theme tokens
- typography tokens

Do not reuse authenticated DashboardShell for the public landing page.

---

## Copy standards

Use concrete language.

Prefer:

- Search your complete license inventory
- Review fleet health and reward trends
- Keep ULO conversations tied to operational context

Avoid:

- revolutionary
- next-generation
- powerful
- seamless
- vague AI marketing
- unsupported scale/ROI claims

The copy should feel like the application: precise, calm, confident.

---

## Testing matrix

Test:

1. signed-out landing page
2. signed-in landing page
3. Open NodeHub signed out
4. Open NodeHub signed in
5. Demo available
6. Demo unavailable
7. wallet unsupported browser
8. light mode
9. dark mode
10. 375px
11. 768px
12. 1440px
13. keyboard only
14. 200% zoom
15. reduced motion
16. failed public config read
17. slow image connection
18. browser back from app to landing
19. deep app hash route unaffected
20. authenticated refresh unaffected

---

## Non-goals

Do not add in this PR:

- payment processing
- subscriptions
- billing backend
- fake waitlist storage
- fake contact forms
- fabricated testimonials
- fabricated usage numbers
- authenticated dashboard redesign
- Support Brain implementation
- License Pass provider work
- new authenticated app navigation hierarchy

---

## Acceptance criteria

PR #20 is complete when:

- the public root presents a first-class NodeHub landing page instead of dropping a new visitor directly into authentication
- the hero communicates NodeHub's purpose in seconds
- real product UI is the dominant visual language
- product sections accurately reflect implemented capabilities
- Demo mode is easy to discover and uses the actual synthetic NodeHub experience
- existing operators can reach sign-in / the authenticated app immediately
- no unsupported pricing, metrics, testimonials, or product capabilities are invented
- the landing page adds minimal weight to the public critical path
- app routes and authentication behavior continue to work
- mobile, keyboard, accessibility, theme, and performance checks pass
- the result feels visually continuous with NodeHub while being clearly public/marketing-facing
