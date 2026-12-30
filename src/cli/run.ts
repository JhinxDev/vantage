import { parseArgs } from "node:util";
import { loadConfig } from "../config.js";
import { VantageDatabase } from "../db.js";
import { HttpError } from "../http/errors.js";
import { parseItemPatch, parseNewItem } from "../http/schemas.js";
import { BUCKETS, optionalEnum, optionalNumber, STATUSES, type Input } from "../http/validate.js";
import {
  createLocalMcpBackend,
  createRemoteMcpBackend,
  startMcpStdioServer,
  type JobWait,
  type VantageMcpBackend,
} from "../mcp.js";
import { VantageScheduler } from "../scheduler.js";
import type { JobState } from "../types.js";
import { VANTAGE_VERSION } from "../version.js";
import * as format from "./format.js";
import { serve } from "./serve.js";

const USAGE = `vantage ${VANTAGE_VERSION}

Usage: vantage <command> [options]

  serve                         Start the web server (default)
  mcp                           Start the MCP server on stdin and stdout
  overview                      Counts, cart totals, price freshness, steals
  items                         List items [--bucket b] [--status s] [--search text]
  item <id>                     One item with history and alerts
  track <url>                   Watch a product [--target price]
  set <id>                      Change an item [--target price|none] [--sensitivity s|none]
                                [--status s] [--snooze days]
  refresh [id]                  Check one price now, or all of them
  compare [id]                  Amazon against eBay [--deals-only]
  compare scan [id] [--all]     Run the eBay comparison
  scan-compare                  Compare every Amazon item
  radar                         Keyword rules and new deals
  radar-scan                    Scan the radar feeds now
  hunts [id]                    eBay hunts
  alerts                        Discord alert history [--item id]
  events                        Recent syncs and scans
  jobs                          Long running work on the server
  settings                      Current settings
  help, --version

Options
  --json                        Print the raw JSON answer only
  --url <address>               Use a running server (or VANTAGE_URL)
  --token <token>               API token (or VANTAGE_API_TOKEN)
  --data-dir <dir>              Local data folder (or VANTAGE_DATA_DIR)
  --port <n>, --host <address>  For serve

Without --url the command works on the local database.`;

class UsageError extends Error {}

const OPTIONS = {
  json: { type: "boolean" },
  help: { type: "boolean", short: "h" },
  version: { type: "boolean" },
  "deals-only": { type: "boolean" },
  all: { type: "boolean" },
  port: { type: "string" },
  host: { type: "string" },
  "data-dir": { type: "string" },
  url: { type: "string" },
  token: { type: "string" },
  target: { type: "string" },
  bucket: { type: "string" },
  status: { type: "string" },
  search: { type: "string" },
  sensitivity: { type: "string" },
  snooze: { type: "string" },
  item: { type: "string" },
} as const;

const EVERY_COMMAND = ["json", "help", "version", "url", "token", "data-dir", "port", "host"];

const COMMANDS: Record<string, { options?: string[]; args?: number }> = {
  serve: {},
  mcp: {},
  help: {},
  version: {},
  overview: {},
  items: { options: ["bucket", "status", "search"] },
  item: { args: 1 },
  track: { options: ["target"], args: 1 },
  set: { options: ["target", "sensitivity", "status", "snooze"], args: 1 },
  refresh: { args: 1 },
  compare: { options: ["deals-only", "all"], args: 2 },
  "scan-compare": {},
  radar: {},
  "radar-scan": {},
  hunts: { args: 1 },
  alerts: { options: ["item"] },
  events: {},
  jobs: {},
  settings: {},
};

function readArgs(argv: string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  const [command = "serve", ...args] = parsed.positionals;
  return { command, args, values: parsed.values };
}

type Args = ReturnType<typeof readArgs>;

/** Bad values are wrong usage too, so they end with exit code 2. */
function usage<T>(check: () => T): T {
  try {
    return check();
  } catch (error) {
    if (error instanceof HttpError) throw new UsageError(error.message);
    throw error;
  }
}

function idFrom(value: string | undefined, what: string): number {
  if (!value) throw new UsageError(`${what} is required`);
  if (!/^\d+$/.test(value) || Number(value) <= 0) throw new UsageError(`${what} must be a positive whole number`);
  return Number(value);
}

function environment({ values }: Args): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (values.port) env.VANTAGE_PORT = values.port;
  if (values.host) env.VANTAGE_HOST = values.host;
  if (values["data-dir"]) env.VANTAGE_DATA_DIR = values["data-dir"];
  if (values.url) env.VANTAGE_URL = values.url;
  if (values.token) env.VANTAGE_API_TOKEN = values.token;
  return env;
}

