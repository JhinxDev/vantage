import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import test from "node:test";
import { packExtension } from "../scripts/pack-extension.mjs";

const require = createRequire(import.meta.url);
const parsers = require("../extension/lib/parsers.js");

test("extension parsers handle money, region detection, and cart/watchlist extraction", () => {
  assert.equal(parsers.parseMoney("CA$149.99"), 149.99);
  assert.equal(parsers.parseMoney("Free"), 0);
  assert.equal(parsers.regionFromHost("www.amazon.ca"), "CA");
  assert.equal(parsers.regionFromHost("www.ebay.co.uk"), "UK");

  // Minimal DOM stub for parseAmazonCartPage
  const fakeCard = {
    getAttribute(attr: string) {
      if (attr === "data-asin") return "B09JQMJHXY";
      if (attr === "data-price") return "119.99";
      if (attr === "data-quantity") return "2";
      return null;
    },
    querySelector(sel: string) {
      if (sel.includes("sc-product-title")) return { textContent: "Logitech MX Master 3S" };
      if (sel.includes("coupon")) return { textContent: "Save $15.00 with coupon" };
      if (sel.includes("img")) return { getAttribute: () => "https://example.com/mouse.jpg" };
      if (sel.includes("Prime")) return {};
      return null;
    },
    textContent: "Logitech MX Master 3S In Stock",
  };

  const fakeDoc = {
    querySelector(sel: string) {
      if (sel === "#sc-active-cart") {
        return { querySelectorAll: () => [fakeCard] };
      }
      return null;
    },
  };

  const parsed = parsers.parseAmazonCartPage(fakeDoc, "www.amazon.ca");
  assert.equal(parsed.region, "CA");
  assert.equal(parsed.syncCart, true);
  assert.equal(parsed.syncSaved, false);
  assert.equal(parsed.cart.length, 1);
  assert.equal(parsed.cart[0].asin, "B09JQMJHXY");
  assert.equal(parsed.cart[0].listedPrice, 119.99);
  assert.equal(parsed.cart[0].quantity, 2);
  assert.equal(parsed.cart[0].isPrime, true);
});

test("packExtension produces a valid ZIP archive containing manifest.json", () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const res = packExtension(repoRoot);
  assert.ok(existsSync(res.outFile));
  const buf = readFileSync(res.outFile);
  assert.equal(buf.readUInt32LE(0), 0x04034b50); // Local file header signature
  assert.ok(buf.includes(Buffer.from("manifest.json", "utf8")));
});
