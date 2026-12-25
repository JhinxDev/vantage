<p align="center">
  <img src="docs/vantage-logo.svg" width="88" height="88" alt="Vantage" />
</p>

<h1 align="center">Vantage</h1>

<p align="center">
  <strong>Track real Amazon &amp; eBay steals, not fake MSRP discounts.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-e11d48?style=flat-square" alt="License: MIT" /></a>
  <a href="https://github.com/JhinxDev/vantage/releases/latest"><img src="https://img.shields.io/github/v/release/JhinxDev/vantage?color=6366f1&style=flat-square" alt="Latest Release" /></a>
  <img src="https://img.shields.io/badge/Node-24%2B-3b82f6?style=flat-square" alt="Node 24+" />
  <img src="https://img.shields.io/badge/Extension-Chrome%20%26%20Edge%20MV3-8b5cf6?style=flat-square" alt="Chrome & Edge MV3 Extension" />
  <img src="https://img.shields.io/badge/MCP-22%20Tools-10b981?style=flat-square" alt="22 MCP Tools" />
  <a href="https://github.com/JhinxDev/vantage/actions/workflows/ci.yml"><img src="https://github.com/JhinxDev/vantage/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/JhinxDev/vantage/actions/workflows/docker-publish.yml"><img src="https://github.com/JhinxDev/vantage/actions/workflows/docker-publish.yml/badge.svg" alt="Publish container image (GHCR)" /></a>
</p>

<p align="center">
  <a href="#quick-start-docker">Quick Start</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#interface-tour">Interface Tour</a> ·
  <a href="#companion-extension-setup-chrome--edge">Companion Extension</a> ·
  <a href="#mcp-server-ai-agent-integration">MCP Server</a> ·
  <a href="#environment-variables">Configuration</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

