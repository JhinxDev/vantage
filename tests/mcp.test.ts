import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import {
  createLocalMcpBackend,
  createRemoteMcpBackend,
  handleMcpRequest,
  VANTAGE_MCP_TOOLS,
  type VantageMcpBackend,
} from "../src/mcp.js";
import { VantageScheduler } from "../src/scheduler.js";
import { createVantageServer } from "../src/server.js";

test("Vantage MCP Streamable HTTP & remote proxy expose tools, track items, and update rules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-mcp-test-"));
  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("amazon.ca/dp/")) {
      return new Response(
        `<html><span id="productTitle">Keychron Q1 Pro Keyboard</span><img id="landingImage" data-old-hires="https://m.media-amazon.com/images/I/71demo123._AC_SL1500_.jpg" src="https://m.media-amazon.com/images/G/15/ui/loadIndicators/loading-large.gif" /><div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$199.99</span></div></html>`,
        { status: 200 },
      );
    }
    return new Response("<html><title>Blocked</title></html>", { status: 403 });
  };

  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA", VANTAGE_DEFAULT_CURRENCY: "CAD" });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, mockFetch);
  const server = createVantageServer({ config, db, scheduler, fetchImpl: mockFetch });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Streamable HTTP initialize + ping + tools/list
    const initRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }),
    }).then((r) => r.json());
    assert.equal(initRes.result.serverInfo.name, "vantage");
    assert.equal(initRes.result.protocolVersion, "2025-03-26");

    const notifRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    assert.equal(notifRes.status, 202);

    const listRes = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    }).then((r) => r.json());
    assert.equal(listRes.result.tools.length, VANTAGE_MCP_TOOLS.length);

    // 2. Call vantage_track_url over HTTP /mcp and confirm image sanitization skipped GIF for high-res jpg
    const trackCall = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "vantage_track_url",
          arguments: { url: "https://www.amazon.ca/dp/B0MCPTEST1", bucket: "manual", targetPrice: 170 },
        },
      }),
    }).then((r) => r.json());
    const trackedPayload = JSON.parse(trackCall.result.content[0].text);
    assert.equal(trackedPayload.item.externalId, "B0MCPTEST1");
    assert.equal(trackedPayload.item.imageUrl, "https://m.media-amazon.com/images/I/71demo123._AC_SL1500_.jpg");
    assert.equal(trackedPayload.item.dealTier, "unknown");

    // 3. Remote stdio backend talking to the HTTP API
    const remote = createRemoteMcpBackend(baseUrl);
    const remoteItemsRes = (await handleMcpRequest(remote, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "vantage_list_items", arguments: { search: "Keychron" } },
    })) as { result: { content: Array<{ text: string }> } };
    const remoteItems = JSON.parse(remoteItemsRes.result.content[0].text);
    assert.equal(remoteItems.items.length, 1);
    assert.equal(remoteItems.items[0].title, "Keychron Q1 Pro Keyboard");

    const remoteRuleRes = (await handleMcpRequest(remote, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "vantage_create_radar_rule",
        arguments: { name: "Keyboards", keywords: ["keychron", "mechanical"], maxPrice: 250 },
      },
    })) as { result: { content: Array<{ text: string }> } };
    const createdRule = JSON.parse(remoteRuleRes.result.content[0].text);
    assert.equal(createdRule.rule.name, "Keyboards");

    const remoteOvRes = (await handleMcpRequest(remote, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "vantage_overview", arguments: {} },
    })) as { result: { content: Array<{ text: string }> } };
    const overview = JSON.parse(remoteOvRes.result.content[0].text);
    assert.equal(overview.counts.active, 1);

    const huntCreateRes = (await handleMcpRequest(remote, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "vantage_create_ebay_hunt",
        arguments: {
          query: "Keychron Q1 Pro",
          includeKeywords: ["wireless"],
          excludeKeywords: ["box only"],
          canadaOnly: true,
          targetPrice: 180,
        },
      },
    })) as { result: { content: Array<{ text: string }> } };
    const createdHunt = JSON.parse(huntCreateRes.result.content[0].text);
    assert.equal(createdHunt.hunt.query, "Keychron Q1 Pro");
    assert.ok(createdHunt.searchUrl.includes("LH_PrefLoc=1"));

    const huntListRes = (await handleMcpRequest(remote, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "vantage_list_ebay_hunts", arguments: {} },
    })) as { result: { content: Array<{ text: string }> } };
    const huntsList = JSON.parse(huntListRes.result.content[0].text);
    assert.equal(huntsList.hunts.length, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

const productPage = `<html><span id="productTitle">Sample Desk Lamp</span><div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$49.99</span></div></html>`;

async function startFixture(t: TestContext, gate?: Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "vantage-mcp-tools-"));
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("amazon.ca/dp/")) {
      await gate;
      return new Response(productPage, { status: 200 });
    }
    if (url.includes("api.ebay.com/identity")) return Response.json({ access_token: "test", expires_in: 7200 });
    if (url.includes("api.ebay.com/buy/browse")) return Response.json({ itemSummaries: [] });
    return new Response("", { status: 404 });
  };
  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA" });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, fakeFetch);
  const server = createVantageServer({ config, db, scheduler, fetchImpl: fakeFetch });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(async () => {
    scheduler.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
  const addDeal = () =>
    db.upsertRadarDeal({
      ruleId: null,
      source: "rfd",
      externalKey: "rfd:sample-1",
      title: "Sample Stand deal",
      url: "https://deals.example.com/sample-stand",
      price: 20,
      currency: "CAD",
      dealScore: 70,
      reasons: ["Made up"],
    }).deal;

  return { dir, db, scheduler, baseUrl, fakeFetch, item, addDeal };
}

interface ToolAnswer {
  isError: boolean;
  data: any;
  message: string;
}

async function callTool(backend: VantageMcpBackend, name: string, args?: unknown): Promise<ToolAnswer> {
  const res = (await handleMcpRequest(backend, {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args as Record<string, unknown> },
  })) as { result: { isError?: boolean; content: Array<{ text: string }> } };
  const message = res.result.content[0].text;
  return {
    isError: Boolean(res.result.isError),
    message,
    data: res.result.isError ? null : JSON.parse(message),
  };
}

