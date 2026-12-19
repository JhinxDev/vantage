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

test("extension parsers strip duplicated titles, Opens in a new tab, loading GIFs, and parse modern eBay Watchlist DOM", () => {
  assert.equal(
    parsers.sanitizeTitle(
      "Kiprim Laser Distance Measure High Accuracy 50M...Kiprim Laser Distance Measure High Accuracy 50M Opens in a new tab",
    ),
    "Kiprim Laser Distance Measure High Accuracy 50M",
  );
  assert.equal(
    parsers.isPlaceholderImageUrl(
      "https://m.media-amazon.com/images/G/15/ui/loadIndicators/loading-large._CB485945341_.gif",
    ),
    true,
  );
  assert.equal(
    parsers.isPlaceholderImageUrl("https://m.media-amazon.com/images/I/71+JkqarEyL._AC_SL1500_.jpg"),
    false,
  );

  // Amazon cart card with nested .a-truncate-full + spinner GIF + real secondary image
  const noisyCard = {
    getAttribute(attr: string) {
      if (attr === "data-asin") return "B0CB8BH6CR";
      if (attr === "data-price") return "26.09";
      if (attr === "data-quantity") return "1";
      return null;
    },
    querySelector(sel: string) {
      if (sel === ".sc-product-title .a-truncate-full") {
        return { textContent: "Kiprim Laser Distance Measure 50M Opens in a new tab" };
      }
      if (sel.includes(".sc-product-price")) return { textContent: "$26.09" };
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "img.sc-product-image" || sel === "img") {
        return [
          {
            getAttribute: (a: string) =>
              a === "src"
                ? "https://m.media-amazon.com/images/G/15/ui/loadIndicators/loading-large.gif"
                : a === "data-a-hires"
                  ? "https://m.media-amazon.com/images/I/71+JkqarEyL._AC_SL1500_.jpg"
                  : null,
          },
        ];
      }
      return [];
    },
    textContent: "Kiprim Laser Distance Measure In Stock",
  };

  const cartRes = parsers.parseAmazonCartPage(
    {
      querySelector(sel: string) {
        return sel === "#sc-active-cart" ? { querySelectorAll: () => [noisyCard] } : null;
      },
    },
    "www.amazon.ca",
  );
  assert.equal(cartRes.cart[0].title, "Kiprim Laser Distance Measure 50M");
  assert.equal(cartRes.cart[0].imageUrl, "https://m.media-amazon.com/images/I/71+JkqarEyL._AC_SL1500_.jpg");

  // Modern eBay Watchlist DOM without legacy .m-item classes (anchor walker + skip carousel)
  const makeLink = (href: string, text: string, cardRef: Record<string, unknown>, inCarousel = false) => ({
    textContent: text,
    parentElement: cardRef,
    closest: (sel: string) => (inCarousel && sel.includes("carousel") ? {} : null),
    getAttribute: (a: string) => (a === "href" ? href : null),
  });

  const realCard: Record<string, unknown> = {
    tagName: "DIV",
    textContent: "Sony WH-1000XM5 Wireless Headphones C $299.99 Free shipping 12 bids",
    parentElement: { tagName: "MAIN" },
    querySelectorAll(sel: string) {
      if (sel === "a[href*='/itm/']") return [realLink];
      if (sel === "img") return [{ getAttribute: (a: string) => (a === "src" ? "https://i.ebayimg.com/images/g/demo/s-l500.jpg" : null) }];
      return [];
    },
    querySelector(sel: string) {
      if (sel.includes("title")) return { textContent: "Sony WH-1000XM5 Wireless Headphones" };
      if (sel.includes("price")) return { textContent: "C $299.99" };
      if (sel.includes("shipping")) return { textContent: "Free shipping" };
      return null;
    },
  };
  const realLink = makeLink("https://www.ebay.ca/itm/296123456789?itmmeta=1", "Sony WH-1000XM5", realCard);
  const promoCard: Record<string, unknown> = { tagName: "DIV", textContent: "Promo item C $19.99" };
  const promoLink = makeLink("https://www.ebay.ca/itm/111222333444", "Sponsored Carousel", promoCard, true);

  const ebayDoc = {
    body: { textContent: "Your Watchlist" },
    querySelectorAll(sel: string) {
      if (sel === "a[href*='/itm/']") return [realLink, promoLink];
      return [];
    },
    querySelector(sel: string) {
      if (sel.includes("main")) {
        return {
          querySelectorAll: () => [realLink, promoLink],
        };
      }
      return null;
    },
  };

  const ebayParsed = parsers.parseEbayWatchlistPage(ebayDoc, "www.ebay.ca");
  assert.equal(ebayParsed.region, "CA");
  assert.equal(ebayParsed.archiveMissing, true);
  assert.equal(ebayParsed.watchlist.length, 1);
  assert.equal(ebayParsed.watchlist[0].itemId, "296123456789");
  assert.equal(ebayParsed.watchlist[0].listedPrice, 299.99);
  assert.equal(ebayParsed.watchlist[0].shippingCost, 0);
  assert.equal(ebayParsed.watchlist[0].listingType, "auction");
  assert.equal(ebayParsed.watchlist[0].imageUrl, "https://i.ebayimg.com/images/g/demo/s-l500.jpg");

  // parseEbayWatchlistPage ignores "View relisted item" placeholder link when no price/image
  const relistOnlyLink = {
    textContent: "View relisted item",
    parentElement: { tagName: "DIV", textContent: "View relisted item", querySelectorAll: () => [] },
    closest: () => null,
    getAttribute: (a: string) => (a === "href" ? "https://www.ebay.ca/itm/860153405163" : null),
  };
  const relistRes = parsers.parseEbayWatchlistPage(
    {
      body: { textContent: "You are not watching any items" },
      querySelectorAll: () => [relistOnlyLink],
      querySelector: () => null,
    },
    "www.ebay.ca",
  );
  assert.equal(relistRes.watchlist.length, 0);
  assert.equal(relistRes.archiveMissing, true);

  // parseEbaySearchPage handles modern .srp-results li.s-card DOM
  const sCard = {
    className: "s-card s-card--horizontal",
    textContent: "Razer Viper V3 Pro Wireless Opens in a new window or tab Open Box C $149.99 +C $15.00 shipping",
    closest: () => null,
    querySelector(sel: string) {
      if (sel.includes("a[href")) return { getAttribute: () => "https://www.ebay.ca/itm/227634713606?_skw=razer" };
      if (sel.includes("s-card__title")) return { textContent: "Razer Viper V3 Pro Wireless Opens in a new window or tab" };
      if (sel.includes("s-card__price")) return { textContent: "C $149.99" };
      if (sel.includes("s-card__subtitle")) return { textContent: "Open Box" };
      return null;
    },
    querySelectorAll(sel: string) {
      if (sel === "img") return [{ getAttribute: (a: string) => (a === "src" ? "https://i.ebayimg.com/images/g/viper/s-l500.webp" : null) }];
      return [];
    },
  };
  const srpDoc = {
    querySelectorAll(sel: string) {
      return sel.includes("s-card") ? [sCard] : [];
    },
  };
  const searchParsed = parsers.parseEbaySearchPage(
    srpDoc,
    "https://www.ebay.ca/sch/i.html?_nkw=Razer+Viper+V3+Pro&LH_PrefLoc=1&vantage_hunt=7",
    "www.ebay.ca",
  );
  assert.equal(searchParsed.huntId, 7);
  assert.equal(searchParsed.query, "Razer Viper V3 Pro");
  assert.equal(searchParsed.listings.length, 1);
  assert.equal(searchParsed.listings[0].title, "Razer Viper V3 Pro Wireless");
  assert.equal(searchParsed.listings[0].listedPrice, 149.99);
  assert.equal(searchParsed.listings[0].shippingCost, 15);
  assert.equal(searchParsed.listings[0].conditionLabel, "Open Box");
});

test("packExtension produces a valid ZIP archive containing manifest.json", () => {
  const repoRoot = resolve(import.meta.dirname, "..");
  const res = packExtension(repoRoot);
  assert.ok(existsSync(res.outFile));
  const buf = readFileSync(res.outFile);
  assert.equal(buf.readUInt32LE(0), 0x04034b50); // Local file header signature
  assert.ok(buf.includes(Buffer.from("manifest.json", "utf8")));
});
