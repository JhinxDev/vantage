# Changelog

All notable changes to Vantage are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.6.0 - 2026-12-30

A rework of the whole app: a new interface, a server that checks every item in turn and says honestly how old each price is, and a more careful browser extension.

### Added
- **Price age everywhere:** every item shows when its price was last confirmed. Overview warns when prices are more than three days old, says why, and offers the quickest way to update them.
- **New interface:** one overview with a table of everything you track and 90-day price lines, list and detail pages for items, comparisons and eBay hunts, one place for all settings, dark, light and automatic appearance, and an address for every page.
- **Background jobs:** checking all prices, comparing all items and searching the radar now start at once and report progress (`GET /api/jobs`).
- **Command line:** `vantage` covers items, tracking, price checks, hunts, radar, alerts, jobs and settings, all with `--json`.
- **MCP:** `vantage_job_status` follows a running job.
- **Browser extension:** an optional background check of your Amazon cart (off until you turn it on), a clearer popup, and a notice in Vantage when a newer version is ready.
- **Demo data:** `npm run demo` starts Vantage with made-up products, and `npm run test:ui` uses every page and function in a real browser.

### Fixed
- Price checks always tried the same few items first and never reached the rest. They now start with the item that has waited longest.
- A refused check no longer counts as an update of the price.
- Price charts and scores no longer freeze on the oldest readings of an item.
- Hiding a deal works, and lasts until the price drops further.
- A price of 0 is never stored. Existing ones are removed on the first start.
- Checking the price of an archived or bought item no longer puts it back on the list.
- "All-time low" needs real long-term data. Vantage no longer claims it after a few days of its own readings.
- An empty or half-loaded cart page no longer archives your items, and neither does the cart of another country's Amazon.
- Syncing no longer waits on a price history site that refuses the server. It is asked again after six hours.
- An alert no longer goes out for a price that is more than three days old.
- "Stay quiet" on an item now also holds back its eBay alerts, and so does buying or archiving it.
- Quiet hours now hold back every kind of alert, and one that was held is sent afterwards if the deal is still there. The same goes for an alert that Discord was too busy to take or that could not reach it.
- One deal is announced once, also when it is in the cart and in Saved for later.
- An item you archive stays archived while it is still in your cart. Taking it out and adding it again brings it back.
- Your eBay watchlist opened on another eBay site no longer doubles or archives items.
- Pasting a link you already track no longer changes its stock or its Prime mark, and an item you track again after it left your cart is no longer archived at the next sync.
- All alerts of an item are shown, and a repeated held-back alert is counted instead of listed again.

### Security
- Other websites can no longer send changes to Vantage through your browser.
- Added a content security policy and the usual protective headers, limits on request size, and proper checks of every value the API accepts.

### Changed
- API errors use matching status codes and carry a `code`. `POST /api/sync/refresh-all`, `/api/radar/scan` and `/api/compare/scan-all` answer 202 at once. Add `?wait=1` for the old behaviour.
- The database is upgraded on the first start, after a backup is written next to it.
- Extensions before 0.6.0 still add and update items, but no longer archive any, because they cannot tell whether they saw the whole list.
- Pages and data are compressed and cached, and fonts are served by Vantage itself.
- **Dependency Updates & README Header:** Updated `typescript` to `7.1.2`, `playwright` to `1.66.1`, and `lucide-react` to `1.94.0`, and brought the README header in line with the public repository standard.

## 0.5.2 - 2026-12-22

### Fixed
- **Variant & Shield Accessory Tightening (`src/collectors/cross-market.ts`):** Rejects `splash shield`, `spill guard`, `guard cover`, `drip tray`, `venus`, conflicting size/tier variants (`mini`, `lite`, `nano`, `micro`, `pocket` when absent from Amazon title), missing `SE` edition on `Cricut EasyPress SE`, and missing `GilletteLabs` sub-brand on `GilletteLabs` items. Re-runs `cross_market_strict_v3_migrated` automatically on startup.

## 0.5.1 - 2026-12-22

