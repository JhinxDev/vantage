# Vantage design

Updated: 2026-12-29 (0.6.0)

Vantage is a tool someone opens for half a minute to answer one question: is anything worth buying, and can I trust the price? Every screen puts that answer first and keeps the evidence one click away.

## Principles

1. **Say how old a price is.** A price without its age is a claim the app cannot back. Old prices are marked in words and color on every list, and the page says how to fix them.
2. **Facts before decoration.** Lists, tables and one line per item. No hero numbers, no cards inside cards, no badges that repeat the text beside them.
3. **Plain words.** "Price seen 2 h ago", "Held back", "Cheaper on eBay". No feature names a new user would have to learn.
4. **The whole row is the target.** A row opens its item. Rare actions sit in one menu, never as a toolbar on every row.
5. **The address is the state.** Page, item, tab and filter are in the URL, so reload, back and links work.

## Color

Defined once in `web/src/styles.css` and exposed to Tailwind through `@theme inline`. Components use the token names only.

| Token | Dark | Light | Used for |
|---|---|---|---|
| `canvas` | `#0b0a10` | `#f6f4fa` | Page |
| `surface` | `#15131d` | `#ffffff` | Panels, sidebar, dialogs |
| `raised` | `#1f1c2a` | `#efecf6` | Controls, row hover |
| `hover` | `#292537` | `#e6e1f1` | Control hover |
| `ink`, `ink-2`, `ink-3` | `#f5f3fa`, `#b5b0c4`, `#918ca3` | `#17131f`, `#4b4558`, `#676075` | Text, from main to quiet. All pass 4.5:1 on `surface` |
| `accent` | `#7c3aed` | `#6d28d9` | The one main action, selection, switches |
| `accent-ink`, `line` | `#b8a1ff`, `#9b7bff` | `#6325c4`, `#6d28d9` | Accent as text, chart lines |
| `good` | `#4ade9a` | `#0c7a4d` | Cheaper, confirmed |
| `warn` | `#f5b942` | `#875500` | Old or incomplete |
| `bad` | `#ff6b81` | `#c0233c` | More expensive, failed, destructive |

Green always means cheaper, red always means more expensive or broken. Color never carries meaning alone: an arrow, a word or a label goes with it.

The app icon keeps its own blue and green. It is the brand mark, not part of the interface palette.

## Type

- Inter for everything, self-hosted, with tabular figures. Plus Jakarta Sans 600 only for the word "Vantage".
- Sizes: 12, 13, 14, 16, 20 and 28 px. Body text is 14, supporting text 13, nothing is below 12.
- Monospace only inside `<pre><code>`.

## Layout

- The sidebar is 224 px and folds to a 64 px rail. Below 768 px it becomes a bar at the bottom.
- Content fills the width. `<main>` is a container, and panels react to its width instead of the window's.
- Your items, Amazon vs eBay and eBay hunts are list and detail side by side from 1024 px, and two separate screens below that.
- Panels have a 14 px radius and no border or shadow. Only menus, dialogs and messages float, and only those have a shadow.
- A panel is never placed inside another panel.

## Charts

- Hand-written SVG in `web/src/charts/`. One line, one axis, 2 px stroke, no legend.
- Prices are drawn as steps, because a price holds until it changes. The line runs to today.
- Reference lines (usual, lowest) are dashed and labelled in the plot. They are hidden while an item has never changed price, since they would only repeat the line.
- Hovering, touching or using the arrow keys shows the exact value and time. "Show as a list" gives the same data as a table.

## States

- Loading: grey shapes in the size of the content. Refreshing keeps the old content on screen.
- Empty: what will appear here, and the button that fills it.
- Error: what went wrong in the server's own words, and Try again.
- Background work shows in the sidebar with its progress. The result arrives as one message.
- Anything that cannot be undone asks first. Everything else offers Undo.

## Motion

- 120 to 200 ms with `cubic-bezier(0.23, 1, 0.32, 1)`, for color, opacity and small movements only.
- Nothing that is opened with the keyboard is animated.
- `prefers-reduced-motion` turns movement off.

## Accessibility

- Every control works with the keyboard and shows a visible focus ring. Dialogs and menus keep and return focus.
- Touch targets are at least 44 px below 768 px.
- Icon buttons have a spoken name and a tooltip. Tables use real headers.
- No horizontal scrolling at 390, 768, 1080 and 1440 px.
