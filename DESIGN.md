# Vantage Design System (`DESIGN.md`)

Updated: 2026-12-22

## 1. Visual Direction & Brand Identity

**Vantage** uses a matte **Carbon Bento** dark design system built for high-signal deal triage, price history inspection, and calm daily monitoring. It pairs crisp `12px`/`9px` architectural cards, `1px` inner-lit hairline borders, cobalt primary highlights (`#3B82F6`), and emerald steal indicators (`#10B981`) in a fluid full-width (`w-full`) workspace frame with light-mode parity.

### Brand Mark & Typography Lockup
- **Logo Mark:** Rounded dark surface square housing an upward-converging geometric prism **V** with an emerald signal apex (`web/public/vantage-icon.svg` and `docs/vantage-logo.svg`).
- **Wordmark Typography:** `Plus Jakarta Sans` at weight `600`, tight `-0.025em` tracking.

## 2. Color Tokens (Dark Default + Light Mode Parity)

### Dark Mode (`:root[data-theme="dark"]` / default)
- Canvas background: `#0D0E12` (`--bg-canvas`)
- Sidebar / header chrome: `#101218` (`--bg-sidebar`)
- Primary card surface: `#15171C` (`--bg-surface`)
- Subcard / control fill: `#1B1E26` (`--bg-elevated`)
- Hover surface: `#222631` (`--bg-hover`)
- Hairline border: `rgba(255, 255, 255, 0.08)` (`--border-subtle`)
- Focus / active border: `rgba(255, 255, 255, 0.16)` (`--border-strong`)
- Primary text: `#F4F6FB` (`--text-primary`)
- Secondary text: `#9BA4B8` (`--text-secondary`)
- Muted metadata text: `#6E778B` (`--text-muted`)
- Brand accent: `#3B82F6` (`--accent-primary`, Cobalt)
- Accent hover: `#60A5FA` (`--accent-hover`)

### Light Mode (`:root[data-theme="light"]`)
- Canvas background: `#F4F6FA`
- Primary card / sidebar surface: `#FFFFFF`
- Subcard / input fill: `#EEF1F7`
- Hover surface: `#E3E8F2`
- Hairline border: `rgba(15, 23, 42, 0.08)`
- Focus / active border: `rgba(15, 23, 42, 0.16)`
- Primary text: `#0F172A`
- Secondary text: `#475569`
- Muted text: `#64748B`
- Brand accent: `#2563EB`

### Semantic Status Palette
- Steal / New ATL / Active Sync: `#10B981`
- Strong Deal / Info: `#3B82F6`
- Watching / Coupon / Baseline: `#F59E0B`
- Stale / Throttled / Suppressed: `#F97316`
- Error / Out of Stock: `#F43F5E`

## 3. Typography & Numeric Discipline

- **Wordmark:** `"Plus Jakarta Sans", "Inter", system-ui, sans-serif`
- **UI Sans & Numeric Telemetry:** `"Inter", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
- **Zero Monospace UI Text:** Never apply monospace fonts to KPI numbers, prices, percentages, dates, badges, or labels. Use `font-variant-numeric: tabular-nums` cleanly for numeric alignment, reserving monospace strictly for literal `<pre><code>` configuration snippets.
- **Readable Sizing:** Primary titles and body copy `14px`-`15px`; metadata, labels, and pills `12px`-`13px` minimum.

## 4. Layout & Bento Views

- **Collapsible Navigation Rail (`232px` expanded, `68px` collapsed, slide-in drawer below `md`):**
  - `MONITOR`: Overview, Cart & Watchlist, Amazon vs eBay, eBay Canada Hunts, Deal Radar
  - `AUTOMATION`: Alerts & Discord, Extension & Sync
- **Fluid Full-Width Canvas:** Main workspace fills `w-full` cleanly without artificial narrow centered caps, expanding immediately when the sidebar collapses.
- **Overview:** 4-card KPI strip, Hero `Steals Right Now` panel, `eBay Beats Amazon Right Now` strip when parallel eBay steals exist, and balanced 2-column row (`Cart Value Over Time` SVG chart + `Recent Notable Drops`).
- **Cart & Watchlist:** Master-Detail split pane (`lg:grid-cols-12`) with scannable left rail (`col-span-5`), deep SVG Price History + Keepa charts, compact `Parallel eBay Canada Check` summary card, and Target/Sensitivity Inspector (`col-span-7`).
- **Amazon vs eBay:** 4-card KPI strip, filter/search bar with collapsible `Tax & API` panel, and Master-Detail split pane (`lg:grid-cols-12`) comparing Amazon.ca All-In vs Best eBay Canada All-In with editable queries, condition filters, and ranked listings.
- **Deal Radar:** 2-column split with Keyword Radar Rules on the left and scored incoming deal triage on the right.

## 5. Motion & Accessibility

- Smooth `150ms cubic-bezier(0.16, 1, 0.3, 1)` transitions with `@media (prefers-reduced-motion: reduce)` override.
- `Escape` closes modals and command search (`Cmd/Ctrl+K`); explicit `aria-label` on icon-only buttons.
- Zero horizontal overflow (`scrollWidth <= innerWidth`) across desktop (`1440x900`, `1280x800`) and mobile (`390x844`).
