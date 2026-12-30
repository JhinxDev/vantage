import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { packExtension } from "../scripts/pack-extension.mjs";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { VantageScheduler } from "../src/scheduler.js";
import { createVantageServer } from "../src/server.js";

test("Vantage API end-to-end flow: auth sync, archiving, radar promotion, masked webhook & zip download", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-api-test-"));
  const discordRequests: Array<{ url: string; body: unknown }> = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("https://discord.com/api/webhooks/")) {
      discordRequests.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(null, { status: 204 });
    }
    if (url.includes("camelcamelcamel.com/product/")) {
      return new Response(
        `<html><title>Test SSD | camelcamelcamel</title><div>Lowest Price CA$140.00 90-Day Average CA$210.00</div></html>`,
        { status: 200 },
      );
    }
    if (url.includes("amazon.ca/dp/")) {
      return new Response(
        `<html><span id="productTitle">Test NVMe Drive</span><div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$134.99</span></div></html>`,
        { status: 200 },
      );
    }
    if (url.includes("redflagdeals.com/feed")) {
      return new Response(
        `<rss><channel><item><title>[Amazon.ca] Test NVMe SSD 2TB - $139.99 (30% off)</title><link>https://forums.redflagdeals.com/test-2799999/</link><description>Score: 40</description></item></channel></rss>`,
        { status: 200 },
      );
    }
    if (url.includes("graph.keepa.com/pricehistory.png")) {
      const fakePng = Buffer.alloc(400, 0x89);
      return new Response(fakePng, { status: 200, headers: { "content-type": "image/png" } });
    }
    return new Response("", { status: 404 });
  };

  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA", VANTAGE_DEFAULT_CURRENCY: "CAD" });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, mockFetch);
  const server = createVantageServer({ config, db, scheduler, fetchImpl: mockFetch });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check
    const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
    assert.equal(health.status, "ok");
    assert.equal(health.name, "vantage");

    // 2. Unauthenticated sync rejected
    const unauth = await fetch(`${baseUrl}/api/sync/amazon`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cart: [] }),
    });
    assert.equal(unauth.status, 401);

    // 3. Configure masked Discord webhook + rotate API token
    const saveSettings = await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        discordWebhookUrl: "https://discord.com/api/webhooks/123456789/secret_token_abcdef",
        defaultSensitivity: "strict",
      }),
    }).then((r) => r.json());
    assert.equal(saveSettings.settings.discordWebhookConfigured, true);
    assert.ok(!saveSettings.settings.discordWebhookMasked.includes("secret_token_abcdef"));

    const tokenRes = await fetch(`${baseUrl}/api/settings/token`, { method: "POST" }).then((r) => r.json());
    assert.ok(tokenRes.token.startsWith("vtg_"));

    const verifyBad = await fetch(`${baseUrl}/api/sync/verify`, {
      headers: { authorization: "Bearer wrong_token" },
    });
    assert.equal(verifyBad.status, 401);

    const verifyOk = await fetch(`${baseUrl}/api/sync/verify`, {
      headers: { authorization: `Bearer ${tokenRes.token}` },
    }).then((r) => r.json());
    assert.equal(verifyOk.ok, true);

    // 4. Sync Amazon Cart via Bearer token -> should bootstrap Camel baseline ($140 ATL / $210 avg) & fire Discord steal alert at $134.99
    const syncRes = await fetch(`${baseUrl}/api/sync/amazon`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokenRes.token}`,
      },
      body: JSON.stringify({
        region: "CA",
        cart: [
          {
            asin: "B0TEST1234",
            title: "Test NVMe Drive",
            listedPrice: 154.99,
            couponText: "Apply $20.00 coupon",
            quantity: 1,
          },
        ],
        savedForLater: [],
      }),
    }).then((r) => r.json());
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.added, 1);
    assert.equal(syncRes.alertsSent, 1);
    assert.equal(discordRequests.length, 1);

    // 5. An extension that cannot say it saw the whole cart archives nothing with an empty one.
    // Once it says the cart is complete, the removed item is archived and its record stays.
    const syncAmazon = (body: Record<string, unknown>) =>
      fetch(`${baseUrl}/api/sync/amazon`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${tokenRes.token}`,
        },
        body: JSON.stringify({ region: "CA", cart: [], savedForLater: [], ...body }),
      }).then((r) => r.json());
    assert.equal((await syncAmazon({})).archived, 0);
    assert.equal((await syncAmazon({ complete: { cart: true, saved: true } })).archived, 1);

    // 6. Radar Rule + Scan -> creates Radar Deal + sends Discord alert
    await fetch(`${baseUrl}/api/radar/rules`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "NVMe Deals", keywords: ["NVMe"], maxPrice: 180 }),
    });
    const scanRes = await fetch(`${baseUrl}/api/radar/scan?wait=1`, { method: "POST" }).then((r) => r.json());
    assert.equal(scanRes.newDeals, 1);
    assert.equal(scanRes.alertsSent, 1);

    // 7. Extension zip download returns valid PK zip bytes
    packExtension(resolve(import.meta.dirname, ".."));
    const zipRes = await fetch(`${baseUrl}/api/extension/download`);
    assert.equal(zipRes.status, 200);
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.readUInt16LE(0), 0x4b50); // 'PK'

    // 8. Full-lifetime Keepa chart proxy on synced Amazon item
    const itemsAfter = await fetch(`${baseUrl}/api/items?status=all`).then((r) => r.json());
    const amazonItemId = itemsAfter.items[0].id;
    const chartRes = await fetch(`${baseUrl}/api/items/${amazonItemId}/history-chart?range=all&theme=dark`);
    assert.equal(chartRes.status, 200);
    assert.equal(chartRes.headers.get("content-type"), "image/png");

    // 9. eBay Canada Hunt: create, ingest extension search results, verify Discord steal alert + Track promotion
    const huntRes = await fetch(`${baseUrl}/api/hunts/ebay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Viper V3 Pro (CA)",
        query: "Razer Viper V3 Pro",
        includeKeywords: ["wireless"],
        excludeKeywords: ["box only"],
        canadaOnly: true,
        targetPrice: 115,
      }),
    }).then((r) => r.json());
    assert.ok(huntRes.searchUrl.includes("LH_PrefLoc=1"));
    const huntId = huntRes.hunt.id;

    const ingestRes = await fetch(`${baseUrl}/api/hunts/ebay/${huntId}/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokenRes.token}`,
      },
      body: JSON.stringify({
        listings: [
          { itemId: "366866125692", title: "Razer Viper V3 Pro Wireless Mouse", listedPrice: 99.99, shippingCost: 0, listingType: "fixed" },
          { itemId: "227634713606", title: "Razer Viper V3 Pro Wireless White", listedPrice: 149.99, shippingCost: 10, listingType: "fixed" },
          { itemId: "227634713607", title: "Razer Viper V3 Pro Wireless BOX ONLY", listedPrice: 20, shippingCost: 0, listingType: "fixed" },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(ingestRes.ok, true);
    assert.equal(ingestRes.hunt.listingCount, 2);
    assert.equal(ingestRes.hunt.stealCount, 1);
    assert.equal(ingestRes.alertsSent, 1);
    assert.equal(discordRequests.length, 3);

    const promoteRes = await fetch(
      `${baseUrl}/api/hunts/ebay/listings/${ingestRes.listings[0].id}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ status: "tracked" }),
      },
    ).then((r) => r.json());
    assert.equal(promoteRes.listing.status, "tracked");
    assert.equal(promoteRes.trackedItem.externalId, "366866125692");
    assert.equal(promoteRes.trackedItem.bucket, "manual");
  } finally {
    scheduler.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
