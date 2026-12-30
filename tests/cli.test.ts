import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { Agent, get as httpGet } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { type TestContext } from "node:test";
import { runCli } from "../src/cli/run.js";
import { stopServer } from "../src/cli/serve.js";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { VantageScheduler } from "../src/scheduler.js";
import { createVantageServer } from "../src/server.js";
import { VANTAGE_VERSION } from "../src/version.js";

// The machine running the tests may point the command line at a real server.
for (const name of Object.keys(process.env)) {
  if (name.startsWith("VANTAGE_")) delete process.env[name];
}

const productPage = `<html><span id="productTitle">Sample Desk Lamp</span><div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$49.99</span></div></html>`;

const fakeFetch: typeof fetch = async (input) =>
  String(input).includes("amazon.ca/dp/")
    ? new Response(productPage, { status: 200 })
    : new Response("", { status: 404 });

async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "vantage-cli-test-"));
  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA" });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, fakeFetch);
  const server = createVantageServer({ config, db, scheduler, fetchImpl: fakeFetch });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    scheduler.stop();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const item = db.upsertItem({
    marketplace: "amazon",
    region: "CA",
    externalId: "B0SAMPLE01",
    bucket: "amazon_cart",
    url: "https://www.amazon.ca/dp/B0SAMPLE01",
    title: "Sample Desk Lamp",
    currency: "CAD",
    listedPrice: 60,
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
  }).item;
  db.ensureCrossMarketLink(item.id);
  db.createRadarRule({ name: "Lamps", keywords: ["lamp"] });
  const hunt = db.createEbayHunt({ query: "sample lamp" });

  return { dir, db, url, item, hunt };
}

interface Run {
  code: number;
  out: string;
  err: string;
}

/** The command line in this process. */
async function cli(t: TestContext, ...argv: string[]): Promise<Run> {
  const out: string[] = [];
  const err: string[] = [];
  const log = t.mock.method(console, "log", (...parts: unknown[]) => out.push(parts.join(" ")));
  const error = t.mock.method(console, "error", (...parts: unknown[]) => err.push(parts.join(" ")));
  try {
    return { code: await runCli(argv), out: out.join("\n"), err: err.join("\n") };
  } finally {
    log.mock.restore();
    error.mock.restore();
  }
}

/** The command line as its own process, the way a person runs it. */
function spawnCli(argv: string[], input?: string): Promise<Run> {
  return new Promise((done) => {
    const child = execFile(
      process.execPath,
      ["--import", "tsx", resolve(import.meta.dirname, "../src/cli.ts"), ...argv],
      { cwd: resolve(import.meta.dirname, ".."), timeout: 30_000 },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code ?? 1) : 0, out: stdout.trim(), err: stderr.trim() }),
    );
    child.stdin?.end(input ?? "");
  });
}

