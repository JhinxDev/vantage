# Contributing to Vantage

Thank you for helping improve **Vantage**. This project is built to stay lightweight, self-hostable, and completely free of hardcoded personal infrastructure or marketplace credentials.

## Development Setup

Requirements:
- Node.js 24+ (uses built-in `node:sqlite` and native `node:test`)
- npm 10+

```sh
git clone https://github.com/JhinxDev/vantage.git
cd vantage
npm install
npm run dev
```

In a second terminal, start the Vite frontend dev server with hot reload:

```sh
npm run dev:web
```

## Verification Checks

Before opening a pull request, run all repository checks:

```sh
npm run typecheck
npm test
npm run build
```

`npm test` includes `tests/hygiene.test.ts`, which verifies that no private LAN IP addresses, personal domains, webhook URLs, or secrets are committed anywhere in the repository.

## Pull Request Guidelines

1. Keep changes focused on a single feature or bug fix.
2. Add or update unit tests in `tests/` for scoring, parsing, API endpoints, or extension behavior.
3. Preserve multi-region configurability (avoid hardcoding a single marketplace domain, currency, or timezone).
4. Update `CHANGELOG.md` under `## Unreleased` when introducing user-facing changes.
