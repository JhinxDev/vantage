import type { Server } from "node:http";
import { loadConfig } from "../config.js";
import { VantageDatabase } from "../db.js";
import { VantageScheduler } from "../scheduler.js";
import { createVantageServer } from "../server.js";
import { VANTAGE_VERSION } from "../version.js";

/** Stops the timers, lets open requests finish for a moment, then closes the database. */
export async function stopServer(
  { server, scheduler, db }: { server: Server; scheduler: VantageScheduler; db: VantageDatabase },
  graceMs = 3000,
): Promise<void> {
  scheduler.stop();
  const closed = new Promise<void>((resolve) => server.close(() => resolve()));
  server.closeIdleConnections();
  const force = setTimeout(() => server.closeAllConnections(), graceMs);
  await closed;
  clearTimeout(force);
  db.close();
}

export async function serve(env: NodeJS.ProcessEnv): Promise<void> {
  const config = loadConfig(env);
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config);
  const server = createVantageServer({ config, db, scheduler });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, config.host, () => {
      server.off("error", reject);
      console.log(
        `Vantage v${VANTAGE_VERSION} listening on http://${config.host}:${config.port} (region=${config.defaultRegion}, currency=${config.defaultCurrency}, data=${db.dbPath})`,
      );
      resolve();
    });
  });
  scheduler.start();

  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    // Never hang a container stop, whatever is still running.
    setTimeout(() => process.exit(0), 4500).unref();
    stopServer({ server, scheduler, db }).then(
      () => process.exit(0),
      (error) => {
        console.error("Shutdown failed:", error);
        process.exit(1);
      },
    );
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
