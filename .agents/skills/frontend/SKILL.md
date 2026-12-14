---
name: frontend
description: Frontend engineering and UI/UX design intelligence for the TMS project. Use for designing, building, implementing, reviewing, fixing, improving, optimizing, or refactoring frontend pages, components, and interactions in this Next.js codebase.
---

# Frontend + UI/UX Skill

A senior frontend engineer does not just write JSX quickly. They inspect the project before coding, respect existing patterns, consider every state, build accessible and responsive interfaces, and verify the result in a browser when possible.


## 1. Core Rules

- Do not assume this project uses the latest APIs. Inspect the installed versions and local documentation first.
- The UI is not considered verified until it has been opened and inspected in a real browser, including unhappy paths. If browser verification is unavailable, clearly report what was and was not verified; never claim it was tested.
- Preserve existing behavior, authentication, authorization, role/permission checks, API contracts, and architecture unless the user explicitly requests changes.
- Do not make broad unrelated refactors while implementing a UI task.
- Before adding a dependency (UI kit, icon library, state library, date library, etc.), ask the user.
- Use the existing project components, styling conventions, design tokens, API/data layer, and scripts before creating alternatives.

## 2. Read the Project Before Writing

Inspect only the relevant files first, expanding the investigation as needed:
- Framework/router, React version, TypeScript settings, and installed package versions.
- Existing components (Button, Input, Dialog, table, toast, etc.) and design-system conventions.
- CSS variables, Tailwind configuration, color tokens, spacing, typography, radius, and themes.
- API helpers, auth/session handling, query/data-fetching patterns, loading/error conventions.
- Nearby pages or components that implement similar features; match their structure and naming.
- Available scripts (`typecheck`, `lint`, `test`, `build`, `dev`) and relevant tests.
- Relevant local Next.js documentation in `node_modules/next/dist/docs/` before using unfamiliar or version-sensitive APIs. Follow installed-version docs and deprecation notices.

Do not duplicate an existing component or introduce new magic colors/spacing if the project already has tokens.


## 3. Design Workflow (UI/UX Pro Max)

For substantial new UI/page design, start by identifying:
- Product/page type and user goal (TMS dashboard, admin page, task detail, employee workflow, form, etc.).
- Users and their roles, especially what SA1, SA2, Admin, Leader, and Employee are permitted to see/do.
- Industry/context, visual tone, relevant style keywords, data density, and responsive requirements.
- Existing visual language and stack (this project: Next.js/React/TypeScript; use the installed styling and component approach).

Use the bundled design-search utility and data when it materially helps choose or validate a design system. Search relevant domains (product, style, color, typography, landing, chart, UX, React, web, prompt) and the appropriate stack (`nextjs`, `react`, or `shadcn` as applicable). Do not run a search ritual for tiny edits or when existing project tokens/components already answer the design question.

When proposing a new page or visual system, consider pattern/layout, style, palette, typography, effects, and anti-patterns together. Keep the result consistent with the existing TMS unless the user requests a redesign.


## 4. UI Quality and Accessibility Priorities

Priority order:
1. Accessibility and semantic correctness.
2. Touch and interaction quality.
3. Performance.
4. Responsive layout.
5. Typography and color.
6. Motion and animation.
7. Style consistency.
8. Charts/data visualization clarity.

### Accessibility
- Normal text contrast should meet at least 4.5:1 where applicable.
- Provide visible focus states; never remove outlines without a visible replacement.
- Keyboard navigation order must match the visual order.
- Meaningful images need descriptive alt text; decorative images use empty alt.
- Icon-only buttons need specific accessible names; icons should be hidden from assistive tech when redundant.
- Inputs need visible labels and appropriate type, name, and autocomplete.
- Use semantic HTML first; add ARIA only when native semantics are insufficient.
- Do not rely on color alone to communicate status.
- Respect `prefers-reduced-motion`.

### Interaction
- Interactive elements must be actual buttons or links, not clickable `div`s.
- Use `<button>` for actions and `<a>`/Next.js `Link` for navigation.
- Forms should use form semantics so Enter submits correctly.
- Provide clear hover, active, disabled, pending, success, and error feedback as relevant.
- Prevent double submission while a request is pending.
- Destructive actions need confirmation or undo when appropriate; after removal, move focus sensibly.
- Prefer stable color/opacity feedback; avoid hover animations that cause layout shifts.
- Touch targets: aim for at least 44x44 CSS px for primary touch controls; do not make critical controls smaller than practical accessibility guidance.

