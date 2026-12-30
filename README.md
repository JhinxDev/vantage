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
  <img src="https://img.shields.io/badge/MCP-23%20Tools-10b981?style=flat-square" alt="23 MCP Tools" />
  <a href="https://github.com/JhinxDev/vantage/actions/workflows/ci.yml"><img src="https://github.com/JhinxDev/vantage/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/JhinxDev/vantage/actions/workflows/docker-publish.yml"><img src="https://github.com/JhinxDev/vantage/actions/workflows/docker-publish.yml/badge.svg" alt="Publish container image (GHCR)" /></a>
</p>

<p align="center">
  <a href="#quick-start-docker">Quick Start</a> ·
  <a href="#how-it-works">How It Works</a> ·
  <a href="#interface-tour">Interface Tour</a> ·
  <a href="#companion-extension-setup-chrome--edge">Companion Extension</a> ·
  <a href="#mcp-server-ai-agent-integration">MCP Server</a> ·
  <a href="#command-line">Command Line</a> ·
  <a href="#http-api">API</a> ·
  <a href="#environment-variables">Configuration</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

**Vantage** is a self-hosted price tracker for Amazon and eBay. It follows your cart, Saved for later and eBay Watchlist, learns what each item usually costs, and tells you on Discord when a price is really low. Your shop passwords and cookies never reach the server: a small browser extension reads the prices from the pages you open yourself. It runs as one Docker container with a SQLite file. Found a problem? Open an [issue](https://github.com/JhinxDev/vantage/issues).

<div align="center">
  <img src="docs/screenshots/overview.png" alt="Vantage overview with items worth buying now, a table of everything tracked with 90-day price lines, and the cart total" width="960" />
  <p><em>The real interface with made-up products. Run <code>npm run demo</code> to try it yourself.</em></p>
</div>

---

## How It Works

- **What you really pay:** prices count coupons and shipping, never the crossed-out list price. Each item gets a score from 0 to 100, with the reasons in plain words.
- **Honest about age:** every price shows when it was last confirmed. When a shop refuses the server, Vantage says so, keeps the last price, and sends no alert for a price more than three days old.
- **Browser extension:** your cart, Saved for later and Watchlist update when you open them. You can also let it check your cart in the background, every 6, 12 or 24 hours.
- **Amazon against eBay:** each Amazon item gets a matching eBay search. Vantage compares totals with tax, shipping and import costs, and throws out parts, accessories and look-alikes.
- **eBay hunts:** name a product, and Vantage learns what it usually sells for on eBay and points out the offers well below that.
- **Deal radar:** follow words on RedFlagDeals and CamelCamelCamel, with a highest price and words to leave out.
- **Discord alerts that stay rare:** by default only for real steals or your own target price, with quiet hours and a waiting time per item.
- **Long price history:** your own readings, plus Keepa charts for the full life of an Amazon product.
- **Open to scripts and agents:** everything is also available through the [command line](#command-line), the [HTTP API](#http-api) and an [MCP server](#mcp-server-ai-agent-integration).
- **Shops:** Amazon and eBay in Canada, the United States, the United Kingdom, Germany and France. Canadian sales tax for every province is built in.

```text
 Your browser                                Your server
+---------------------------+   HTTPS and   +---------------------------------+
| Vantage Companion         |   a token     | Vantage (Docker, Node 24)       |
| reads your cart, saved    | ------------> | web app, API, MCP               |
| items, Watchlist and      |               | prices and scores in SQLite     |
| eBay search results       |               | price checks, radar, hunts      |
+---------------------------+               +----------------+----------------+
                                                             |
                                                             v
                                                       Discord alerts
```

---

## Interface Tour

| One item, its history and its alerts | Amazon against eBay |
| :---: | :---: |
| <img src="docs/screenshots/item.png" alt="Item page with price, score, price history chart and alert settings" /> | <img src="docs/screenshots/compare.png" alt="Comparison page with price, shipping and tax on Amazon and eBay side by side, and matching offers" /> |
| *Price history, usual price, target price and quiet time in one place.* | *Price, shipping, tax and total side by side, with the matching offers.* |

| eBay hunts | On a phone |
| :---: | :---: |
| <img src="docs/screenshots/hunts.png" alt="An eBay hunt with the usual price and ranked offers" /> | <img src="docs/screenshots/phone.png" alt="The overview, an item and a comparison on a phone" /> |
| *The usual price on eBay and the offers below it.* | *Every page works on a small screen, dark or light.* |

---

## Quick Start (Docker)

1. Save [`compose.yaml`](compose.yaml):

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

2. Start it and open `http://localhost:4720`, or put it behind your HTTPS reverse proxy:

```sh
docker compose up -d
```

3. Open **Settings**, **Alerts**, paste your Discord webhook and send a test.
4. Open **Settings**, **Browser extension**, and follow the three steps there.

> [!IMPORTANT]
> Vantage has no login. Keep it on your home network, or put it behind a reverse proxy that asks for one.

Before an update changes the database, Vantage saves a copy in `data/backups/`. To go back to an older version, stop Vantage and put that copy in place of `vantage.sqlite` first. Remove `vantage.sqlite-wal` and `vantage.sqlite-shm` as well.

---

## Companion Extension Setup (Chrome & Edge)

1. Download it from **Settings**, **Browser extension** (or `vantage-extension.zip` from [GitHub Releases](https://github.com/JhinxDev/vantage/releases)) and unpack it into a folder that can stay there.
2. Open `chrome://extensions` or `edge://extensions`, turn on **Developer mode**, press **Load unpacked** and pick that folder.
3. Create a token in Vantage, open the extension, enter the address and the token under **Connection**, and press **Save and connect**. The browser asks once whether the extension may reach your server.
4. Open your Amazon cart or eBay Watchlist. The prices show up in Vantage.

To keep prices current without thinking about it, set **Check my cart in the background**. It is off until you choose how often. It opens your cart in a background tab, reads it and closes the tab. If Amazon asks for a sign-in or shows a robot check, it stops and leaves that to you.

To update, unpack the new version over the old folder and press **Reload** on the extension's card. Vantage tells you when a newer one is ready.

---

## Deal Scoring & Alert Presets

The score adds up how close the price is to the lowest one, how far it is below the usual price of the last 90 days, coupons, your target price, and eBay auctions that end soon. A few days of own readings count less than a long history, and Vantage only calls something an all-time low when long-term data says so.

| Send alerts for | When |
| --- | --- |
| **Only real steals** *(default)* | Score of 80 or more, or your target price is reached |
| **Strong deals too** | Score of 65 or more, or your target price is reached |
| **Only my target price** | The price is at or below your target |
| **Nothing** | Never. The price history is still kept |

Choose this for everything in **Settings**, or per item. After an alert an item stays quiet for 7 days, unless the price falls by another 5% or $5.

---

## MCP Server (AI Agent Integration)

Vantage has a built-in [Model Context Protocol](https://modelcontextprotocol.io) server, so assistants such as Claude, Codex, Cursor and Antigravity can read prices, set targets, run comparisons and look at alerts.

### Option A: Over HTTP

```json
{
  "mcpServers": {
    "vantage": {
      "url": "https://deals.example.com/mcp"
    }
  }
}
```

Set `VANTAGE_MCP_REQUIRE_AUTH=true` if `/mcp` should ask for your API token.

### Option B: Over stdio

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

Without `--url` it works directly on the database in `VANTAGE_DATA_DIR`.

### Exposed MCP Tools (23)

`vantage_overview` · `vantage_list_items` · `vantage_get_item` · `vantage_track_url` · `vantage_update_item` · `vantage_refresh_item` · `vantage_refresh_all` · `vantage_job_status` · `vantage_list_comparisons` · `vantage_get_comparison` · `vantage_update_comparison` · `vantage_scan_comparisons` · `vantage_list_ebay_hunts` · `vantage_create_ebay_hunt` · `vantage_get_ebay_hunt` · `vantage_research_ebay_hunt` · `vantage_list_radar_rules` · `vantage_create_radar_rule` · `vantage_scan_radar` · `vantage_list_radar_deals` · `vantage_triage_radar_deal` · `vantage_list_alerts` · `vantage_list_sync_events`

Checks and scans wait up to 45 seconds. If one is still running after that, ask `vantage_job_status`.

---

## Command Line

Run `docker exec vantage node dist/server/cli.js <command>` with the container above, or `node dist/server/cli.js <command>` in a built copy of this repository.

| Command | What it does |
| --- | --- |
| `serve [--host h] [--port n]` | Start the web server (default) |
| `mcp` | MCP server on stdin and stdout |
| `overview` | Counts, cart total, price age, steals |
| `items [--bucket b] [--status s] [--search text]` | List items |
| `item <id>` | One item with history and alerts |
| `track <url> [--target n]` | Follow a product |
| `set <id> [--target n\|none] [--sensitivity s\|none] [--status s] [--snooze days\|none]` | Change an item |
| `refresh [id]` | Check one price, or all |
| `compare [id] [--deals-only]`, `compare scan [id] [--all]` | Amazon against eBay |
| `radar`, `radar-scan` | Rules and deals, or scan now |
| `hunts [id]`, `alerts [--item id]`, `events`, `jobs`, `settings` | Read the rest |
| `help`, `--version` | Usage and version |

`--json` prints the raw answer. `--url` (or `VANTAGE_URL`) talks to a running server, with `--token` (or `VANTAGE_API_TOKEN`). Without it, commands use the local database (`--data-dir`). Exit codes: 0 done, 1 failed, 2 wrong usage.

---

## HTTP API

JSON in and out. Errors are `{ "error", "code" }`, with the code `bad_request`, `unauthorized`, `forbidden`, `not_found`, `too_large` or `internal`. Requests are limited to 2 MB, and changes sent by other websites are refused.

| Route | Notes |
| --- | --- |
| `GET /api/health` | 503 when the database does not answer |
| `GET /api/overview`, `GET /api/jobs` | Dashboard data, and the latest long jobs |
| `GET, POST /api/items` | The list takes `bucket`, `status`, `tier`, `q` and `include=trend` |
| `GET, PATCH, DELETE /api/items/:id` | Also `POST .../refresh` and `GET .../history-chart` |
| `GET /api/alerts` | `limit` (1 to 200), `status`, `itemId`. Also `POST /api/alerts/test` |
| `POST /api/sync/refresh-all`, `/api/compare/scan-all`, `/api/radar/scan` | Answer 202 with a job. `?wait=1` waits for the result |
| `/api/radar/rules`, `/api/radar/deals` | Manage rules, sort out deals |
| `/api/hunts/ebay`, `/api/compare` | eBay hunts and comparisons |
| `GET, PUT /api/settings`, `POST /api/settings/token` | Settings and the API token |
| `/api/sync/verify`, `/amazon`, `/ebay`, `/events` | Extension sync and history |
| `GET /api/extension/download` | The extension as a zip file |
| `POST /mcp` | MCP over Streamable HTTP |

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
| `VANTAGE_LOG_RETENTION_DAYS` | `365` | Days to keep sync events and alert history (`0` keeps all). Prices are always kept |
| `VANTAGE_MCP_REQUIRE_AUTH` | `false` | Require `Bearer` API token on `/mcp` requests when `true` |
| `VANTAGE_LOG_LEVEL` | `info` | Log verbosity (`debug`, `info`, `warn`, `error`) |
| `TZ` | `UTC` | Container timezone used for quiet hours and logs |
| `EBAY_CLIENT_ID` | *(optional)* | Optional eBay Browse API client ID for 24/7 background eBay Canada Hunts |
| `EBAY_CLIENT_SECRET` | *(optional)* | Optional eBay Browse API client secret |
| `VANTAGE_URL` | *(empty)* | Running server for the command line and `mcp` |
| `VANTAGE_API_TOKEN` | *(empty)* | Token sent to that server |

---

## Local Development

Node.js 24 or newer is required, because `node:sqlite` and `node:test` are built in:

```sh
git clone https://github.com/JhinxDev/vantage.git
cd vantage
npm install
npm run demo        # the app with made-up products, on port 4730
npm run typecheck
npm test            # server, API, command line and extension
npm run test:ui     # every page and function in a real browser
npm run build
npm start
```

The browser tests need Chromium once: `npx playwright install chromium`.

Read [Contributing](CONTRIBUTING.md), [Security Policy](SECURITY.md), [Design](DESIGN.md) and the [Changelog](CHANGELOG.md) for the details.

## License

[MIT](LICENSE)