**Vantage** is a self-hosted Amazon and eBay deal tracker built around one core rule: never hand your retail session cookies to a server, and never ping Discord over fake "20% off list price" banners. Start with one lightweight Docker container backed by SQLite, sync your live cart or watchlist through the companion browser extension, compare Amazon Cart/Saved items against eBay Canada all-in with taxes and fees, and inspect full-lifetime Amazon price history before you buy. Built by a solo developer; report edge cases or bugs on [GitHub Issues](https://github.com/JhinxDev/vantage/issues).

<div align="center">
  <img src="docs/screenshots/overview.png" alt="Vantage Overview showing tracked items, active steals, and 14-day cart value history" width="960" />
  <p><em>Actual interface seeded with sample hardware data. Steals trigger only on real All-Time Low, 90-day median drops, or custom target prices.</em></p>
</div>

---

## How It Works

- **Zero marketplace credentials on your server:** A lightweight Chrome and Edge Manifest V3 companion extension reads your live **Amazon Cart**, **Saved for Later**, **eBay Watchlist**, and **eBay search results** inside your browser and sends structured snapshots over Bearer-authenticated HTTPS.
- **Real landed price math:** Scores items on **effective landed price** (`listed price - clippable coupon + shipping`) instead of inflated strike-through MSRP claims.
- **Full-lifetime Amazon price charts (`$0/mo`):** Proxies Keepa price history graphs (`All-Time`, `1 Year`, `90 Days`) matched to dark and light themes alongside local SQLite snapshots.
- **eBay Canada Deal Hunts:** Search any product with required code words, junk-word exclusions (`box only`, `for parts`, `broken`), and **Canada Only** seller/shipping filters (`LH_PrefLoc=1` / `itemLocationCountry:CA`) to calculate live Canada Market Median pricing and spot underpriced Buy It Now or auction listings.
- **Keyword Deal Radar:** Polls RedFlagDeals Hot Deals and CamelCamelCamel Top Drops against custom include/exclude keyword rules with price caps and minimum community score filters.
- **Anti-mediocre Discord alerts:** Defaults to **Strict (Steals Only)** with rich embeds, custom quiet hours, and a 7-day cooldown per item unless the price drops an additional 5% or `$5`.
- **Parallel Amazon vs. eBay Canada comparison:** Every Amazon Cart and Saved for Later item automatically gets a clean parallel eBay Canada search with Canadian province tax rates (all 13 provinces/territories + Custom %), parsed import/customs fees, working-condition defaults (excluding parts/broken/box-only), a 1-click extension Queue Sweep, and strict **eBay Steal** Discord alerts when eBay beats Amazon all-in AND normal baseline value.
- **Built-in MCP server (22 tools):** Exposes items, target prices, refreshes, Amazon vs eBay comparisons, eBay Canada Hunts, Deal Radar rules, and Discord alerts over Streamable HTTP (`/mcp`) and local stdio (`vantage mcp`), plus scriptable CLI commands (`vantage compare list|get|scan --json`).
- **Multi-region ready:** Supports `CA` (`amazon.ca` / `ebay.ca`), `US` (`amazon.com` / `ebay.com`), `UK` (`amazon.co.uk` / `ebay.co.uk`), `DE`, and `FR`.

```text
+--------------------------------------+     HTTPS + Bearer Token     +---------------------------------------+
| Chrome / Edge MV3 Extension          | ---------------------------> | Vantage Server (Docker / Node 24)     |
| - Reads Amazon Cart & Saved          |                              | - React 19 Carbon Bento Dashboard     |
| - Reads eBay Watchlist & .ca Search  |                              | - SQLite (WAL) Price & Hunt History   |
| - 1-click "Track This Page"          |                              | - Keepa Lifetime Graph Cache Proxy    |
+--------------------------------------+                              | - Scoring Engine + Keyword Radar      |
                                                                      | - Streamable HTTP & Stdio MCP (/mcp)  |
                                                                      +-------------------+-------------------+
                                                                                          |
                                                                                          v
                                                                               Rich Discord Webhook Embeds
```

---

## Interface Tour

| Cart & Watchlist + Lifetime Keepa History | eBay Canada Deal Hunts |
| :---: | :---: |
| <img src="docs/screenshots/cart-watchlist.png" alt="Cart and Watchlist Master-Detail view with full-lifetime Keepa price history chart" /> | <img src="docs/screenshots/ebay-hunts.png" alt="eBay Canada Hunts view with Canada Market Median and ranked Steal listings" /> |
| *Master-Detail inspector with landed coupon math and All-Time / 1Y / 90D Keepa charts.* | *Code-word product hunts filtered to Canada sellers with instant Market Median scoring.* |

<div align="center">
  <img src="docs/screenshots/deal-radar.png" alt="Deal Radar view with keyword rules and RedFlagDeals / CamelCamelCamel Top Drops feed" width="840" />
  <p><em>Keyword Deal Radar matching RedFlagDeals Hot Deals and CamelCamelCamel Top Drops with one-click item tracking.</em></p>
</div>

---

## Quick Start (Docker)

1. Save [`compose.yaml`](compose.yaml) (or pull `ghcr.io/jhinxdev/vantage:latest`):

```yaml
services:
  vantage:
    image: ghcr.io/jhinxdev/vantage:latest
    container_name: vantage
    restart: unless-stopped
    environment:
      VANTAGE_DEFAULT_REGION: CA
      VANTAGE_DEFAULT_CURRENCY: CAD
      TZ: America/Toronto
    volumes:
      - ./data:/data
    ports:
      - "4720:4720"
```

2. Start the container and open `http://localhost:4720` (or place it behind your HTTPS reverse proxy):

```sh
docker compose up -d
```

3. Open **Alerts & Discord** to save your Discord webhook URL and send a test embed.
4. Open **Extension & Sync** to generate an API token and download the companion browser extension ZIP (`/api/extension/download` or from [GitHub Releases](https://github.com/JhinxDev/vantage/releases)).

---

## Companion Extension Setup (Chrome & Edge)

1. Download `vantage-extension.zip` from **Extension & Sync** inside your Vantage dashboard (or from [GitHub Releases](https://github.com/JhinxDev/vantage/releases)) and unzip it, or point directly to `extension/` from a local clone.
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, and click **Load unpacked**.
3. Open the **Vantage** toolbar popup, enter your Server URL (for example `https://deals.example.com` or `http://localhost:4720`) and the API Token generated in **Extension & Sync**, then click **Save & Test**.
4. Visit your **Amazon Cart**, **eBay Watchlist**, or launch any **Research on eBay.ca** hunt link from the dashboard to sync live snapshots automatically.

---

## Deal Scoring & Alert Presets

Every tracked item receives an explainable **0 to 100 Deal Score** based on proximity to All-Time Low, drop depth below its 90-day median landed price, active clippable coupons, and eBay auctions ending soon below typical market value.

| Preset | When Discord Alerts Fire |
| --- | --- |
| **Strict (Steals Only)** *(default)* | Deal Score >= 80/100 (or your custom target price hit). Shallow All-Time Lows and minor drops below 80/100 are ignored. |
| **Strong Deals** | Deal Score >= 65/100 (or your custom target price hit) |
| **Target Price Only** | Only when landed price drops at or below your custom target price |
| **Muted** | Records price history silently without sending Discord webhooks |

To avoid alert fatigue, Vantage enforces a **7-day cooldown** per item (configurable in **Alerts & Discord**), bypassed only if the price drops an additional **5% or $5** lower than the previous alert.

---

## MCP Server (AI Agent Integration)

Vantage ships a zero-dependency **Model Context Protocol (MCP)** server so coding agents and desktop assistants (Antigravity, Claude, Codex, Cursor) can inspect items, configure target prices, create eBay Canada Hunts, scan Deal Radar feeds, and check Discord delivery logs.

### Option A: Streamable HTTP (`/mcp`)

```json
{
  "mcpServers": {
    "vantage": {
      "url": "https://deals.example.com/mcp"
    }
  }
}
```

Set `VANTAGE_MCP_REQUIRE_AUTH=true` on the server if you want `/mcp` requests to require `Authorization: Bearer vtg_...` when exposed outside a private network.

### Option B: Stdio (`vantage mcp` / Remote Proxy)

```json
{
  "mcpServers": {
    "vantage": {
      "command": "node",
      "args": ["/path/to/vantage/dist/server/cli.js", "mcp", "--url", "https://deals.example.com"]
    }
  }
}
```

Omit `--url` to operate directly against your local `VANTAGE_DATA_DIR` SQLite database (`npm run mcp`).

### Exposed MCP Tools (22)

`vantage_overview` · `vantage_list_items` · `vantage_get_item` · `vantage_track_url` · `vantage_update_item` · `vantage_refresh_item` · `vantage_refresh_all` · `vantage_list_comparisons` · `vantage_get_comparison` · `vantage_update_comparison` · `vantage_scan_comparisons` · `vantage_list_ebay_hunts` · `vantage_create_ebay_hunt` · `vantage_get_ebay_hunt` · `vantage_research_ebay_hunt` · `vantage_list_radar_rules` · `vantage_create_radar_rule` · `vantage_scan_radar` · `vantage_list_radar_deals` · `vantage_triage_radar_deal` · `vantage_list_alerts` · `vantage_list_sync_events`

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `VANTAGE_HOST` | `0.0.0.0` | Bind address for the HTTP server |
| `VANTAGE_PORT` | `4720` | HTTP port exposed by the server |
| `VANTAGE_DATA_DIR` | `./data` | Directory where `vantage.sqlite` is stored (`/data` in Docker) |
| `VANTAGE_DEFAULT_REGION` | `CA` | Default marketplace region (`CA`, `US`, `UK`, `DE`, `FR`) |
| `VANTAGE_DEFAULT_CURRENCY` | `CAD` | Default currency code (`CAD`, `USD`, `GBP`, `EUR`) |
| `VANTAGE_TAX_PROVINCE` | `ON` | Default Canadian province tax preset (`QC`, `ON`, `BC`, `AB`, etc. or `CUSTOM`) |
| `VANTAGE_CHECK_INTERVAL_MINUTES` | `240` | Background price refresh cadence in minutes |
| `VANTAGE_RADAR_INTERVAL_MINUTES` | `45` | Keyword Deal Radar and eBay API Hunt scan cadence in minutes |
| `VANTAGE_MCP_REQUIRE_AUTH` | `false` | Require `Bearer` API token on `/mcp` requests when `true` |
| `VANTAGE_LOG_LEVEL` | `info` | Log verbosity (`debug`, `info`, `warn`, `error`) |
| `TZ` | `UTC` | Container timezone used for quiet hours and logs |
| `EBAY_CLIENT_ID` | *(optional)* | Optional eBay Browse API client ID for 24/7 background eBay Canada Hunts |
| `EBAY_CLIENT_SECRET` | *(optional)* | Optional eBay Browse API client secret |

---

## Local Development

Node.js 24+ and npm 10+ are required (`node:sqlite` and `node:test` are built in):

```sh
git clone https://github.com/JhinxDev/vantage.git
cd vantage
npm install
npm run typecheck
npm test
npm run build
npm start
```

Read [Contributing](CONTRIBUTING.md), [Security Policy](SECURITY.md), and the [Changelog](CHANGELOG.md) for development checks and release details.

## License

[MIT](LICENSE)
