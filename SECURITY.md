# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **Vantage**, please open a private security advisory in [GitHub Security Advisories](https://github.com/JhinxDev/vantage/security/advisories) rather than posting exploit details in public issues or pull requests.

Please include:
- A concise description of the issue and affected component (`src/`, `extension/`, or Docker runtime)
- Steps or a minimal proof of concept to reproduce
- Any suggested remediation if known

## Security Architecture & Boundaries

- **Zero Marketplace Credentials:** Vantage is designed so your server never stores Amazon or eBay login cookies or passwords. Cart, Saved for Later, Watchlist, and search sync run locally inside your browser through the Companion MV3 Extension over Bearer-authenticated HTTPS.
- **Extension Token Scoping:** Extension write routes (`/api/sync/amazon`, `/api/sync/ebay`, `/api/sync/verify`, `/api/hunts/ebay/:id/ingest`) require a rotated `vtg_...` Bearer token stored hashed (`SHA-256`) in SQLite.
- **Masked Secret Storage:** Discord webhook URLs and optional eBay Browse API client credentials are stored server-side in SQLite (`settings`) and masked or omitted on `GET /api/settings` responses.
- **Optional MCP Authentication:** If you expose the Vantage dashboard or `/mcp` endpoint outside a private LAN or authenticated reverse proxy, set `VANTAGE_MCP_REQUIRE_AUTH=true` so every `POST /mcp` request requires your `Authorization: Bearer vtg_...` header.
- **Public Deployment:** Always place Vantage behind an HTTPS reverse proxy (or authenticated tunnel) when exposed beyond localhost or your private network.

## Supported Versions

Security fixes are applied to the latest release on `main`.