test("every command answers with --json and with readable text", async (t) => {
  const app = await fixture(t);
  const id = String(app.item.id);
  const huntId = String(app.hunt.id);
  const commands: Array<[string[], (data: any) => void]> = [
    [["overview"], (d) => assert.equal(d.counts.active, 1)],
    [["items"], (d) => assert.equal(d.items.length, 1)],
    [["items", "--bucket", "manual"], (d) => assert.equal(d.items.length, 0)],
    [["items", "--status", "all", "--search", "Lamp"], (d) => assert.equal(d.items.length, 1)],
    [["item", id], (d) => assert.equal(d.item.title, "Sample Desk Lamp")],
    [["track", "https://www.amazon.ca/dp/B0SAMPLE02", "--target", "45"], (d) => assert.equal(d.item.targetPrice, 45)],
    [["set", id, "--target", "40", "--sensitivity", "strong", "--snooze", "2"], (d) => {
      assert.equal(d.item.targetPrice, 40);
      assert.equal(d.item.sensitivity, "strong");
      assert.ok(d.item.snoozedUntil);
    }],
    [["set", id, "--target", "none", "--sensitivity", "none", "--snooze", "none", "--status", "active"], (d) => {
      assert.equal(d.item.targetPrice, null);
      assert.equal(d.item.sensitivity, null);
      assert.equal(d.item.snoozedUntil, null);
    }],
    [["refresh", id], (d) => assert.equal(d.status, "ok")],
    [["refresh"], (d) => assert.equal(d.job.kind, "price_refresh")],
    [["compare"], (d) => assert.ok(d.comparisons.length >= 1)],
    [["compare", "list", "--deals-only"], (d) => assert.ok(Array.isArray(d.comparisons))],
    [["compare", "get", id], (d) => assert.equal(d.amazonItem.id, app.item.id)],
    [["compare", id], (d) => assert.equal(d.amazonItem.id, app.item.id)],
    [["compare", "scan", id], (d) => assert.equal(d.mode, "extension_research")],
    [["compare", "scan", "--all"], (d) => assert.equal(d.mode, "extension_research")],
    [["scan-compare"], (d) => assert.equal(d.mode, "extension_research")],
    [["radar"], (d) => {
      assert.equal(d.rules.length, 1);
      assert.ok(Array.isArray(d.deals));
    }],
    [["radar-scan"], (d) => assert.equal(d.job.kind, "radar_scan")],
    [["hunts"], (d) => assert.equal(d.hunts.length, 1)],
    [["hunts", huntId], (d) => assert.equal(d.hunt.query, "sample lamp")],
    [["alerts"], (d) => assert.ok(Array.isArray(d.alerts))],
    [["alerts", "--item", id], (d) => assert.ok(Array.isArray(d.alerts))],
    [["events"], (d) => assert.ok(Array.isArray(d.events))],
    [["jobs"], (d) => assert.ok(Array.isArray(d.jobs))],
    [["settings"], (d) => assert.equal(d.settings.defaultRegion, "CA")],
  ];

  for (const [argv, check] of commands) {
    const json = await cli(t, ...argv, "--json", "--url", app.url);
    assert.equal(json.code, 0, `${argv.join(" ")}: ${json.err}`);
    assert.equal(json.err, "", argv.join(" "));
    check(JSON.parse(json.out));

    const text = await cli(t, ...argv, "--url", app.url);
    assert.equal(text.code, 0, `${argv.join(" ")}: ${text.err}`);
    assert.ok(text.out.length > 0, argv.join(" "));
    assert.doesNotMatch(text.out, /^[[{]/, argv.join(" "));
  }
});

test("commands work on the local database without a server", async (t) => {
  const app = await fixture(t);
  const local = (...argv: string[]) => cli(t, ...argv, "--json", "--data-dir", app.dir);

  assert.equal(JSON.parse((await local("items")).out).items.length, 1);
  assert.equal(JSON.parse((await local("item", String(app.item.id))).out).item.id, app.item.id);
  const saved = await local("set", String(app.item.id), "--status", "purchased");
  assert.equal(saved.code, 0, saved.err);
  assert.equal(app.db.getItemById(app.item.id)!.status, "purchased");
  assert.deepEqual(JSON.parse((await local("jobs")).out), { jobs: [] });
  assert.equal(JSON.parse((await local("compare", "scan")).out).mode, "extension_research");
});

test("wrong usage exits 2, failures exit 1, both on stderr", async (t) => {
  const app = await fixture(t);
  const usage: Array<[string[], RegExp]> = [
    [["bogus"], /Unknown command/],
    [["toString"], /Unknown command/],
    [["items", "--bucket", "shelf"], /bucket/],
    [["items", "--nope"], /nope/],
    [["items", "extra"], /Too many/],
    [["items", "--target", "5"], /does not take --target/],
    [["item"], /id is required/],
    [["item", "abc"], /whole number/],
    [["track"], /URL is required/],
    [["track", "https://deals.example.com/lamp"], /url/],
    [["set", "1"], /Give --target/],
    [["set", "1", "--sensitivity", "loud"], /sensitivity/],
    [["set", "1", "--target", "cheap"], /targetPrice/],
    [["alerts", "--item", "x"], /item/],
    [["items", "--search"], /search/],
  ];
  for (const [argv, message] of usage) {
    const run = await cli(t, ...argv, "--url", app.url);
    assert.equal(run.code, 2, argv.join(" "));
    assert.equal(run.out, "");
    assert.match(run.err, message, argv.join(" "));
  }

  for (const argv of [["item", "999"], ["set", "999", "--status", "archived"], ["hunts", "999"], ["compare", "999"]]) {
    const run = await cli(t, ...argv, "--url", app.url);
    assert.equal(run.code, 1, argv.join(" "));
    assert.equal(run.out, "");
    assert.match(run.err, /not found/, argv.join(" "));
  }

  const unreachable = await cli(t, "items", "--url", "http://127.0.0.1:1");
  assert.equal(unreachable.code, 1);
  assert.match(unreachable.err, /Cannot reach Vantage/);

  assert.equal((await cli(t, "--version")).out, `vantage ${VANTAGE_VERSION}`);
  assert.match((await cli(t, "help")).out, /radar-scan/);
});

test("the entry point works as a process, with VANTAGE_URL and over stdio MCP", async (t) => {
  const app = await fixture(t);

  const items = await spawnCli(["items", "--json", "--url", app.url]);
  assert.equal(items.code, 0, items.err);
  assert.equal(JSON.parse(items.out).items.length, 1);

  const bad = await spawnCli(["bogus"]);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /Unknown command/);

  process.env.VANTAGE_URL = app.url;
  t.after(() => delete process.env.VANTAGE_URL);
  const lines = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "vantage_list_items" } },
  ].map((message) => JSON.stringify(message));
  const mcp = await spawnCli(["mcp"], `${lines.join("\n")}\nnot json\n`);
  assert.equal(mcp.code, 0, mcp.err);
  const answers = mcp.out.split("\n").map((line) => JSON.parse(line));
  assert.equal(answers.length, 3);
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  assert.equal(byId.get(1).result.serverInfo.name, "vantage");
  assert.equal(JSON.parse(byId.get(2).result.content[0].text).items.length, 1);
  assert.equal(byId.get(null).error.code, -32700);
});

test("stopping the server ends timers, open connections and the database", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-stop-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const config = loadConfig({ VANTAGE_DATA_DIR: dir });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, fakeFetch);
  const server = createVantageServer({ config, db, scheduler, fetchImpl: fakeFetch });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  scheduler.start();
  assert.ok(server.keepAliveTimeout >= 60_000);
  assert.ok(server.headersTimeout > server.keepAliveTimeout);

  const agent = new Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  await new Promise<void>((done) => {
    httpGet({ port: (server.address() as AddressInfo).port, path: "/api/health", agent }, (res) => {
      res.resume();
      res.on("end", () => done());
    });
  });

  const started = Date.now();
  await stopServer({ server, scheduler, db }, 500);
  assert.ok(Date.now() - started < 2000);
  assert.equal(server.listening, false);
  assert.equal(scheduler.isActive(), false);
  assert.equal(db.checkHealth(), false);
});
