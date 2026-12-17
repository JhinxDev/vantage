<div align="center">
  <img src="docs/vantage-logo.svg" alt="Vantage" width="72" height="72" />
  <h1>Vantage</h1>
  <p><strong>Self-hosted Amazon &amp; eBay deal tracker that catches real steals instead of fake MSRP discounts.</strong></p>
  <p>Companion browser sync · $0/mo hybrid price intelligence · Anti-mediocre scoring · Keyword Deal Radar · Discord alerts</p>
</div>

---

## Why Vantage?

Most price trackers either require handing your retail session cookies to a server or spam you every time a store invents a fake `"20% off list price"` banner.

**Vantage** solves both cleanly in a single self-hosted container:
- **Zero marketplace credentials on your server:** A lightweight Chrome/Edge Manifest V3 companion extension reads your live **Amazon Cart**, **Saved for Later**, and **eBay Watchlist** locally in your browser and sends structured snapshots to your Vantage instance over Bearer-authenticated HTTPS.
- **Real landed price math:** Scores items on **effective landed price** (`listed price - clippable coupon + shipping`), ignoring fake strike-through list prices.
- **Anti-mediocre alert gating:** Defaults to **Strict (Steals Only)**—alerting Discord only on a Custom Target Price hit, a New All-Time Low, within 3% of All-Time Low paired with >=15% off the 90-day median, or >=25% off the 90-day median.
- **$0/mo hybrid intelligence:** Tracks granular price, coupon, and shipping history in SQLite, renders full-lifetime Amazon price history graphs from listing launch via Keepa (`All-Time` / `1 Year` / `90 Days`), and passively refreshes prices while you browse.
- **eBay Canada Deal Hunts:** Search any product with required code words, junk exclusions, and Canada-only filters (`LH_PrefLoc=1` / `itemLocationCountry:CA`) to compute live Canada Market Median pricing, spot current steals, and watch for drops via your browser extension or optional free eBay Browse API keys.
- **Keyword Deal Radar:** Polls RedFlagDeals Hot Deals, CamelCamelCamel Top Drops, and eBay search feeds against your custom keyword rules.
- **Built-in MCP Server:** Exposes 18 clean AI agent tools over Streamable HTTP (`/mcp`) and local stdio (`vantage mcp`).
- **Multi-region ready:** Supports `CA` (`amazon.ca` / `ebay.ca`), `US` (`amazon.com` / `ebay.com`), `UK` (`amazon.co.uk` / `ebay.co.uk`), `DE`, and `FR`.

---

## Architecture

```text
+-----------------------------------+        HTTPS + Bearer Token        +--------------------------------------+
| Chrome / Edge MV3 Extension       | ---------------------------------> | Vantage Server (Docker / Node 24)    |
| - Reads live Amazon Cart & Saved  |                                    | - React 19 Carbon Bento Dashboard    |
| - Reads live eBay Watchlist       |                                    | - SQLite (WAL) Price & Deal History  |
| - 1-click "Track This Page"       |                                    | - Jittered Background Scheduler      |
+-----------------------------------+                                    | - Deal Scoring + Keyword Radar       |
                                                                         +------------------+-------------------+
                                                                                            |
                                                                                            v
                                                                                 Rich Discord Webhook Embeds
```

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

2. Start the stack and open `http://localhost:4720` (or place it behind your reverse proxy with HTTPS):

```sh
docker compose up -d
```

