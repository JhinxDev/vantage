import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  deriveEbayQueryFromAmazonTitle,
  evaluateCrossMarketMatches,
  extractProductIdentity,
} from "../src/collectors/cross-market.js";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { VANTAGE_MCP_TOOLS } from "../src/mcp.js";
import { VantageScheduler } from "../src/scheduler.js";
import { createVantageServer } from "../src/server.js";
import { computeAmazonAllIn, computeEbayAllIn, resolveTaxProfile } from "../src/tax.js";

test("tax engine computes Canadian province taxes, coupons, non-Prime shipping, and import charges", () => {
  const qcProfile = resolveTaxProfile({ taxProvince: "QC", customTaxRatePct: null });
  assert.equal(qcProfile.ratePct, 14.975);
  assert.equal(qcProfile.label, "QC 14.975% GST+QST");

  const taxSettings = {
    taxProvince: "QC" as const,
    customTaxRatePct: null,
    applyTaxOnEbay: true,
    ebayImportFeePct: 10,
    amazonNonPrimeShipping: 6.99,
  };

  // Non-Prime under $35 adds shipping before tax
  const amzSmall = computeAmazonAllIn(
    {
      listedPrice: 25,
      couponDiscount: 5,
      shippingCost: 0,
      effectivePrice: 20,
      isPrime: false,
      median90d: 30,
      camelAvg90d: null,
    },
    taxSettings,
  );
  assert.equal(amzSmall.subtotal, 20);
  assert.equal(amzSmall.shipping, 6.99);
  assert.equal(amzSmall.estimatedTax, 4.04); // 26.99 * 14.975% = 4.0417
  assert.equal(amzSmall.allInPrice, 31.03);

  // Explicit import charges take precedence over buffer; cross-border without explicit uses buffer
  const ebayExplicit = computeEbayAllIn(
    { listedPrice: 100, shippingCost: 15, importCharges: 22, isCrossBorder: true },
    taxSettings,
  );
  assert.equal(ebayExplicit.importCharges, 22);
  assert.equal(ebayExplicit.estimatedTax, 17.22); // (100+15)*14.975%
  assert.equal(ebayExplicit.allInPrice, 154.22);

  const ebayBuffer = computeEbayAllIn(
    { listedPrice: 100, shippingCost: 0, importCharges: 0, isCrossBorder: true },
    { ...taxSettings, applyTaxOnEbay: false },
  );
  assert.equal(ebayBuffer.importCharges, 10);
  assert.equal(ebayBuffer.estimatedTax, 0);
  assert.equal(ebayBuffer.allInPrice, 110);
});

test("query derivation preserves brand and model SKUs while stripping mojibake and SEO fluff", () => {
  const q1 = deriveEbayQueryFromAmazonTitle(
    "Kiprim Laser Distance Measure High Accuracy 50M LD50E Laser Tape Measure 165ft Compact",
  );
  assert.match(q1.query, /Kiprim/i);
  assert.match(q1.query, /LD50E/i);
  assert.ok(q1.query.length <= 64);

  const q2 = deriveEbayQueryFromAmazonTitle(
    "Cricut EasyPress® SE Taupe – 9 x 9 Heat Press + EasyPress Mat, 12 x 12",
  );
  assert.match(q2.query, /Cricut/i);
  assert.doesNotMatch(q2.query, /®|â|–/);

  const q3 = deriveEbayQueryFromAmazonTitle(
    "MSI Pro MP161E6 Portable Monitor, 15.6\" FHD IPS 1080p, USB Type-C, Mini-HDMI",
  );
  assert.match(q3.query, /MSI/i);
  assert.match(q3.query, /MP161E6/i);
});

