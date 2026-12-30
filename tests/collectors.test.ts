import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchAmazonProduct,
  parseAmazonProductHtml,
  parseAmazonUrl,
  parseCamelHtml,
} from "../src/collectors/amazon.js";
import { buildItemDealEmbed } from "../src/collectors/discord.js";
import { fetchEbayItem, parseEbayItemHtml, parseEbayUrl } from "../src/collectors/ebay.js";
import { evaluateEbayHuntListings } from "../src/collectors/ebay-hunts.js";
import { buildKeepaChartUrl } from "../src/collectors/keepa.js";
import {
  matchRadarRules,
  parseCamelTopDropsRss,
  parseRedFlagDealsRss,
  readCamelTopDropsFeed,
  readRedFlagDealsFeed,
} from "../src/collectors/radar.js";
import { loadConfig } from "../src/config.js";
import type { RadarRule, TrackedItem } from "../src/types.js";

test("parseAmazonUrl and parseEbayUrl normalize canonical regional URLs", () => {
  const amz = parseAmazonUrl("https://www.amazon.ca/Logitech-Mouse/dp/B09JQMJHXY?ref=sr_1_1");
  assert.ok(amz);
  assert.equal(amz.asin, "B09JQMJHXY");
  assert.equal(amz.region, "CA");
  assert.equal(amz.canonicalUrl, "https://www.amazon.ca/dp/B09JQMJHXY");

  const ebay = parseEbayUrl("https://www.ebay.ca/itm/256412345678?hash=item3bba");
  assert.ok(ebay);
  assert.equal(ebay.itemId, "256412345678");
  assert.equal(ebay.region, "CA");
  assert.equal(ebay.canonicalUrl, "https://www.ebay.ca/itm/256412345678");
});

test("parseAmazonProductHtml extracts price + coupon and flags bot checks softly", () => {
  const okHtml = `
    <html>
      <span id="productTitle">Samsung 990 PRO 2TB NVMe SSD</span>
      <div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$219.99</span></div>
      <label id="couponTextpctch1">Apply $20.00 coupon</label>
      <img id="landingImage" src="https://m.media-amazon.com/images/I/test.jpg" />
    </html>
  `;
  const ok = parseAmazonProductHtml(okHtml);
  assert.equal(ok.status, "ok");
  assert.equal(ok.title, "Samsung 990 PRO 2TB NVMe SSD");
  assert.equal(ok.listedPrice, 219.99);
  assert.equal(ok.couponDiscount, 20);
  assert.equal(ok.inStock, true);

  const captchaHtml = `<html><title>Amazon.ca</title><p>Enter the characters you see below</p></html>`;
  const throttled = parseAmazonProductHtml(captchaHtml);
  assert.equal(throttled.status, "throttled");
});

test("parseCamelHtml and parseEbayItemHtml extract baselines and JSON-LD offers", () => {
  const camel = parseCamelHtml(`
    <html>
      <title>Samsung 990 PRO | camelcamelcamel.com</title>
      <table><tr><td>Lowest Price</td><td>CA$159.99</td></tr><tr><td>90-Day Average</td><td>CA$229.99</td></tr></table>
    </html>
  `);
  assert.equal(camel.ok, true);
  assert.equal(camel.camelAtlPrice, 159.99);
  assert.equal(camel.camelAvg90d, 229.99);

  const ebay = parseEbayItemHtml(`
    <html>
      <script type="application/ld+json">
        {"@type":"Product","name":"Mechanical Keyboard","offers":{"price":"135.00","availability":"https://schema.org/InStock"}}
      </script>
      <div class="ux-labels-values--shipping"><span class="ux-textspans">+$15.00 shipping</span></div>
    </html>
  `);
  assert.equal(ebay.status, "ok");
  assert.equal(ebay.title, "Mechanical Keyboard");
  assert.equal(ebay.listedPrice, 135);
  assert.equal(ebay.shippingCost, 15);
});