3. Open **Alerts & Discord** in the dashboard to save your Discord webhook URL and send a test embed.
4. Open **Extension & Sync** to generate an API token and download the companion browser extension ZIP (`/api/extension/download` or from [GitHub Releases](https://github.com/JhinxDev/vantage/releases)).

---

## Companion Extension Setup (Chrome / Edge)

1. Download `vantage-extension.zip` from **Extension & Sync** inside your Vantage dashboard (or from [GitHub Releases](https://github.com/JhinxDev/vantage/releases)) and extract it, or point directly to `extension/` from a local clone.
2. Open `chrome://extensions` (or `edge://extensions`), enable **Developer mode**, and click **Load unpacked**.
3. Click the **Vantage** toolbar icon, enter your Vantage Server URL (e.g., `https://deals.example.com` or `http://localhost:4720`) and the API Token generated in **Extension & Sync**, and click **Save & Grant Permission**.
4. Visit your **Amazon Cart** or **eBay Watchlist**—the extension syncs automatically, or click **Sync Now** / **Track This Page** anytime.

---

## Deal Scoring & Alert Presets

Every tracked item receives an explainable **0 to 100 Deal Score** based on:
- Proximity to All-Time Low (ATL)
- Percentage drop below its 90-day median landed price
- Active clippable coupons or sudden price drops
- eBay auctions ending within 6 hours below typical value

| Preset | When Discord Alerts Fire |
| --- | --- |
| **Strict (Steals Only)** *(default)* | Target price hit, New All-Time Low, within 3% of ATL AND >=15% below 90-day median, or >=25% below 90-day median (Score >= 80) |
| **Strong Deals** | Score >= 65 (within 8% of ATL or >=18% below 90-day median) |
| **Target Price Only** | Only when landed price drops at or below your custom target price |
| **Muted** | Tracks history silently without sending Discord alerts |

To prevent alert fatigue, Vantage enforces a **7-day cooldown** per item (customizable in Settings), bypassed only if the price drops an additional **5% or $5** lower than the previous alert.

---

## MCP Server (AI Agent Integration)

Vantage ships a zero-dependency **Model Context Protocol (MCP)** server so coding agents and assistants (Antigravity, Claude, Codex, Cursor) can inspect your cart/watchlist, track URLs, configure Deal Radar rules, and query Discord alert history directly.

### Option A: Streamable HTTP (`/mcp`)

Point any MCP client with Streamable HTTP support to your running Vantage server:

```json
{
  "mcpServers": {
    "vantage": {
      "url": "https://deals.example.com/mcp"
    }
  }
}
```

Set `VANTAGE_MCP_REQUIRE_AUTH=true` on the server if you want `/mcp` to require an `Authorization: Bearer vtg_...` header using your Extension API token.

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

### Exposed MCP Tools

`vantage_overview` · `vantage_list_items` · `vantage_get_item` · `vantage_track_url` · `vantage_update_item` · `vantage_refresh_item` · `vantage_refresh_all` · `vantage_list_ebay_hunts` · `vantage_create_ebay_hunt` · `vantage_get_ebay_hunt` · `vantage_research_ebay_hunt` · `vantage_list_radar_rules` · `vantage_create_radar_rule` · `vantage_scan_radar` · `vantage_list_radar_deals` · `vantage_triage_radar_deal` · `vantage_list_alerts` · `vantage_list_sync_events`

---

## Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `VANTAGE_HOST` | `0.0.0.0` | Bind address for the HTTP server |
| `VANTAGE_PORT` | `4720` | HTTP port exposed by the server |
| `VANTAGE_DATA_DIR` | `./data` | Directory where `vantage.sqlite` is stored (`/data` in Docker) |
| `VANTAGE_DEFAULT_REGION` | `CA` | Default marketplace region (`CA`, `US`, `UK`, `DE`, `FR`) |
| `VANTAGE_DEFAULT_CURRENCY` | `CAD` | Default currency code (`CAD`, `USD`, `GBP`, `EUR`) |
| `VANTAGE_CHECK_INTERVAL_MINUTES` | `240` | Background price refresh cadence in minutes |
| `VANTAGE_RADAR_INTERVAL_MINUTES` | `45` | Keyword Deal Radar scan cadence in minutes |
| `VANTAGE_MCP_REQUIRE_AUTH` | `false` | Require `Bearer` API token on `/mcp` requests when `true` |
| `VANTAGE_LOG_LEVEL` | `info` | Log verbosity (`debug`, `info`, `warn`, `error`) |
| `TZ` | `UTC` | Container timezone used for quiet hours and logs |
| `EBAY_CLIENT_ID` | *(optional)* | Optional eBay Browse API client ID for higher-fidelity eBay lookups |
| `EBAY_CLIENT_SECRET` | *(optional)* | Optional eBay Browse API client secret |

---

## Local Development

```sh
npm install
npm run typecheck
npm test
npm run build
npm start
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for testing, code hygiene checks, and pull request conventions.

## License

[MIT](LICENSE)
