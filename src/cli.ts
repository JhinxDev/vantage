#!/usr/bin/env node
import { loadConfig } from "./config.js";
import { VantageDatabase } from "./db.js";
import { VantageScheduler } from "./scheduler.js";
import { createVantageServer } from "./server.js";
import { VANTAGE_VERSION } from "./version.js";

function parseCliArgs(argv: string[]) {
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "serve";
  const overrides: NodeJS.ProcessEnv = { ...process.env };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--port" && argv[i + 1]) overrides.VANTAGE_PORT = argv[++i];
    else if (arg === "--host" && argv[i + 1]) overrides.VANTAGE_HOST = argv[++i];
    else if (arg === "--data-dir" && argv[i + 1]) overrides.VANTAGE_DATA_DIR = argv[++i];
  }

  return { cmd, env: overrides };
}

async function main() {
  const { cmd, env } = parseCliArgs(process.argv.slice(2));
  if (cmd === "--version" || cmd === "version") {
    console.log(`vantage ${VANTAGE_VERSION}`);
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