### Visual consistency
- Use existing theme colors/tokens instead of hardcoded values when available.
- Use one consistent icon library already installed (prefer the project's existing SVG icon set); do not use emoji as interface icons.
- Keep icon sizes and viewBox conventions consistent.
- Keep typography readable; body text on mobile should generally be at least 16px.
- Use consistent container widths, spacing, layering/z-index, and borders across related screens.
- Avoid overusing glassmorphism, gradients, shadows, and decorative effects. Choose styles appropriate to the product and maintain readability.


## 5. Plan States Before Building

For every UI that displays data or accepts input, consider and implement the relevant states:
- Loading: skeleton/placeholder or status text; avoid layout shift; expose busy state where appropriate.
- Empty: explain why there is no data and what action can help.
- Error: plain-language error and recovery (retry, link, or next step); never console-only.
- Success: confirmation visible and announced where appropriate.
- Pending: show progress and prevent duplicate action while request runs.
- Long/odd content: handle long names, emails, IDs, words, and large values without breaking layout.
- Boundary counts: ensure 0, 1, and large lists work.
- Partial failure: one item's failure should not unnecessarily break other rows/items.
- Invalid input: show clear validation and preserve user-entered values where safe.

If API calls can fail, handle rejection. Use existing dev mocks/failure controls if available to test the error state.


## 6. React and Data Patterns

- Derive values (filtered/sorted lists, computed labels) during render rather than syncing them into separate state with effects.
- Use effects for external synchronization (fetching, subscriptions, timers), not for reacting to your own state when event handlers or derived state suffice.
- Fetching in effects must clean up stale requests (AbortController or equivalent) and account for Strict Mode. Prefer existing query libraries/server components/data patterns where the project already uses them.
- Do not define component functions inside another component; avoid accidental remounting and state/focus loss.
- Prefer composition and clear variants over growing boolean-prop combinations.
- Keep shareable/reloadable filters, tabs, search, and pagination in URL state when consistent with existing app conventions.
- Do not memoize or virtualize blindly. Use it for measured performance needs or clearly large data sets.
- Do not introduce new state-management or fetching libraries without asking.


## 7. Responsive Layout and Content Resilience

- Check mobile width first (around 375px), then expand to tablet and desktop.
- Prevent horizontal scrolling unless the content is an intentionally scrollable data grid/table with an accessible alternative.
- Flex/grid children containing text often need `min-width: 0`.
- Long strings should wrap (`overflow-wrap`) or be intentionally truncated with the full value available through an appropriate detail/title mechanism.
- Reserve space for images and asynchronous content to avoid layout shift; specify dimensions/aspect ratio.
- Test relevant breakpoints (at least mobile and desktop; use the project's established breakpoint system).
- Ensure fixed/sticky headers, sidebars, dialogs, and floating elements do not obscure content or focus.


## 8. TMS-Specific Frontend Safety

- Preserve existing role and permission behavior for SA1, SA2, Admin, Leader, and Employee. Do not assume a UI-hidden action is secure; backend authorization remains authoritative.
- Do not expose task, project, employee, or report data to roles that should not see it.
- Reuse existing task/project/employee forms, status components, report views, notification patterns, and API contracts wherever possible.
- WhatsApp-related frontend changes must remain consistent with the server's source of truth. Do not fabricate a status from a sent notification; show only backend-confirmed task/message state.
- Do not alter database schema, backend APIs, auth rules, or WhatsApp workflow when asked for a frontend-only task unless explicitly approved.
- If a feature's role visibility or workflow is unclear, inspect the code and ask rather than guessing.


## 9. Verification

Run relevant checks, reading the output rather than assuming success:
1. Run the available typecheck/lint/test scripts relevant to the changed code.
2. Run build when appropriate and practical.
3. If browser tooling is available, open the relevant page in a real browser within the authorized scope. Start a local dev or preview server only when necessary for the requested task and authorized under the root `AGENTS.md`. If startup is outside scope, use source inspection and available non-mutating checks. Report browser verification only if you actually inspected the page in a browser.
4. Inspect at mobile (~375px) and desktop (~1280px); check visual layout, overflow, console errors, labels, image dimensions/alt, and keyboard focus order.
5. Exercise unhappy paths: empty search/results, invalid input, API failure, last item removal, keyboard-only use, loading/pending state, and relevant permission cases.
6. Inspect screenshots visually; screenshots merely existing is not verification.
7. Clean temporary screenshots/audit artifacts or ensure they are ignored by Git.

Use the UI audit script bundled with this skill if it exists and its dependencies are available. From the TMS project root, the intended relative location is `.agents/skills/frontend/scripts/`. First inspect the script and its README/usage before running it. Only point browser-audit tools at the local development/preview server for this project. Do not execute scripts from this skill without inspecting them first. If Playwright or other dependencies are missing, report that and do not silently skip browser checks.


## 10. Report Back

When finishing frontend work, briefly report:
- What changed and which existing components/tokens/patterns were reused.
- States implemented (loading, empty, error, pending, success, edge cases).
- Checks actually run and results, including browser/screenshot review if performed.
- What could not be verified and any deliberate follow-ups.

Never say “works” or “done” based only on typecheck/build if browser behavior was not inspected.


## 11. Common Red Flags

Stop and correct if:
- A new button/input/component duplicates an existing project component.
- API errors are only written to console.
- Icon-only controls have no accessible name.
- A clickable non-semantic element is used for an action.
- `useEffect` copies props/state into redundant state.
- Destructive action occurs without confirmation/undo where appropriate.
- Mobile layout has horizontal overflow or content is hidden behind fixed elements.
- New dependencies are added without asking.
- UI is declared complete without opening it in a browser, or verification is overstated.
- Frontend changes bypass, weaken, or misrepresent existing authorization or backend data.

## 12. Skill Assets and Usage

This skill's supporting files (design-search scripts, data, and references) live alongside this `SKILL.md` under `.agents/skills/frontend/`. Preserve these assets when copying/updating the skill. The design-search utility is a reference aid; it does not override the project's actual installed framework version, components, tokens, or architecture.