test("Radar RSS & Atom parsers and rule matching filter keywords, excludes, and max price", () => {
  const rfdAtomXml = `
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
      <entry>
        <link href="https://forums.redflagdeals.com/viewtopic.php?t=2711111"/>
        <title type="html"><![CDATA[[Amazon.ca] WD Black SN850X 2TB NVMe SSD - $164.99 (35% off)]]></title>
        <media:thumbnail url="https://example.com/sn850x.jpg"/>
        <content type="html"><![CDATA[Score: 42]]></content>
      </entry>
      <entry>
        <link href="https://forums.redflagdeals.com/viewtopic.php?t=2711112"/>
        <title type="html"><![CDATA[[Newegg] Refurbished NVMe Enclosure - $29.99]]></title>
        <content type="html"><![CDATA[Score: 5]]></content>
      </entry>
    </feed>
  `;
  const camelXml = `
    <rss><channel>
      <item>
        <title>Crucial T500 2TB NVMe - down 28.00% ($60.00) to $154.99 from $214.99</title>
        <link>https://ca.camelcamelcamel.com/product/B0CK2TC9JN</link>
        <description>Drop 28%</description>
      </item>
    </channel></rss>
  `;

  const candidates = [
    ...parseRedFlagDealsRss(rfdAtomXml, "CAD"),
    ...parseCamelTopDropsRss(camelXml, "CAD"),
  ];
  assert.equal(candidates.length, 3);
  assert.equal(candidates[0].imageUrl, "https://example.com/sn850x.jpg");
  assert.equal(candidates[2].price, 154.99);

  const rule: RadarRule = {
    id: 1,
    name: "2TB NVMe",
    keywords: ["nvme", "sn850x"],
    excludeKeywords: ["refurbished", "enclosure"],
    maxPrice: 180,
    minRfdScore: 15,
    minDropPct: 20,
    sources: ["rfd", "camel"],
    notifyDiscord: true,
    enabled: true,
    createdAt: "",
    updatedAt: "",
  };

  const matched = matchRadarRules(candidates, [rule]);
  assert.equal(matched.length, 2);
  assert.ok(matched.every((m) => !m.candidate.title.toLowerCase().includes("refurbished")));
});

test("parseAmazonProductHtml and parseEbayItemHtml ignore embedded script i18n unavailability strings", () => {
  const amazonInStockWithJsStrings = `
    <html>
      <span id="productTitle">Kiprim Laser Distance Measure 50M</span>
      <div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$26.09</span></div>
      <div id="availability"><span>In Stock</span></div>
      <script>
        var cfg = {"a11ySizeUnavailabilityText":", currently unavailable in the selected colour"};
      </script>
    </html>
  `;
  const parsedAmzInStock = parseAmazonProductHtml(amazonInStockWithJsStrings);
  assert.equal(parsedAmzInStock.status, "ok");
  assert.equal(parsedAmzInStock.listedPrice, 26.09);
  assert.equal(parsedAmzInStock.inStock, true);

  const amazonActuallyOos = `
    <html>
      <span id="productTitle">Outdated Widget</span>
      <div id="availability"><span>Currently unavailable. We don't know when or if this item will be back in stock.</span></div>
    </html>
  `;
  const parsedAmzOos = parseAmazonProductHtml(amazonActuallyOos);
  assert.equal(parsedAmzOos.status, "ok");
  assert.equal(parsedAmzOos.inStock, false);

  const ebayInStockWithJsStrings = `
    <html>
      <script type="application/ld+json">
        {"@type":"Product","name":"Monitor Arm","offers":{"price":"89.99","availability":"https://schema.org/InStock"}}
      </script>
      <script>window.__i18n = {"oos": "Out of stock"};</script>
    </html>
  `;
  const parsedEbay = parseEbayItemHtml(ebayInStockWithJsStrings);
  assert.equal(parsedEbay.status, "ok");
  assert.equal(parsedEbay.inStock, true);
});