/** VANTAGE_URL or --url means a running server. Otherwise the local database is opened. */
function openBackend(env: NodeJS.ProcessEnv): { backend: VantageMcpBackend; close: () => void } {
  const remote = env.VANTAGE_URL?.trim();
  if (remote) return { backend: createRemoteMcpBackend(remote, env.VANTAGE_API_TOKEN), close: () => {} };
  const config = loadConfig(env);
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config);
  return { backend: createLocalMcpBackend(db, scheduler), close: () => db.close() };
}

interface Output {
  data: unknown;
  text: () => string;
  failed?: boolean;
}

/** Shows a running job on stderr, but only to a person at a terminal. */
async function watch(run: (wait: JobWait) => Promise<unknown>): Promise<Output> {
  let shown = false;
  const onProgress = (job: JobState) => {
    if (!process.stderr.isTTY) return;
    shown = true;
    process.stderr.write(`\r${job.done}/${job.total} ${job.message}\x1b[K`);
  };
  const data = (await run({ waitMs: Number.POSITIVE_INFINITY, onProgress })) as {
    job?: JobState;
    mode?: string;
    queueLength?: number;
  } | null;
  if (shown) process.stderr.write("\n");
  const job = data?.job;
  return {
    data,
    failed: job?.status === "error",
    text: () => {
      if (job) return `${job.message}. ${job.updated} updated, ${job.blocked} refused, ${job.failed} failed, ${job.alertsSent} alerts sent.`;
      if (data?.mode === "extension_research") {
        return `No eBay API key is set. ${data.queueLength ?? 0} items wait for the extension sweep.`;
      }
      return JSON.stringify(data, null, 2);
    },
  };
}

function required<T>(value: unknown, message: string): T {
  if (!value) throw new Error(message);
  return value as T;
}

async function runCommand({ command, args, values }: Args, backend: VantageMcpBackend): Promise<Output> {
  const show = <T>(data: unknown, text: (value: T) => string): Output => ({ data, text: () => text(data as T) });

  switch (command) {
    case "overview":
      return show(await backend.getOverview(), format.overview);
    case "items": {
      const filters = usage(() => ({
        bucket: optionalEnum(values as Input, "bucket", ["all", ...BUCKETS] as const) ?? "all",
        status: optionalEnum(values as Input, "status", ["all", ...STATUSES] as const) ?? "active",
        search: values.search ?? "",
      }));
      return show<{ items: Parameters<typeof format.items>[0] }>(await backend.listItems(filters), (d) =>
        format.items(d.items),
      );
    }
    case "item": {
      const id = idFrom(args[0], "An item id");
      return show(required(await backend.getItem(id), `Item ${id} not found`), format.itemDetail);
    }
    case "track": {
      if (!args[0]) throw new UsageError("A product URL is required");
      const { url, bucket, targetPrice } = usage(() =>
        parseNewItem({ url: args[0], targetPrice: values.target }),
      );
      return show<{ item: Parameters<typeof format.itemLine>[0] }>(
        await backend.trackUrl({ url, bucket, targetPrice }),
        (d) => `Tracking ${format.itemLine(d.item)}`,
      );
    }
    case "set": {
      const id = idFrom(args[0], "An item id");
      const clearable = (value: string | undefined) => (value === "none" ? null : value);
      const patch = usage(() =>
        parseItemPatch(
          Object.fromEntries(
            Object.entries({
              targetPrice: clearable(values.target),
              sensitivity: clearable(values.sensitivity),
              status: values.status,
              snoozeDays: clearable(values.snooze),
            }).filter(([, value]) => value !== undefined),
          ),
        ),
      );
      if (Object.keys(patch).length === 0) {
        throw new UsageError("Give --target, --sensitivity, --status or --snooze");
      }
      return show<{ item: Parameters<typeof format.itemLine>[0] }>(
        required(await backend.updateItem(id, patch), `Item ${id} not found`),
        (d) => `Saved ${format.itemLine(d.item)}`,
      );
    }
    case "refresh": {
      if (args[0] === undefined) return watch((wait) => backend.refreshAll(wait));
      const id = idFrom(args[0], "An item id");
      return show<{ item: Parameters<typeof format.itemLine>[0]; status: string; detail?: string }>(
        required(await backend.refreshItem(id), `Item ${id} not found`),
        (d) => `Check ${d.status}${d.detail ? `: ${d.detail}` : ""}\n${format.itemLine(d.item)}`,
      );
    }
    case "compare": {
      const [first, second] = args;
      if (first === "scan") {
        if (second === undefined || values.all) return watch((wait) => backend.scanComparisons(undefined, wait));
        return scanOne(backend, idFrom(second, "An Amazon item id"));
      }
      if (first === undefined || first === "list") {
        return show<{ comparisons: Parameters<typeof format.comparisons>[0] }>(
          await backend.listComparisons({ dealsOnly: values["deals-only"] }),
          (d) => format.comparisons(d.comparisons),
        );
      }
      const id = idFrom(first === "get" ? second : first, "An Amazon item id");
      return show(
        required(await backend.getComparison(id), `Comparison for Amazon item ${id} not found`),
        format.comparisonDetail,
      );
    }
    case "scan-compare":
      return watch((wait) => backend.scanComparisons(undefined, wait));
    case "radar": {
      const { rules } = (await backend.listRadarRules()) as { rules: Parameters<typeof format.radar>[0] };
      const { deals } = (await backend.listRadarDeals("new")) as { deals: Parameters<typeof format.radar>[1] };
      return { data: { rules, deals }, text: () => format.radar(rules, deals) };
    }
    case "radar-scan":
      return watch((wait) => backend.scanRadar(wait));
    case "hunts": {
      if (args[0] === undefined) {
        return show<{ hunts: Parameters<typeof format.hunts>[0] }>(await backend.listEbayHunts(), (d) =>
          format.hunts(d.hunts),
        );
      }
      const id = idFrom(args[0], "A hunt id");
      return show<{
        hunt: Parameters<typeof format.huntDetail>[0];
        listings: Parameters<typeof format.huntDetail>[1];
        searchUrl: string;
      }>(required(await backend.getEbayHunt(id), `eBay Hunt ${id} not found`), (d) =>
        format.huntDetail(d.hunt, d.listings, d.searchUrl),
      );
    }
    case "alerts": {
      const itemId = usage(() =>
        optionalNumber(values as Input, "item", { min: 1, max: Number.MAX_SAFE_INTEGER, integer: true }),
      );
      return show<{ alerts: Parameters<typeof format.alertList>[0] }>(
        await backend.listAlerts("all", 100, itemId),
        (d) => format.alertList(d.alerts),
      );
    }
    case "events":
      return show<{ events: Parameters<typeof format.events>[0] }>(await backend.listSyncEvents(40), (d) =>
        format.events(d.events),
      );
    case "jobs":
      return show<{ jobs: JobState[] }>(await backend.listJobs(), (d) => format.jobs(d.jobs));
    case "settings":
      return show<{ settings: Parameters<typeof format.settings>[0] }>(await backend.getSettings(), (d) =>
        format.settings(d.settings),
      );
    default:
      throw new UsageError(`Unknown command: ${command}`);
  }
}