### Fixed
- **Strict Exact-Item Identity Gate (`src/collectors/cross-market.ts`):** Parallel eBay Canada comparisons now enforce mandatory brand, model/SKU (ignoring measurement specs like `35K`, `300mA`, `4K@60Hz`), version (`V3` vs `V2`), product-line (`Viper`, `Pro`, `EasyPress`, `Dockstream`, `RFID`, `Artemis`, `KVM`, `PDU`), and core product-type matching, rejecting conflicting SKUs, defect/missing-part warnings (`no dongle`, `read cond`, `as is`, `untested`), and universal accessory/consumable mismatches (`filter`, `refill`, `vinyl`, `htv`, `air chuck`, `splitter`, `glove`, `after shave`, `remote control`, `air mouse`) with a minimum `70/100` relevance gate.
- **Sharper Derived Queries & UI Transparency:** Kept `"pro"` out of stop words, stripped spec noise and punctuation collisions, generated tight SKU-first queries (e.g., `Casio LK-S450`, `Honeywell HWC778BC`, `MSI Pro MP161E6`, `Kiprim LD50E`, `Razer Viper V3 Pro SE`), and added a `Strict match:` identity chip inside **Amazon vs eBay**.
- **eBay Fallback & Sponsored Ad Cutoff (`extension/lib/parsers.js`):** Stopped `parseEbaySearchPage` immediately at eBay's `"Results matching fewer words"` (`srp-river-answer--REWRITE_START`) divider and skipped sponsored cards inside main results.
- **Out-of-Stock `$0` Amazon Price Fix (`src/tax.ts`):** `computeAmazonAllIn` now requires `> 0` prices so unavailable `$0` items never display bogus shipping-only totals like `$8.04`.
- **Automatic False-Positive Purge Migration (`src/db.ts`):** Added idempotent `migrateCrossMarketStrictV2` on startup to upgrade existing queries, purge legacy mismatched rows, and clear stale false-positive alert cooldowns.

## 0.5.0 - 2026-12-22

### Added
- **Parallel Amazon Cart & Saved vs. eBay Canada Comparison (`Amazon vs eBay`):** Every active Amazon Cart and Saved for Later item automatically links to a clean, editable parallel eBay Canada search query (`cross_market_links` and `cross_market_matches` tables), ranking matches head-to-head by true all-in checkout cost.
- **Canadian Taxes & Landed Fees Engine (`src/tax.ts`):** Added all 13 Canadian province/territory tax rates plus Custom %, an eBay tax toggle (for tax-exempt private sellers), cross-border import/customs fee parsing and optional buffer %, and non-Prime Amazon shipping (< $35 CAD), recalculating every comparison live when settings change.
- **Smart Steal Winner Alerts & Cross-Surface Highlighting:** eBay Canada matches only earn **eBay Steal** status and fire Discord embeds (with full Amazon vs. eBay tax/fee breakdowns) when they beat Amazon's all-in price AND represent a genuine deal against the normal all-in baseline (80/100+ with >=15% below normal, or custom target price hit), honoring quiet hours and 7-day cooldowns. Added `eBay Beats Amazon Right Now` on **Overview**, `Parallel eBay Canada Check` inside **Cart & Watchlist**, and tax controls in **Alerts & Discord**.
- **Hybrid Scanning & Extension Queue Sweep (`v0.5.0`):** Supports unattended 24/7 eBay Browse API polling when credentials are set, plus a zero-API **Sweep Amazon vs eBay** background single-tab queue runner in the Companion Extension popup with live progress and stop control.
- **4 New MCP Tools (22 Total) & Scriptable CLI:** Added `vantage_list_comparisons`, `vantage_get_comparison`, `vantage_update_comparison`, and `vantage_scan_comparisons` to `/mcp` and `vantage mcp`, plus `vantage compare list|get|scan` and `vantage settings` CLI commands with `--json`.

## 0.4.0 - 2026-12-19

### Changed
- **Vite 8 & `@vitejs/plugin-react` 6 Upgrade:** Upgraded `vite` from 6.x to `^8.4.4` and `@vitejs/plugin-react` from 4.x to `^6.3.1` together to satisfy peer dependency coupling cleanly.