test("buildKeepaChartUrl and evaluateEbayHuntListings compute Canada median, junk filtering, and steal tiers", () => {
  const keepaUrl = buildKeepaChartUrl("B0CB8BH6CR", "CA", "all", "dark");
  assert.ok(keepaUrl.includes("graph.keepa.com/pricehistory.png"));
  assert.ok(keepaUrl.includes("asin=B0CB8BH6CR"));
  assert.ok(keepaUrl.includes("domain=ca"));
  assert.ok(keepaUrl.includes("range=3650"));

  const huntEval = evaluateEbayHuntListings(
    {
      query: "Razer Viper V3 Pro",
      includeKeywords: ["wireless"],
      excludeKeywords: ["box only", "for parts"],
      targetPrice: 110,
      buyingFormat: "bin",
      conditionFilter: "any",
    },
    [
      { itemId: "366866125692", title: "Razer Viper V3 Pro Wireless Gaming Mouse", listedPrice: 105, shippingCost: 0, listingType: "fixed" },
      { itemId: "227634713606", title: "Razer Viper V3 Pro Wireless White", listedPrice: 149.99, shippingCost: 0, listingType: "fixed" },
      { itemId: "128245415645", title: "Razer Viper V3 Pro Wireless Black", listedPrice: 159.99, shippingCost: 10, listingType: "fixed" },
      { itemId: "999111222333", title: "Razer Viper V3 Pro Wireless BOX ONLY empty", listedPrice: 15, shippingCost: 0, listingType: "fixed" },
      { itemId: "999111222334", title: "Razer Viper V3 Pro Wired Cable", listedPrice: 25, shippingCost: 0, listingType: "fixed" },
    ],
  );

  assert.equal(huntEval.listingCount, 3);
  assert.equal(huntEval.marketMedianCad, 149.99);
  assert.equal(huntEval.lowestLandedCad, 105);
  assert.equal(huntEval.stealCount, 1);
  assert.equal(huntEval.listings[0].externalId, "366866125692");
  assert.equal(huntEval.listings[0].dealTier, "steal");

  // Sibling 80/100+ gate check: 20% below median with paid shipping scores 70 -> strong, NOT steal
  const sub80Eval = evaluateEbayHuntListings(
    {
      query: "Mechanical Keyboard",
      includeKeywords: [],
      excludeKeywords: [],
      targetPrice: null,
      buyingFormat: "bin",
      conditionFilter: "any",
    },
    [
      { itemId: "111000111001", title: "Mechanical Keyboard A", listedPrice: 100, shippingCost: 20, listingType: "fixed" }, // 120 landed (20% below 150) => 40 + 30 = 70
      { itemId: "111000111002", title: "Mechanical Keyboard B", listedPrice: 150, shippingCost: 0, listingType: "fixed" },
      { itemId: "111000111003", title: "Mechanical Keyboard C", listedPrice: 180, shippingCost: 0, listingType: "fixed" },
    ],
  );
  const sub80Listing = sub80Eval.listings.find((l) => l.externalId === "111000111001");
  assert.ok(sub80Listing);
  assert.equal(sub80Listing.dealScore, 70);
  assert.equal(sub80Listing.dealTier, "strong");
  assert.equal(sub80Eval.stealCount, 0);

  // 25%+ below median (40 + 40 = 80) IS a steal
  const steal80Eval = evaluateEbayHuntListings(
    {
      query: "Mechanical Keyboard",
      includeKeywords: [],
      excludeKeywords: [],
      targetPrice: null,
      buyingFormat: "bin",
      conditionFilter: "any",
    },
    [
      { itemId: "222000222001", title: "Mechanical Keyboard Deep Drop", listedPrice: 90, shippingCost: 20, listingType: "fixed" }, // 110 landed (26.7% below 150) => 40 + 40 = 80
      { itemId: "222000222002", title: "Mechanical Keyboard B", listedPrice: 150, shippingCost: 0, listingType: "fixed" },
      { itemId: "222000222003", title: "Mechanical Keyboard C", listedPrice: 180, shippingCost: 0, listingType: "fixed" },
    ],
  );
  const steal80Listing = steal80Eval.listings.find((l) => l.externalId === "222000222001");
  assert.ok(steal80Listing);
  assert.equal(steal80Listing.dealScore, 80);
  assert.equal(steal80Listing.dealTier, "steal");
  assert.equal(steal80Eval.stealCount, 1);
});

