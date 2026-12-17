# Changelog

All notable changes to Vantage are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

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