for (const kind of ["local", "remote"] as const) {
  test(`every MCP tool answers through the ${kind} backend`, async (t) => {
    const app = await startFixture(t);
    const backend =
      kind === "local" ? createLocalMcpBackend(app.db, app.scheduler) : createRemoteMcpBackend(app.baseUrl);
    const deal = app.addDeal();
    const called = new Set<string>();
    const call = async (name: string, args?: unknown) => {
      called.add(name);
      const answer = await callTool(backend, name, args);
      assert.equal(answer.isError, false, `${name}: ${answer.message}`);
      return answer.data;
    };
    const id = app.item.id;

    const overview = await call("vantage_overview");
    assert.equal(overview.counts.active, 1);
    assert.equal(typeof overview.freshness.fresh, "number");
    assert.equal(typeof overview.extension.latestVersion, "string");

    assert.equal((await call("vantage_list_items", { bucket: "amazon_cart", search: "Lamp" })).items.length, 1);
    assert.equal((await call("vantage_list_items", { bucket: "manual" })).items.length, 0);

    const detail = await call("vantage_get_item", { id });
    assert.equal(detail.item.id, id);
    assert.ok(Array.isArray(detail.snapshots) && Array.isArray(detail.alerts));
    assert.ok("comparison" in detail);

    const tracked = await call("vantage_track_url", {
      url: "https://www.amazon.ca/dp/B0SAMPLE02",
      targetPrice: "$45",
    });
    assert.equal(tracked.item.targetPrice, 45);

    const updated = await call("vantage_update_item", { id, targetPrice: 40, sensitivity: "strong", snoozeDays: 3 });
    assert.equal(updated.item.targetPrice, 40);
    assert.ok(updated.item.snoozedUntil);
    const cleared = await call("vantage_update_item", { id, targetPrice: null, sensitivity: null, snoozeDays: null });
    assert.equal(cleared.item.targetPrice, null);
    assert.equal(cleared.item.sensitivity, null);
    assert.equal(cleared.item.snoozedUntil, null);

    assert.equal((await call("vantage_refresh_item", { id })).status, "ok");
    const refreshed = await call("vantage_refresh_all");
    assert.equal(refreshed.job.kind, "price_refresh");
    assert.equal(refreshed.job.status, "done");

    const rule = await call("vantage_create_radar_rule", { name: "Lamps", keywords: ["lamp"], maxPrice: null });
    assert.equal(rule.rule.name, "Lamps");
    assert.equal((await call("vantage_list_radar_rules")).rules.length, 1);
    assert.equal((await call("vantage_scan_radar")).job.kind, "radar_scan");
    assert.equal((await call("vantage_list_radar_deals")).deals.length, 1);
    const triaged = await call("vantage_triage_radar_deal", { id: deal.id, status: "dismissed" });
    assert.equal(triaged.deal.status, "dismissed");

    assert.ok(Array.isArray((await call("vantage_list_alerts", { status: "all", limit: 500 })).alerts));
    assert.ok(Array.isArray((await call("vantage_list_sync_events", { limit: 5 })).events));

    const hunt = await call("vantage_create_ebay_hunt", { query: "sample lamp", canadaOnly: false });
    assert.equal(hunt.hunt.query, "sample lamp");
    assert.equal((await call("vantage_list_ebay_hunts")).hunts.length, 1);
    assert.equal((await call("vantage_get_ebay_hunt", { id: hunt.hunt.id })).hunt.id, hunt.hunt.id);
    await call("vantage_research_ebay_hunt", { id: hunt.hunt.id });

    const comparisons = await call("vantage_list_comparisons", { winner: "all", dealsOnly: false });
    assert.ok(comparisons.comparisons.length >= 1);
    assert.equal(typeof comparisons.taxLabel, "string");
    assert.equal((await call("vantage_get_comparison", { amazonItemId: id })).amazonItem.id, id);
    const patched = await call("vantage_update_comparison", { amazonItemId: id, query: "sample lamp black" });
    assert.equal(patched.link.query, "sample lamp black");
    assert.equal((await call("vantage_scan_comparisons", { amazonItemId: id })).mode, "extension_research");
    const noKey = await call("vantage_scan_comparisons");
    assert.equal(noKey.mode, "extension_research");
    assert.equal(noKey.job, undefined);

    app.db.updateSettings({ ebayClientId: "test-client", ebayClientSecret: "test-secret" });
    const scanned = await call("vantage_scan_comparisons");
    assert.equal(scanned.mode, "ebay_api");
    assert.equal(scanned.job.status, "done");

    const jobs = await call("vantage_job_status");
    assert.deepEqual(
      jobs.jobs.map((job: { kind: string }) => job.kind).sort(),
      ["comparison_scan", "price_refresh", "radar_scan"],
    );
    assert.equal((await call("vantage_job_status", { kind: "radar_scan" })).jobs.length, 1);

    assert.deepEqual([...called].sort(), VANTAGE_MCP_TOOLS.map((tool) => tool.name).sort());
  });

  test(`MCP arguments are checked with clear errors through the ${kind} backend`, async (t) => {
    const app = await startFixture(t);
    const backend =
      kind === "local" ? createLocalMcpBackend(app.db, app.scheduler) : createRemoteMcpBackend(app.baseUrl);
    const id = app.item.id;
    const cases: Array<[string, unknown, RegExp]> = [
      ["vantage_get_item", {}, /id must be/],
      ["vantage_get_item", { id: 1.5 }, /id must be/],
      ["vantage_get_item", { id: 999 }, /not found/],
      ["vantage_get_item", { id, historyLimit: 0 }, /historyLimit/],
      ["vantage_list_items", { bucket: "shelf" }, /bucket.*amazon_cart/],
      ["vantage_update_item", { id, sensitivity: "loud" }, /sensitivity/],
      ["vantage_update_item", { id, targetPrice: -1 }, /targetPrice/],
      ["vantage_update_item", { id: 999, status: "archived" }, /not found/],
      ["vantage_refresh_item", { id: 999 }, /not found/],
      ["vantage_track_url", { url: "https://deals.example.com/lamp" }, /url/],
      ["vantage_create_radar_rule", { name: "x" }, /keywords/],
      ["vantage_triage_radar_deal", { id: 999, status: "new" }, /not found/],
      ["vantage_triage_radar_deal", { id: 1, status: "bought" }, /status/],
      ["vantage_list_alerts", { limit: -3 }, /limit/],
      ["vantage_create_ebay_hunt", {}, /query/],
      ["vantage_get_ebay_hunt", { id: 999 }, /not found/],
      ["vantage_research_ebay_hunt", { id: 999 }, /not found/],
      ["vantage_get_comparison", { amazonItemId: 999 }, /not found/],
      ["vantage_update_comparison", { amazonItemId: id, conditionFilter: "mint" }, /conditionFilter/],
      ["vantage_scan_comparisons", { amazonItemId: 999 }, /not found/],
      ["vantage_job_status", { kind: "backup" }, /kind/],
      ["vantage_overview", [1], /object/],
    ];
    for (const [name, args, message] of cases) {
      const answer = await callTool(backend, name, args);
      assert.equal(answer.isError, true, `${name} ${JSON.stringify(args)}: ${answer.message}`);
      assert.match(answer.message, message, `${name} ${JSON.stringify(args)}`);
    }
    const unknown = (await handleMcpRequest(backend, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "toString" },
    })) as { error: { code: number } };
    assert.equal(unknown.error.code, -32601);
  });

  test(`a long MCP job returns its state and can be asked about again (${kind})`, async (t) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const app = await startFixture(t, gate);
    t.after(() => release());
    const backend =
      kind === "local"
        ? createLocalMcpBackend(app.db, app.scheduler, { jobWaitMs: 60 })
        : createRemoteMcpBackend(app.baseUrl, undefined, fetch, { jobWaitMs: 60 });

    const first = await callTool(backend, "vantage_refresh_all");
    assert.equal(first.data.stillRunning, true);
    assert.equal(first.data.job.status, "running");
    assert.match(first.data.next, /vantage_job_status/);
    assert.equal((await callTool(backend, "vantage_refresh_all")).data.alreadyRunning, true);
    assert.equal((await callTool(backend, "vantage_job_status")).data.jobs[0].status, "running");

    release();
    await app.scheduler.startPriceRefresh("manual").finished;
    const status = await callTool(backend, "vantage_job_status", { kind: "price_refresh" });
    assert.equal(status.data.jobs[0].status, "done");
  });
}