## 0.3.1 - 2026-12-18

### Fixed
- **Strict 80/100+ Deal Score Gate for Steals:** Tightened `scoreItemDeal` and `evaluateAlertDecision` so `steal` tier classification and `Strict (Steals Only)` Discord alerts only trigger at a **Deal Score of 80/100+** (or when your explicit custom Target Price is hit), stopping shallow All-Time Lows and moderate drops below 80/100 from firing noisy alerts.
- **eBay Canada Hunts 80/100+ Parity:** Updated `evaluateEbayHuntListings` to compute `dealScore` before assigning `dealTier`, requiring `80/100+` (or an explicit Hunt Target Price hit) for `steal` classification and Discord Hunt alerts.
- **Dashboard & Documentation Alignment:** Updated threshold descriptions in **Alerts & Discord**, **Overview**, **Cart & Watchlist**, and `README.md`, and eliminated the duplicate `"Free shipping · Free shipping"` label in **eBay Canada Hunts**.

## 0.3.0 - 2026-12-16

### Added
- **Full-Lifetime Amazon Price History Graphs (Keepa):** Added a caching PNG proxy (`GET /api/items/:id/history-chart?range=all|365|90&theme=dark|light`) backed by Keepa's zero-API-key chart feed plus `All-Time`, `1 Year`, `90 Days`, and `My Snapshots` tabs inside **Cart & Watchlist** for every Amazon item.
- **eBay Canada Deal Hunts:** Added keyword + code-word product Hunts (`ebay_hunts` and `ebay_hunt_listings` tables) with Canada-only filtering (`LH_PrefLoc=1` / `itemLocationCountry:CA`), condition and Buy-It-Now/Auction filters, junk-word exclusions, live Canada Market Median calculation, Steal/Strong/Fair scoring, Discord steal alerts, and one-click promotion to tracked items.
- **Zero-API-Key eBay Search Sync + Optional 24/7 Browse API:** Updated `extension/lib/parsers.js` and `extension/content/ebay.js` to parse eBay search results (`.srp-results li.s-card` and `li.s-item`) automatically on Hunt links or manually via **Sync Current Tab**, alongside optional eBay Developer Browse API credentials for scheduled background scans.
- **4 New MCP Tools (18 Total):** Added `vantage_list_ebay_hunts`, `vantage_create_ebay_hunt`, `vantage_get_ebay_hunt`, and `vantage_research_ebay_hunt` to both Streamable HTTP (`/mcp`) and stdio (`vantage mcp`).

### Fixed
- **Stale eBay Watchlist Action Links:** Filtered non-product action text such as `"View relisted item"` out of `parseEbayWatchlistPage` and purged legacy null-price placeholder watchlist rows during startup database hygiene.

## 0.2.1 - 2026-12-16

### Fixed
- **Amazon & eBay Stock Detection:** Narrowed `parseAmazonProductHtml` out-of-stock matching to inspect `#availability` / `#outOfStock` (or script-stripped visible text when no price is present) instead of scanning raw embedded JS localization strings (`a11ySizeUnavailabilityText`), and stripped `<script>`/`<style>` blocks before eBay out-of-stock text fallback when JSON-LD does not already confirm `InStock`.

## 0.2.0 - 2026-12-16

### Added
- **Built-in MCP Server (Streamable HTTP + Stdio):** Added zero-dependency JSON-RPC 2.0 MCP support via `POST /mcp` (with optional `VANTAGE_MCP_REQUIRE_AUTH=true` Bearer protection) and `vantage mcp` / `npm run mcp` (supporting both remote `VANTAGE_URL` proxy mode and local SQLite mode), exposing 14 tools for items, target prices, refreshes, Deal Radar rules/deals, alerts, and sync logs.
- **MCP Setup Card:** Added a copyable `/mcp` endpoint panel inside **Extension & Sync**.

