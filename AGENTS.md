# Frontend Quality Bar

For customer-facing frontend work:

- Use the installed `frontend-app-builder` skill for visually led pages and UI.
- Preserve the existing design system, component conventions, tokens, and accessibility patterns before introducing new patterns.
- Build production-ready responsive interfaces for mobile, tablet, and desktop.
- Do not default to generic SaaS cards, purple gradients, excessive pills, stat strips, logo clouds, or rounded containers.
- Prefer strong hierarchy, purposeful whitespace, deliberate typography, one visual idea per section, and one primary CTA per decision point.
- Use real product and brand content; never leave placeholder copy or generic “innovative solutions” language.
- Use CSS variables or design tokens for all new color, spacing, type, radius, and shadow choices.
- Use cards only when they clearly contain an interaction or separable unit of information; otherwise use layout, dividers, columns, and spacing.
- For landing pages, make the first viewport a cohesive composition with a clear brand signal, short promise, CTA, and dominant visual anchor.
- For product UI, prioritize operational clarity, state, orientation, and action over marketing language.
- Before finishing frontend work, verify 375px, 768px, 1280px, and 1440px widths.
- Run lint, typecheck, build, and visual/browser checks before declaring frontend work done.
- Do not stop at a plan: implement, test, inspect, and refine when frontend changes are requested.

## Vercel agent skills

Use the installed Vercel skills when the task matches their scope:

- `vercel-react-best-practices` (`react-best-practices`) for React/Vite bundle, data-fetching, render, and re-render performance work. Read the specific rule files that apply before refactoring.
- `web-design-guidelines` for UI, accessibility, interaction, and responsive audits. Fetch its current guideline source before each review.
- `building-components` and `vercel-composition-patterns` for accessible, themed, composable shadcn-style primitives and feature components.
- `agent-browser` with `before-and-after` for rendered browser checks and PR visual evidence when screenshots are requested.
- `react-view-transitions` only when route or component transitions are explicitly in scope, with reduced-motion support.
- `writing-guidelines` for README and product-copy reviews; `find-skills` when a task needs another capability.
- `vercel-optimize` only after the exact Vercel project and account scope are linked and metric collection is available. This Vite worktree is not a substitute for a linked, metric-backed Vercel audit.
- `vercel-cli` and `deploy-to-vercel` only for an explicitly requested deployment. Inspect the resolved project before any consequential Vercel command, and keep deployments preview-only unless production is explicitly requested.