test("cross-market evaluation filters parts/accessories and enforces A3 steal threshold", () => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-cm-eval-"));
  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA", VANTAGE_DEFAULT_CURRENCY: "CAD" });
  const db = new VantageDatabase(config);
  try {
    db.updateSettings({ taxProvince: "QC", applyTaxOnEbay: true });
    const settings = db.getSettings();

    const item = db.upsertItem({
      marketplace: "amazon",
      region: "CA",
      externalId: "B0CMTEST01",
      bucket: "amazon_saved",
      url: "https://www.amazon.ca/dp/B0CMTEST01",
      title: "Razer Viper V3 Pro SE Wireless Gaming Mouse, Black",
      currency: "CAD",
      listedPrice: 180,
      couponDiscount: 0,
      shippingCost: 0,
      isPrime: true,
      freshnessStatus: "extension_sync",
      snapshotSource: "extension",
      camelAvg90d: 210,
      camelAtlPrice: 170,
    }).item;

    const link = db.ensureCrossMarketLink(item.id)!;
    const evaluated = evaluateCrossMarketMatches(
      item,
      link,
      [
        {
          itemId: "111111111111",
          title: "Razer Viper V3 Pro Gaming Mouse FOR PARTS BROKEN",
          conditionLabel: "For parts or not working",
          listedPrice: 20,
          shippingCost: 0,
          listingType: "fixed",
        },
        {
          itemId: "222222222222",
          title: "Razer Viper V3 Pro Grip Tape Mouse Skates",
          conditionLabel: "Brand New",
          listedPrice: 12,
          shippingCost: 0,
          listingType: "fixed",
        },
        {
          itemId: "333333333333",
          title: "Razer Viper V3 Pro Wireless Gaming Mouse Black Open Box",
          conditionLabel: "Open Box",
          listedPrice: 110,
          shippingCost: 0,
          sellerLocation: "Toronto, ON, Canada",
          isCrossBorder: false,
          listingType: "fixed",
        },
        {
          itemId: "444444444444",
          title: "Razer Viper V3 Pro Wireless Gaming Mouse Black New",
          conditionLabel: "Brand New",
          listedPrice: 190,
          shippingCost: 10,
          sellerLocation: "Canada",
          isCrossBorder: false,
          listingType: "fixed",
        },
      ],
      settings,
    );

    // Parts and cheap grip tape accessory must be excluded
    assert.equal(evaluated.matches.length, 2);
    assert.equal(evaluated.winner, "ebay");
    assert.equal(evaluated.matches[0].externalId, "333333333333");
    assert.equal(evaluated.matches[0].dealTier, "steal");
    assert.ok(evaluated.matches[0].dealScore >= 80);
    assert.ok((evaluated.savingsCad ?? 0) > 70);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("end-to-end /api/compare lifecycle: auto-link, ingest, Discord alert, cooldown, tax recalc, dismiss, and MCP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-cm-api-"));
  const discordBodies: unknown[] = [];

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes("discord.com/api/webhooks/")) {
      if (init?.body) discordBodies.push(JSON.parse(String(init.body)));
      return new Response(null, { status: 204 });
    }
    return new Response("ok", { status: 200 });
  };

  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA", VANTAGE_DEFAULT_CURRENCY: "CAD" });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, mockFetch);
  const server = createVantageServer({ config, db, scheduler, fetchImpl: mockFetch });

  const { token } = db.rotateApiToken();
  db.updateSettings({
    discordWebhookUrl: "https://discord.com/api/webhooks/123456789012345678/" + "test_fake_hook_token",
    taxProvince: "ON",
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Track Amazon Saved item -> auto-creates cross_market_link
    const item = db.upsertItem({
      marketplace: "amazon",
      region: "CA",
      externalId: "B0CMAPI001",
      bucket: "amazon_saved",
      url: "https://www.amazon.ca/dp/B0CMAPI001",
      title: "Casio LK-S450 Lighted 61-key Portable Keyboard",
      currency: "CAD",
      listedPrice: 300,
      couponDiscount: 0,
      shippingCost: 0,
      isPrime: true,
      freshnessStatus: "extension_sync",
      snapshotSource: "extension",
      camelAvg90d: 320,
    }).item;

    const list1 = await fetch(`${baseUrl}/api/compare`).then((r) => r.json());
    assert.equal(list1.comparisons.length, 1);
    assert.equal(list1.comparisons[0].link.winner, "pending");

    // 2. Extension ingests eBay Canada results (1 steal + 1 higher priced)
    const ingestRes = await fetch(`${baseUrl}/api/compare/${item.id}/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        listings: [
          {
            itemId: "555555555555",
            title: "Casio LK-S450 61-Key Keyboard Excellent Used",
            conditionLabel: "Pre-Owned",
            listedPrice: 170,
            shippingCost: 20,
            importCharges: 0,
            sellerLocation: "Montreal, QC, Canada",
            isCrossBorder: false,
            listingType: "fixed",
          },
          {
            itemId: "666666666666",
            title: "Casio LK-S450 61-Key Keyboard Brand New",
            conditionLabel: "Brand New",
            listedPrice: 310,
            shippingCost: 15,
            sellerLocation: "Canada",
            isCrossBorder: false,
            listingType: "fixed",
          },
        ],
      }),
    }).then((r) => r.json());

    assert.equal(ingestRes.ok, true);
    assert.equal(ingestRes.link.winner, "ebay");
    assert.equal(ingestRes.link.bestMatchTier, "steal");
    assert.equal(ingestRes.alertsSent, 1);
    assert.equal(discordBodies.length, 1);

    // 3. Re-ingesting same steal does NOT spam Discord (cooldown)
    const ingest2 = await fetch(`${baseUrl}/api/compare/${item.id}/ingest`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        listings: [
          {
            itemId: "555555555555",
            title: "Casio LK-S450 61-Key Keyboard Excellent Used",
            conditionLabel: "Pre-Owned",
            listedPrice: 170,
            shippingCost: 20,
            sellerLocation: "Montreal, QC, Canada",
            isCrossBorder: false,
            listingType: "fixed",
          },
        ],
      }),
    }).then((r) => r.json());
    assert.equal(ingest2.alertsSent, 0);
    assert.equal(discordBodies.length, 1);

    // 4. Changing province tax to QC (14.975%) recalculates all-in totals automatically
    await fetch(`${baseUrl}/api/settings`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ taxProvince: "QC" }),
    });
    const detailQc = await fetch(`${baseUrl}/api/compare/${item.id}`).then((r) => r.json());
    assert.equal(detailQc.taxProfile.province, "QC");
    assert.equal(detailQc.amazonBreakdown.allInPrice, 344.93); // 300 * 1.14975
    assert.equal(detailQc.matches[0].allInPrice, 218.45); // 190 * 1.14975

    // 5. Dismissing best match promotes the next listing cleanly (Amazon wins now!)
    const bestMatchId = detailQc.matches[0].id;
    const dismissRes = await fetch(`${baseUrl}/api/compare/matches/${bestMatchId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ status: "dismissed" }),
    }).then((r) => r.json());
    assert.equal(dismissRes.link.winner, "amazon");

    // 6. MCP exposes the comparison tools
    for (const name of ["vantage_list_comparisons", "vantage_get_comparison", "vantage_scan_comparisons"]) {
      assert.ok(VANTAGE_MCP_TOOLS.some((t) => t.name === name), name);
    }
    const overview = await fetch(`${baseUrl}/api/overview`).then((r) => r.json());
    assert.equal(overview.counts.crossMarketLinked, 1);

    // 7. Extension parser extracts vantage_compare, importCharges, and sellerLocation
    const { createRequire } = await import("node:module");
    const require = createRequire(import.meta.url);
    const parsers = require("../extension/lib/parsers.js");
    const fakeCard = {
      textContent: "Razer Viper V3 Pro Open Box CA $120.00 +C $15.00 shipping +C $18.50 import charges from United States",
      closest: () => null,
      querySelector(sel: string) {
        if (sel.includes("a[href*='/itm/']")) {
          return { getAttribute: () => "https://www.ebay.ca/itm/777777777777" };
        }
        if (sel.includes("title")) {
          return { textContent: "Razer Viper V3 Pro Wireless Mouse" };
        }
        if (sel.includes("price")) {
          return { textContent: "C $120.00" };
        }
        if (sel.includes("shipping")) {
          return { textContent: "+C $15.00 shipping" };
        }
        if (sel.includes("subtitle")) {
          return { textContent: "Open Box" };
        }
        return null;
      },
      querySelectorAll: () => [],
    };
    const fakeDoc = {
      querySelectorAll: (sel: string) => (sel.includes("srp-results") ? [fakeCard] : []),
    };
    const parsedSearch = parsers.parseEbaySearchPage(
      fakeDoc,
      "https://www.ebay.ca/sch/i.html?_nkw=Razer+Viper+V3+Pro&vantage_compare=42",
      "www.ebay.ca",
    );
    assert.equal(parsedSearch.compareItemId, 42);
    assert.equal(parsedSearch.listings.length, 1);
    assert.equal(parsedSearch.listings[0].importCharges, 18.5);
    assert.equal(parsedSearch.listings[0].isCrossBorder, true);
    assert.match(parsedSearch.listings[0].sellerLocation, /United States/);

    // 8. Queue endpoint requires valid bearer for extension origins
    const queueDenied = await fetch(`${baseUrl}/api/compare/queue`, {
      headers: { origin: "chrome-extension://abcdefghijklmnop" },
    });
    assert.equal(queueDenied.status, 401);
    const queueOk = await fetch(`${baseUrl}/api/compare/queue`, {
      headers: {
        origin: "chrome-extension://abcdefghijklmnop",
        authorization: `Bearer ${token}`,
      },
    }).then((r) => r.json());
    assert.equal(queueOk.queue.length, 1);
    assert.match(queueOk.queue[0].searchUrl, /vantage_compare=/);
  } finally {
    server.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("out-of-stock $0 Amazon items return null allInPrice instead of shipping-only totals", () => {
  const res = computeAmazonAllIn(
    {
      listedPrice: 0,
      couponDiscount: 0,
      shippingCost: 0,
      effectivePrice: 0,
      isPrime: false,
      median90d: null,
      camelAvg90d: null,
    },
    {
      taxProvince: "QC",
      customTaxRatePct: null,
      applyTaxOnEbay: true,
      ebayImportFeePct: 0,
      amazonNonPrimeShipping: 6.99,
    },
  );
  assert.equal(res.subtotal, null);
  assert.equal(res.allInPrice, null);
  assert.equal(res.shipping, 0);
  assert.equal(res.estimatedTax, 0);
});

test("strict identity gate rejects all 12 real-world false positives and keeps exact matches", () => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-cm-strict-"));
  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA", VANTAGE_DEFAULT_CURRENCY: "CAD" });
  const db = new VantageDatabase(config);
  try {
    db.updateSettings({ taxProvince: "QC", applyTaxOnEbay: true });
    const settings = db.getSettings();

    const rejectCases: Array<{ amzTitle: string; amzPrice: number; badEbayTitle: string; badPrice: number; badCond?: string }> = [
      {
        amzTitle: 'MSI Pro MP161E6 Portable Monitor, 15.6" FHD IPS 1080p, USB Type-C, Mini-HDMI',
        amzPrice: 94.99,
        badEbayTitle: '15.6" 1080P Portable Monitor USB C Mini HDMI Plug & Play IPS LCD Gaming Monitor',
        badPrice: 49.99,
      },
      {
        amzTitle: "Razer Viper V3 Pro SE Wireless Gaming Mouse, 95 Hr Battery, 54g, Black | 35K DPI",
        amzPrice: 99.98,
        badEbayTitle: "Razer Atheris wireless Gaming Mouse - RC30-021702 - Tested Good no Dongle",
        badPrice: 20,
      },
      {
        amzTitle: "Razer Viper V3 Pro SE Wireless Gaming Mouse, 95 Hr Battery, 54g, Black | 35K DPI",
        amzPrice: 99.98,
        badEbayTitle: "Razer Viper V2 Pro Wireless Gaming Mouse Black",
        badPrice: 70,
      },
      {
        amzTitle: "Casio LK-S450 Lighted 61-key Portable Arranger Keyboard Bundle with Stand",
        amzPrice: 489.99,
        badEbayTitle: "Casio Casiotone CT-S300 61-Key Keyboard Touch Sensitive w/ AC Adapter READ COND",
        badPrice: 99.99,
      },
      {
        amzTitle: "Honeywell HWC778BC Dual Comfort Cool Mist + Warm Steam Humidifier, Black",
        amzPrice: 137.99,
        badEbayTitle: "Honeywell HWM845BC Soothing Comfort Warm Mist Humidifier, Black",
        badPrice: 40.88,
      },
      {
        amzTitle: "Cricut EasyPress SE Taupe 9 x 9 Heat Press + EasyPress Mat, 12 x 12",
        amzPrice: 113.78,
        badEbayTitle: "Cricut Smart Iron, Grass Green (13in x 3ft) | HTV Heat Transfer Vinyl - Matle",
        badPrice: 22.99,
      },
      {
        amzTitle: "PETLIBRO Upgrade Cat Water Fountain, Dockstream 2 Smart App Monitoring 3L",
        amzPrice: 109.99,
        badEbayTitle: "Set of 3 GOLDTONE 6-Chamber Replacement Pet Water Filters - Drinkwell Fountains",
        badPrice: 9.99,
      },
      {
        amzTitle: "UGREEN KVM Switch 1 Monitor 2 Computers HDMI KVM Switch | Support 4K@60Hz",
        amzPrice: 39.99,
        badEbayTitle: "4K HDMI Switch Box 60Hz Splitter Adapter Bi-Directional 2 in 1 Out or 1 in 2 Out",
        badPrice: 14.95,
      },
      {
        amzTitle: "Lamicall Portable Car Tire Inflator - Air Compressor [150 PSI] Cordless Air Pump",
        amzPrice: 64.99,
        badEbayTitle: "1-Pack Brass Tire Air Chuck, Locking Quick Connect Inflator Hose Adapter",
        badPrice: 7.99,
      },
      {
        amzTitle: "DEEPLEE PLA MATTE 2.0 Filament 1.75mm Black 2KG | Matte Finish PLA 3D Printer Filaments",
        amzPrice: 32.39,
        badEbayTitle: "3D Pen PLA Filament Refills 1.75mm 36M 50M 100M 150M 200M Colour Pack",
        badPrice: 13.99,
      },
      {
        amzTitle: "Kiprim Laser Distance Measure High Accuracy 50M LD50E Laser Tape Measure",
        amzPrice: 26.09,
        badEbayTitle: "MiLESEEY Laser Measure Device 50M, Laser Distance Meter With 2 Spirit Level",
        badPrice: 16.99,
      },
      {
        amzTitle: "Rii Wireless and Bluetooth Touch TV Keyboard with Media Control-Black | BT 5.1+2.4G",
        amzPrice: 35.99,
        badEbayTitle: "Rii MX3 Air Fly Mouse 2.4GHz Wireless Keyboard Remote control for PC Android Tv",
        badPrice: 10.99,
      },
      {
        amzTitle: "CYBEART | Artemis 52g Ultra-Light Wireless Gaming Mouse | Dual 300mA Hyperswap",
        amzPrice: 67.99,
        badEbayTitle: "Jokab Safety E1T 1,5s Safety Expansion Relay 300mA 10V 3W E1T 847.0358",
        badPrice: 95,
      },
      {
        amzTitle: "Cricut EasyPress SE Taupe 9 x 9 Heat Press + EasyPress Mat, 12 x 12",
        amzPrice: 113.78,
        badEbayTitle: "Cricut EasyPress Mini Heat Press Machine, Zen Blue Barely used",
        badPrice: 40,
      },
      {
        amzTitle: "PETLIBRO Upgrade Cat Water Fountain, Dockstream 2 Smart App Monitoring 3L",
        amzPrice: 109.99,
        badEbayTitle: "PETLIBRO Splash Shield for 3L Dockstream 2 Cat Water Fountain, Spill Guard Cover",
        badPrice: 35,
      },
      {
        amzTitle: "Gillette Rapid Foaming Shave Gel for Men by GilletteLabs, 198g",
        amzPrice: 11.29,
        badEbayTitle: "Gillette Venus with Olay, Ultra Moisture Shave Gel - 170 g",
        badPrice: 12,
      },
    ];

    for (let i = 0; i < rejectCases.length; i++) {
      const c = rejectCases[i];
      const item = db.upsertItem({
        marketplace: "amazon",
        region: "CA",
        externalId: `B0REJ${String(i).padStart(5, "0")}`,
        bucket: "amazon_saved",
        url: `https://www.amazon.ca/dp/B0REJ${String(i).padStart(5, "0")}`,
        title: c.amzTitle,
        currency: "CAD",
        listedPrice: c.amzPrice,
        isPrime: true,
        freshnessStatus: "extension_sync",
        snapshotSource: "extension",
      }).item;
      const link = db.ensureCrossMarketLink(item.id)!;
      const res = evaluateCrossMarketMatches(
        item,
        link,
        [
          {
            itemId: `8000000000${String(i).padStart(2, "0")}`,
            title: c.badEbayTitle,
            conditionLabel: c.badCond ?? "Brand New",
            listedPrice: c.badPrice,
            shippingCost: 0,
            listingType: "fixed",
          },
        ],
        settings,
      );
      assert.equal(
        res.matches.length,
        0,
        `Expected rejection for "${c.badEbayTitle}" vs "${c.amzTitle}" (query="${link.query}")`,
      );
    }

    // Positive exact-match cases
    const acceptCases: Array<{ amzTitle: string; amzPrice: number; goodEbayTitle: string; goodPrice: number; expectedQueryRe: RegExp }> = [
      {
        amzTitle: "PETLIBRO RFID Automatic Cat Feeder with Collar Tag Sensor | White, 3L",
        amzPrice: 179.54,
        goodEbayTitle: "PETLIBRO RFID Automatic Cat Feeder, 5G Wi-Fi Automatic Pet Feeder, 3L Cat Feeder",
        goodPrice: 150,
        expectedQueryRe: /PETLIBRO/i,
      },
      {
        amzTitle: "Razer Viper V3 Pro SE Wireless Gaming Mouse, 95 Hr Battery, 54g, Black | 35K DPI",
        amzPrice: 150,
        goodEbayTitle: "Razer Viper V3 Pro Wireless Gaming Mouse Black Open Box",
        goodPrice: 95,
        expectedQueryRe: /Razer Viper V3 Pro/i,
      },
      {
        amzTitle: 'MSI Pro MP161E6 Portable Monitor, 15.6" FHD IPS 1080p, USB Type-C',
        amzPrice: 94.99,
        goodEbayTitle: 'MSI PRO MP161E6 15.6" Portable Monitor Brand New Sealed',
        goodPrice: 70,
        expectedQueryRe: /MSI.*MP161E6/i,
      },
      {
        amzTitle: "Casio LK-S450 Lighted 61-key Portable Arranger Keyboard Bundle",
        amzPrice: 489.99,
        goodEbayTitle: "Casio LK-S450 61-Key Portable Keyboard Good Condition",
        goodPrice: 280,
        expectedQueryRe: /Casio.*LK-S450/i,
      },
    ];

    for (let i = 0; i < acceptCases.length; i++) {
      const c = acceptCases[i];
      const item = db.upsertItem({
        marketplace: "amazon",
        region: "CA",
        externalId: `B0ACC${String(i).padStart(5, "0")}`,
        bucket: "amazon_saved",
        url: `https://www.amazon.ca/dp/B0ACC${String(i).padStart(5, "0")}`,
        title: c.amzTitle,
        currency: "CAD",
        listedPrice: c.amzPrice,
        isPrime: true,
        freshnessStatus: "extension_sync",
        snapshotSource: "extension",
      }).item;
      const link = db.ensureCrossMarketLink(item.id)!;
      assert.match(link.query, c.expectedQueryRe);
      const res = evaluateCrossMarketMatches(
        item,
        link,
        [
          {
            itemId: `9000000000${String(i).padStart(2, "0")}`,
            title: c.goodEbayTitle,
            conditionLabel: "Open Box",
            listedPrice: c.goodPrice,
            shippingCost: 0,
            listingType: "fixed",
          },
        ],
        settings,
      );
      assert.equal(
        res.matches.length,
        1,
        `Expected exact match for "${c.goodEbayTitle}" vs "${c.amzTitle}" (identity="${extractProductIdentity(c.amzTitle).summaryLabel}")`,
      );
      assert.ok(res.matches[0].relevanceScore >= 70);
    }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseEbaySearchPage stops cleanly at 'Results matching fewer words' divider and skips sponsored cards", async () => {
  const { createRequire } = await import("node:module");
  const require = createRequire(import.meta.url);
  const parsers = require("../extension/lib/parsers.js");

  const makeCard = (id: string, title: string, price: string, sponsored = false) => ({
    className: "s-card",
    textContent: `${sponsored ? "Sponsored " : ""}${title} ${price}`,
    getAttribute: (a: string) => (a === "class" ? "s-card" : null),
    closest: () => null,
    querySelector(sel: string) {
      if (sel.includes("a[href*='/itm/']")) return { getAttribute: () => `https://www.ebay.ca/itm/${id}` };
      if (sel.includes("title--tag") || sel.includes("sponsored")) {
        return sponsored ? { textContent: "Sponsored" } : null;
      }
      if (sel.includes("title")) return { textContent: title };
      if (sel.includes("price")) return { textContent: price };
      return null;
    },
    querySelectorAll: () => [],
  });

  const divider = {
    className: "srp-river-answer srp-river-answer--REWRITE_START",
    textContent: "Results matching fewer words",
    getAttribute: () => "srp-river-answer srp-river-answer--REWRITE_START",
  };

  const fakeDoc = {
    querySelector: (sel: string) =>
      sel.includes("srp-results")
        ? {
            children: [
              makeCard("111111111111", "MSI Pro MP161E6 Portable Monitor", "C $89.99", false),
              makeCard("222222222222", "Generic Sponsored Monitor", "C $49.99", true),
              divider,
              makeCard("333333333333", "Unrelated 15.6 Portable Monitor Fallback", "C $39.99", false),
            ],
          }
        : null,
    querySelectorAll: () => [],
  };

  const parsed = parsers.parseEbaySearchPage(
    fakeDoc,
    "https://www.ebay.ca/sch/i.html?_nkw=MSI+Pro+MP161E6&vantage_compare=17",
    "www.ebay.ca",
  );
  assert.equal(parsed.listings.length, 1);
  assert.equal(parsed.listings[0].itemId, "111111111111");
});

test("migrateCrossMarketStrictV2 purges legacy false positives and resets alert cooldown on reopened DB", () => {
  const dir = mkdtempSync(join(tmpdir(), "vantage-cm-mig-"));
  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA", VANTAGE_DEFAULT_CURRENCY: "CAD" });
  const db1 = new VantageDatabase(config);
  const item = db1.upsertItem({
    marketplace: "amazon",
    region: "CA",
    externalId: "B0MIGRATE1",
    bucket: "amazon_saved",
    url: "https://www.amazon.ca/dp/B0MIGRATE1",
    title: 'MSI Pro MP161E6 Portable Monitor, 15.6" FHD IPS 1080p',
    currency: "CAD",
    listedPrice: 94.99,
    isPrime: true,
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
  }).item;
  const link = db1.ensureCrossMarketLink(item.id)!;
  // Simulate a legacy v0.5.0 false-positive row + cooldown timestamp
  db1.db
    .prepare(
      `INSERT INTO cross_market_matches (
         link_id, external_id, title, url, listed_price, shipping_cost, import_charges, estimated_tax,
         all_in_price, currency, is_cross_border, relevance_score, deal_score, deal_tier, reasons_json,
         status, discovered_at, updated_at
       ) VALUES (?, '777777777700', '15.6 Portable Monitor Generic', 'https://www.ebay.ca/itm/777777777700', 49.99, 0, 0, 7.49, 57.48, 'CAD', 0, 24, 100, 'steal', '[]', 'active', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
    )
    .run(link.id);
  db1.markCrossMarketLinkAlerted(link.id, 57.48);
  db1.deleteSettingRaw("cross_market_strict_v3_migrated");
  db1.close();

  const db2 = new VantageDatabase(config);
  try {
    const after = db2.getCrossMarketComparison(item.id)!;
    assert.equal(after.matches.length, 0);
    assert.equal(after.link.lastAlertedAt, null);
    assert.equal(after.link.lastComparedAt, null);
    assert.match(after.link.query, /MSI.*MP161E6/i);
  } finally {
    db2.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