test("MCP history is the newest 120 readings unless asked for more", async (t) => {
  const app = await startFixture(t);
  const backend = createLocalMcpBackend(app.db, app.scheduler);
  const snapshots = Array.from({ length: 200 }, (_, i) => ({ ...app.db.getItemDetail(app.item.id)!.snapshots[0], id: i }));
  const real = app.db.getItemDetail(app.item.id)!;
  t.mock.method(app.db, "getItemDetail", () => ({ ...real, snapshots }));

  const short = await callTool(backend, "vantage_get_item", { id: app.item.id });
  assert.equal(short.data.snapshots.length, 120);
  assert.equal(short.data.snapshots.at(-1).id, 199);
  const long = await callTool(backend, "vantage_get_item", { id: app.item.id, historyLimit: 1000 });
  assert.equal(long.data.snapshots.length, 200);
});

test("MCP tools carry honest annotations", () => {
  assert.equal(VANTAGE_MCP_TOOLS.length, 23);
  for (const tool of VANTAGE_MCP_TOOLS) {
    const { readOnlyHint, destructiveHint, idempotentHint, openWorldHint } = tool.annotations;
    for (const hint of [readOnlyHint, destructiveHint, idempotentHint, openWorldHint]) {
      assert.equal(typeof hint, "boolean", tool.name);
    }
    assert.ok(tool.description.length > 10, tool.name);
    assert.equal(readOnlyHint, /_(overview|list_|get_|job_status)/.test(tool.name), tool.name);
  }
});

test("the MCP server sends the API token and reports a server it cannot reach", async (t) => {
  const app = await startFixture(t);
  const sent: Array<string | null> = [];
  const backend = createRemoteMcpBackend(app.baseUrl, "  secret-test-token ", (input, init) => {
    sent.push(new Headers(init?.headers).get("authorization"));
    return fetch(input, init);
  });
  await callTool(backend, "vantage_overview");
  assert.deepEqual(sent, ["Bearer secret-test-token"]);

  const gone = createRemoteMcpBackend("http://deals.example.com", undefined, async () => {
    throw new TypeError("fetch failed");
  });
  const answer = await callTool(gone, "vantage_overview");
  assert.equal(answer.isError, true);
  assert.match(answer.message, /Cannot reach Vantage/);
});