async function scanOne(backend: VantageMcpBackend, id: number): Promise<Output> {
  const data = required<{ mode: string; matches?: unknown[]; alertsSent?: number }>(
    await backend.scanComparisons(id),
    `Amazon item ${id} not found`,
  );
  return {
    data,
    text: () =>
      data.mode === "extension_research"
        ? "No live eBay search ran. Use the extension sweep for this item."
        : `${data.matches?.length ?? 0} matches, ${data.alertsSent ?? 0} alerts sent.`,
  };
}

/** Returns the exit code. `serve` and `mcp` keep the process alive after returning. */
export async function runCli(argv: string[]): Promise<number> {
  try {
    const parsed = readArgs(argv);
    const { command, args, values } = parsed;
    if (values.version || command === "version") {
      console.log(`vantage ${VANTAGE_VERSION}`);
      return 0;
    }
    if (values.help || command === "help") {
      console.log(USAGE);
      return 0;
    }

    const spec = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
    if (!spec) throw new UsageError(`Unknown command: ${command}`);
    const stray = Object.keys(values).find((name) => !EVERY_COMMAND.includes(name) && !spec.options?.includes(name));
    if (stray) throw new UsageError(`${command} does not take --${stray}`);
    if (args.length > (spec.args ?? 0)) throw new UsageError(`Too many arguments for ${command}`);

    const env = environment(parsed);
    if (command === "serve") {
      await serve(env);
      return 0;
    }
    const { backend, close } = openBackend(env);
    if (command === "mcp") {
      startMcpStdioServer(backend, () => {
        close();
        process.exit(0);
      });
      return 0;
    }

    try {
      const output = await runCommand(parsed, backend);
      console.log(values.json ? JSON.stringify(output.data, null, 2) : output.text());
      return output.failed ? 1 : 0;
    } finally {
      close();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError) {
      console.error(`${message}\nRun "vantage help" for usage.`);
      return 2;
    }
    console.error(`Error: ${message}`);
    return 1;
  }
}