test("a price of zero is read as no price by every parser", () => {
  const amazon = parseAmazonProductHtml(
    '<span id="productTitle">Sample Widget</span><span class="apexPriceToPay"><span class="a-offscreen">$0.00</span></span>',
  );
  assert.equal(amazon.status, "ok");
  assert.equal(amazon.listedPrice, null);

  const product = { "@type": "Product", name: "Sample Gadget", offers: { price: "0.00" } };
  assert.equal(
    parseEbayItemHtml(`<script type="application/ld+json">${JSON.stringify(product)}</script>`).listedPrice,
    null,
  );

  const camel = parseCamelHtml("<table><tr><td>Lowest Price</td><td>$0.00</td></tr></table>");
  assert.equal(camel.ok, false);
  assert.equal(camel.camelAtlPrice, null);

  const [deal] = parseRedFlagDealsRss(
    "<rss><item><title>[Shop] Sample offer $0 today</title><link>https://deals.example.com/1</link></item></rss>",
  );
  assert.equal(deal.price, null);
});

test("a 403 counts as a refusal, a server error does not", async () => {
  const answer = (status: number) => (async () => new Response("", { status })) as typeof fetch;
  assert.equal((await fetchAmazonProduct("B000000000", "CA", answer(403))).status, "throttled");
  assert.equal((await fetchEbayItem("111111111111", "CA", answer(403))).status, "throttled");
  assert.equal((await fetchAmazonProduct("B000000000", "CA", answer(500))).status, "error");
  assert.equal((await readCamelTopDropsFeed("CA", answer(403))).outcome, "blocked");
  assert.equal((await readRedFlagDealsFeed("CAD", answer(500))).outcome, "failed");
});

test("a Discord alert names an all-time low only when an outside source knows it", () => {
  const item = {
    title: "Sample Widget",
    url: "https://deals.example.com/1",
    marketplace: "amazon",
    region: "CA",
    bucket: "manual",
    currency: "CAD",
    effectivePrice: 40,
    listedPrice: 40,
    couponDiscount: 0,
    shippingCost: 0,
    dealScore: 80,
    dealTier: "steal",
    imageUrl: null,
    median90d: 50,
    camelAvg90d: null,
    camelAtlPrice: null,
    lowestObserved: 40,
    trackingDays: 12,
    priceChangeCount: 1,
  } as unknown as TrackedItem;

  const own = JSON.stringify(buildItemDealEmbed(item, "Below target"));
  assert.ok(!/all-time/i.test(own));
  assert.match(own, /Lowest seen in 12 days: CAD 40\.00/);
  assert.match(own, /Usual price \(12 days\): CAD 50\.00/);

  const outside = JSON.stringify(buildItemDealEmbed({ ...item, camelAtlPrice: 38 }, "Below target"));
  assert.match(outside, /All-time low: CAD 38\.00/);
});

test("log retention is read from the environment", () => {
  assert.equal(loadConfig({}).logRetentionDays, 365);
  assert.equal(loadConfig({ VANTAGE_LOG_RETENTION_DAYS: "0" }).logRetentionDays, 0);
  assert.equal(loadConfig({ VANTAGE_LOG_RETENTION_DAYS: "30" }).logRetentionDays, 30);
  assert.equal(loadConfig({ VANTAGE_LOG_RETENTION_DAYS: "-1" }).logRetentionDays, 365);
});
