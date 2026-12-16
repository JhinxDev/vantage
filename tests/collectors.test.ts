import assert from "node:assert/strict";
import test from "node:test";
import {
  parseAmazonProductHtml,
  parseAmazonUrl,
  parseCamelHtml,
} from "../src/collectors/amazon.js";
import { parseEbayItemHtml, parseEbayUrl } from "../src/collectors/ebay.js";
import {
  matchRadarRules,
  parseCamelTopDropsRss,
  parseRedFlagDealsRss,
} from "../src/collectors/radar.js";
import type { RadarRule } from "../src/types.js";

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

test("Radar RSS parsers and rule matching filter keywords, excludes, and max price", () => {
  const rfdXml = `
    <rss><channel>
      <item>
        <title>[Amazon.ca] WD Black SN850X 2TB NVMe SSD - $164.99 (35% off)</title>
        <link>https://forums.redflagdeals.com/amazon-ca-wd-black-sn850x-2tb-2711111/</link>
        <description>Score: 42</description>
      </item>
      <item>
        <title>[Newegg] Refurbished NVMe Enclosure - $29.99</title>
        <link>https://forums.redflagdeals.com/newegg-enclosure-2711112/</link>
        <description>Score: 5</description>
      </item>
    </channel></rss>
  `;
  const camelXml = `
    <rss><channel>
      <item>
        <title>Crucial T500 2TB NVMe - down 28% ($154.99) from $214.99</title>
        <link>https://ca.camelcamelcamel.com/product/B0CK2TC9JN</link>
        <description>Drop 28%</description>
      </item>
    </channel></rss>
  `;

  const candidates = [
    ...parseRedFlagDealsRss(rfdXml, "CAD"),
    ...parseCamelTopDropsRss(camelXml, "CAD"),
  ];
  assert.equal(candidates.length, 3);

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