### Fixed
- **Clean Amazon Titles & Thumbnails:** Updated the companion extension (`extension/lib/parsers.js`), live collectors (`src/collectors/amazon.ts`), and database startup hygiene to strip trailing `"Opens in a new tab"` accessibility text, deduplicate `.a-truncate-full`/`.a-truncate-cut` concatenation, and reject `loadIndicators` / `.gif` loading spinners in favor of real product images.
- **Resilient eBay Watchlist Sync:** Rewrote `parseEbayWatchlistPage` with an anchor-first `/itm/<id>` card walker (ignoring carousels and page chrome), added `MutationObserver` + staged hydration retries in `extension/content/ebay.js`, broadened `/mye/*` manifest URL matches, and prevented transient empty hydration reads from archiving active watchlist items.
- **Honest Day-1 Deal Scoring:** Items with fewer than 2 observed days and no external historical baseline now report `unknown` (`Building price history baseline`) instead of treating a single initial snapshot as a 90-day median (`mediocre`), while still triggering `steal` alerts if a custom target price is met.

## 0.1.2 - 2026-12-16

### Improved
- **Sidebar Polish & Version Placement:** Removed the sub-label underneath the top-left `Vantage` wordmark and moved the `v0.1.2 · <region>` indicator cleanly into the sidebar footer.
- **Live RedFlagDeals Atom & Camel Top Drops Support:** Upgraded `parseRedFlagDealsRss` to parse RedFlagDeals' live Atom `<entry>` XML feeds (with `<media:thumbnail>` images) alongside RSS 2.0 `<item>` feeds, improved Camel Top Drops current-price extraction (`to $X`), and added Camel ASIN promotion when tracking Radar deals.
- **Sidebar Views Consistency:** Synced `Alerts & Discord` form state cleanly when `/api/settings` updates, removed duplicate `+ Add URL` action in `Cart & Watchlist`, added 1-click starter keyword presets in `Deal Radar`, and added live API Token / Discord Webhook status indicators in `Extension & Sync`.

## 0.1.1 - 2026-12-16

### Fixed
- **Companion Extension Popup Persistence:** Persist Server URL and API token drafts on input and save final credentials to `chrome.storage.local` *before* invoking `chrome.permissions.request()` so Chrome/Edge closing the popup on the permission prompt never wipes saved settings.
- **Bearer Token Verification Endpoint:** Added `GET /api/sync/verify` so the companion extension popup verifies both server reachability and API token validity immediately on open and save.

## 0.1.0 - 2026-12-16

### Added
- Initial public release of **Vantage**, a self-hosted Amazon & eBay deal tracker with zero server-side marketplace credentials.
- **Companion Browser Extension (Chrome/Edge MV3):** Syncs Amazon Cart, Amazon Saved for Later, and eBay Watchlist over Bearer-authenticated HTTPS, plus 1-click **Track This Page** on any product listing.
- **$0/mo Hybrid Price Intelligence:** SQLite (`node:sqlite`, WAL mode) price, clippable-coupon, and shipping history paired with CamelCamelCamel historical baselines and polite jittered background refreshes.
- **Anti-Mediocre Deal Scoring Engine:** Scores effective landed price against All-Time Low and 90-day median rather than inflated strike-through MSRP claims, defaulting to `Strict (Steals Only)` with customizable target prices and 7-day alert cooldowns.
- **Keyword Deal Radar:** Polls RedFlagDeals Hot Deals, CamelCamelCamel Top Drops, and eBay search feeds against custom keyword rules with include/exclude terms, price caps, and minimum drop thresholds.
- **Discord Webhook Alerts:** Rich embeds showing landed price breakdowns, trigger reasons, Deal Score, thumbnail, and direct links, with masked webhook storage, `Send Test Alert`, Quiet Hours, and an auditable Alert Log.
- **Carbon Bento Dashboard:** Dark-first responsive web UI (with light-mode parity), Master-Detail Cart & Watchlist inspector, interactive SVG price history charts, and `Cmd/Ctrl+K` quick jump.
- **Docker & Release Automation:** Multi-stage `node:24-bookworm-slim` image published to `ghcr.io/jhinxdev/vantage`, plus packaged `vantage-extension.zip` served from `/api/extension/download` and attached to GitHub Releases.
