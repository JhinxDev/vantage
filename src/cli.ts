#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { VantageDatabase } from "./db.js";
import { createLocalMcpBackend, createRemoteMcpBackend, startMcpStdioServer } from "./mcp.js";
import { VantageScheduler } from "./scheduler.js";
import { createVantageServer } from "./server.js";
import { VANTAGE_VERSION } from "./version.js";

function parseCliArgs(argv: string[]) {
  const positionals: string[] = [];
  const flags = new Set<string>();
  const overrides: NodeJS.ProcessEnv = { ...process.env };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1]) overrides.VANTAGE_PORT = argv[++i];
    else if (arg === "--host" && argv[i + 1]) overrides.VANTAGE_HOST = argv[++i];
    else if (arg === "--data-dir" && argv[i + 1]) overrides.VANTAGE_DATA_DIR = argv[++i];
    else if (arg === "--url" && argv[i + 1]) overrides.VANTAGE_URL = argv[++i];
    else if (arg === "--token" && argv[i + 1]) overrides.VANTAGE_API_TOKEN = argv[++i];
    else if (arg.startsWith("--")) flags.add(arg);
    else positionals.push(arg);
  }

  return { cmd: positionals[0] ?? "serve", rest: positionals.slice(1), flags, env: overrides };
}

async function fetchRemoteJson(baseUrl: string, path: string, apiToken?: string, method = "GET") {
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiToken?.trim()) headers.authorization = `Bearer ${apiToken.trim()}`;
  const res = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, {
    method,
    headers,
    signal: AbortSignal.timeout(25000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
  }
  return body;
}

async function runCompareOrSettingsCli(
  cmd: string,
  rest: string[],
  flags: Set<string>,
  env: NodeJS.ProcessEnv,
) {
  const remoteUrl = env.VANTAGE_URL?.trim();
  const asJson = flags.has("--json");
  const printOut = (data: unknown) => {
    if (asJson) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log(JSON.stringify(data, null, 2));
    }
  };

  if (cmd === "settings") {
    if (remoteUrl) {
      printOut(await fetchRemoteJson(remoteUrl, "/api/settings", env.VANTAGE_API_TOKEN));
      return;
    }
    const config = loadConfig(env);
    const db = new VantageDatabase(config);
    try {
      printOut({ settings: db.getSettings() });
    } finally {
      db.close();
    }
    return;
  }

  const sub = rest[0] ?? "list";
  const arg = rest[1];
  const dealsOnly = flags.has("--deals-only");

  if (remoteUrl) {
    if (sub === "get" && arg) {
      printOut(await fetchRemoteJson(remoteUrl, `/api/compare/${arg}`, env.VANTAGE_API_TOKEN));
    } else if (sub === "scan") {
      if (arg && !flags.has("--all")) {
        printOut(
          await fetchRemoteJson(remoteUrl, `/api/compare/${arg}/scan`, env.VANTAGE_API_TOKEN, "POST"),
        );
      } else {
        printOut(
          await fetchRemoteJson(remoteUrl, "/api/compare/scan-all", env.VANTAGE_API_TOKEN, "POST"),
        );
      }
    } else {
      const qs = dealsOnly ? "?dealsOnly=true" : "";
      printOut(await fetchRemoteJson(remoteUrl, `/api/compare${qs}`, env.VANTAGE_API_TOKEN));
    }
    return;
  }

  const config = loadConfig(env);
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config);
  try {
    if (sub === "get" && arg) {
      const id = Number.parseInt(arg, 10);
      const detail = db.getCrossMarketComparison(id);
      if (!detail) {
        throw new Error(`Comparison for Amazon item ${arg} not found`);
      }
      printOut(detail);
    } else if (sub === "scan") {
      if (arg && !flags.has("--all")) {
        const id = Number.parseInt(arg, 10);
        const res = await scheduler.scanCrossMarketItem(id);
        if (!res) throw new Error(`Amazon item ${arg} not found`);
        printOut(res);
      } else {
        printOut(await scheduler.scanAllCrossMarketItems(350));
      }
    } else {
      const settings = db.getSettings();
      printOut({
        comparisons: db.listCrossMarketComparisons({ dealsOnly }),
        ebayApiConfigured: settings.ebayApiConfigured,
        taxLabel: settings.taxLabel,
        effectiveTaxRatePct: settings.effectiveTaxRatePct,
      });
    }
  } finally {
    db.close();
  }
}

async function main() {
  const { cmd, rest, flags, env } = parseCliArgs(process.argv.slice(2));
  if (cmd === "--version" || cmd === "version" || flags.has("--version")) {
    console.log(`vantage ${VANTAGE_VERSION}`);
    return;
  }

  if (cmd === "compare" || cmd === "settings") {
    await runCompareOrSettingsCli(cmd, rest, flags, env);
    return;
  }

  if (cmd === "mcp") {
    const remoteUrl = env.VANTAGE_URL?.trim();
    if (remoteUrl) {
      const backend = createRemoteMcpBackend(remoteUrl, env.VANTAGE_API_TOKEN);
      startMcpStdioServer(backend, () => process.exit(0));
      return;
    }

    const config = loadConfig(env);
    const db = new VantageDatabase(config);
    const scheduler = new VantageScheduler(db, config);
    const backend = createLocalMcpBackend(db, scheduler);
    startMcpStdioServer(backend, () => {
      db.close();
      process.exit(0);
    });
    return;
  }

  const config = loadConfig(env);
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config);
  const server = createVantageServer({ config, db, scheduler });

  scheduler.start();

  await new Promise<void>((resolve) => {
    server.listen(config.port, config.host, () => {
      console.log(
        `Vantage v${VANTAGE_VERSION} listening on http://${config.host}:${config.port} (region=${config.defaultRegion}, currency=${config.defaultCurrency}, data=${db.dbPath})`,
      );
      resolve();
    });
  });

  const shutdown = () => {
    scheduler.stop();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error("Fatal startup error:", error);
  process.exit(1);
});
