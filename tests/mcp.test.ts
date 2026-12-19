import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { createRemoteMcpBackend, handleMcpRequest, VANTAGE_MCP_TOOLS } from "../src/mcp.js";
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
