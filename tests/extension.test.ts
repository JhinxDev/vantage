import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { packExtension, referencedFiles } from "../scripts/pack-extension.mjs";

const require = createRequire(import.meta.url);
const parsers = require("../extension/lib/parsers.js");
const workerLib = require("../extension/lib/background-core.js");
const popupView = require("../extension/lib/popup-view.js");

const REPO_ROOT = resolve(import.meta.dirname, "..");

// ---------- A DOM just large enough to read hand-written fixtures ----------

const VOID_TAGS = new Set(["img", "input", "br", "meta", "link", "hr"]);

const decode = (text: string) =>
  text
    .replace(/&nbsp;/g, "\u00a0")
    .replace(/&#8239;/g, "\u202f")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

function splitOutsideBrackets(selector: string, separator: RegExp): string[] {
  const parts = [""];
  let depth = 0;
  for (const char of selector) {
    if (char === "[" || char === "(") depth += 1;
    if (char === "]" || char === ")") depth -= 1;
    if (depth === 0 && separator.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim()).filter(Boolean);
}

class El {
  children: El[] = [];
  nodes: Array<El | string> = [];
  parentElement: El | null = null;
  constructor(
    readonly tagName: string,
    readonly attributes: Record<string, string> = {},
  ) {}

  get textContent(): string {
    return this.nodes.map((node) => (typeof node === "string" ? node : node.textContent)).join("");
  }
  get className(): string {
    return this.attributes.class ?? "";
  }
  get value(): string {
    return this.attributes.value ?? "";
  }
  getAttribute(name: string): string | null {
    return this.attributes[name] ?? null;
  }

  private matchesCompound(compound: string): boolean {
    const tokens = compound.match(/^[a-z][\w-]*|[#.][\w-]+|\[[^\]]*\]|:not\([^)]*\)/gi) ?? [];
    assert.equal(tokens.join(""), compound, `The test DOM cannot read the selector part ${compound}`);
    return tokens.every((token) => {
      if (token.startsWith("#")) return this.attributes.id === token.slice(1);
      if (token.startsWith(".")) return this.className.split(/\s+/).includes(token.slice(1));
      if (token.startsWith(":not(")) return !this.matches(token.slice(5, -1));
      if (!token.startsWith("[")) return this.tagName.toLowerCase() === token.toLowerCase();
      const found = token.match(/^\[([\w-]+)(?:([*^$]?=)['"]?(.*?)['"]?)?\]$/);
      assert.ok(found, `The test DOM cannot read ${token}`);
      const [, name, operator, wanted] = found;
      const actual = this.attributes[name];
      if (actual === undefined) return false;
      if (!operator) return true;
      if (operator === "=") return actual === wanted;
      if (operator === "*=") return actual.includes(wanted);
      return operator === "^=" ? actual.startsWith(wanted) : actual.endsWith(wanted);
    });
  }

  private matchesPath(path: string[], index: number): boolean {
    if (!this.matchesCompound(path[index])) return false;
    if (index === 0) return true;
    if (path[index - 1] === ">") return Boolean(this.parentElement?.matchesPath(path, index - 2));
    for (let up = this.parentElement; up; up = up.parentElement) {
      if (up.matchesPath(path, index - 1)) return true;
    }
    return false;
  }

  matches(selector: string): boolean {
    return splitOutsideBrackets(selector, /,/).some((one) => {
      const path = splitOutsideBrackets(one, /\s/);
      return this.matchesPath(path, path.length - 1);
    });
  }
  closest(selector: string): El | null {
    if (this.matches(selector)) return this;
    return this.parentElement?.closest(selector) ?? null;
  }
  querySelectorAll(selector: string): El[] {
    const found: El[] = [];
    for (const child of this.children) {
      if (child.matches(selector)) found.push(child);
      found.push(...child.querySelectorAll(selector));
    }
    return found;
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function page(body: string, title = "Fixture") {
  const root = new El("html");
  let current = root;
  const tokens = `<body>${body}</body>`.match(/<!--[\s\S]*?-->|<\/[^>]+>|<[a-z][^>]*>|[^<]+/gi) ?? [];
  for (const token of tokens) {
    if (token.startsWith("<!--")) continue;
    if (token.startsWith("</")) {
      current = current.parentElement ?? root;
    } else if (token.startsWith("<")) {
      const [, tag, rest] = token.match(/^<([a-z][\w-]*)([\s\S]*?)\/?>$/i)!;
      const attributes: Record<string, string> = {};
      for (const found of rest.matchAll(/([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g)) {
        attributes[found[1]] = decode(found[2] ?? found[3] ?? found[4] ?? "");
      }
      const element = new El(tag.toUpperCase(), attributes);
      element.parentElement = current;
      current.children.push(element);
      current.nodes.push(element);
      if (!VOID_TAGS.has(tag.toLowerCase())) current = element;
    } else {
      current.nodes.push(decode(token));
    }
  }
  return {
    title,
    body: root.querySelector("body"),
    querySelector: (selector: string) => root.querySelector(selector),
    querySelectorAll: (selector: string) => root.querySelectorAll(selector),
  };
}

// ---------- Hand-written Amazon fixtures with made-up products ----------

interface RowOptions {
  title?: string;
  price?: string | null;
  shown?: string;
  quantity?: number;
  extra?: string;
  attributes?: string;
}

function row(asin: string, options: RowOptions = {}) {
  const { title = `Northwind Kettle ${asin}`, price = "19.99", quantity = 1, extra = "", attributes = "" } = options;
  const shown = options.shown ?? (price ? `$${price}` : "");
  return `<div class="a-row sc-list-item" data-asin="${asin}" data-itemid="C${asin}"
    ${price === null ? "" : `data-price="${price}"`} data-quantity="${quantity}" ${attributes}>
    <img class="sc-product-image" src="https://img.example.com/${asin}.jpg" alt="">
    <span class="sc-product-title"><span class="a-truncate-full">${title}</span></span>
    ${shown ? `<span class="a-price sc-product-price"><span class="a-offscreen">${shown}</span></span>` : ""}
    ${extra}
  </div>`;
}

interface CartOptions {
  subtotal?: string;
  cart?: string;
  savedHeading?: string;
  saved?: string;
  header?: string;
  greeting?: string;
  cartCount?: number;
}

function cartPage(options: CartOptions) {
  return page(`
    <header>
      <span id="nav-link-accountList-nav-line-1">${options.greeting ?? "Hello, Sam"}</span>
      ${options.cartCount === undefined ? "" : `<span id="nav-cart-count">${options.cartCount}</span>`}
    </header>
    ${options.header ?? ""}
    ${options.cart === undefined ? "" : `<div id="sc-active-cart"><form>${options.cart}</form></div>`}
    ${options.subtotal === undefined ? "" : `<span id="sc-subtotal-label-activecart">${options.subtotal}</span>`}
    ${
      options.saved === undefined
        ? ""
        : `<div id="sc-saved-cart"><h2>${options.savedHeading ?? ""}</h2>${options.saved}</div>`
    }`);
}

const readCart = (options: CartOptions, host = "www.amazon.ca") => parsers.parseAmazonCartPage(cartPage(options), host);

const LANGUAGES = [
  {
    host: "www.amazon.ca",
    subtotal: (n: number) => `Subtotal (${n} items):`,
    saved: (n: number) => `Saved for later (${n} items)`,
    empty: "Your Amazon.ca cart is empty",
  },
  {
    host: "www.amazon.ca",
    subtotal: (n: number) => `Sous-total (${n} articles)&nbsp;:`,
    saved: (n: number) => `Enregistrés pour plus tard (${n} articles)`,
    empty: "Votre panier Amazon.ca est vide",
  },
  {
    host: "www.amazon.com",
    subtotal: (n: number) => `Subtotal (${n} items):`,
    saved: (n: number) => `Saved for later (${n} items)`,
    empty: "Your Amazon Cart is empty",
  },
  {
    host: "www.amazon.co.uk",
    subtotal: (n: number) => `Subtotal (${n} items):`,
    saved: (n: number) => `Saved for later (${n} items)`,
    empty: "Your Amazon Basket is empty",
  },
  {
    host: "www.amazon.de",
    subtotal: (n: number) => `Summe (${n} Artikel):`,
    saved: (n: number) => `Später kaufen (${n} Artikel)`,
    empty: "Dein Amazon Einkaufswagen ist leer",
  },
  {
    host: "www.amazon.fr",
    subtotal: (n: number) => `Sous-total (${n} articles) :`,
    saved: (n: number) => `Mis de côté (${n} articles)`,
    empty: "Votre panier Amazon est vide",
  },
];

// ---------- Money and coupons ----------

test("a price of zero, free or unreadable is unknown, while shipping may be zero", () => {
  for (const nothing of ["$0.00", "0", 0, "Free", "FREE", "gratuit", "", null, "See price in cart", "-"]) {
    assert.equal(parsers.parsePrice(nothing), null, `${nothing} is not a price`);
  }
  assert.equal(parsers.parseMoney("Free shipping"), 0);
  assert.equal(parsers.parseMoney("$0.00"), 0);
  assert.equal(parsers.parsePrice("CDN$ 1,299.00"), 1299);
  assert.equal(parsers.parsePrice("1299.5"), 1299.5);
  assert.equal(parsers.parsePrice("£12.05"), 12.05);
  assert.equal(parsers.parsePrice("12,50 €"), 12.5);
  assert.equal(parsers.parsePrice("1.234,56 €"), 1234.56);
  assert.equal(parsers.parsePrice("1\u202f234,56 €"), 1234.56);
  assert.equal(parsers.parsePrice("EUR 1.234"), 1234);
});

test("coupon text counts only when it names an amount or a percentage", () => {
  assert.equal(parsers.couponFromText("Save 5% with coupon"), "Save 5% with coupon");
  assert.equal(parsers.couponFromText(" Save $2.00  with coupon "), "Save $2.00 with coupon");
  assert.equal(parsers.couponFromText("5 € Rabattgutschein"), "5 € Rabattgutschein");
  assert.equal(parsers.couponFromText("Économisez 10 % avec ce coupon"), "Économisez 10 % avec ce coupon");
  for (const not of ["Clip this coupon", "Coupon applied", "In Stock", "Save with Subscribe & Save 5%", "Coffee 3 pack"]) {
    assert.equal(parsers.couponFromText(not), null, not);
  }
});

// ---------- Reading the cart ----------

test("the cart falls through to the visible price when data-price is missing or zero", () => {
  const parsed = readCart({
    subtotal: "Subtotal (4 items):",
    cart:
      row("B000TEST01", { price: "0", shown: "$24.50" }) +
      row("B000TEST02", { price: null, shown: "$7.25" }) +
      row("B000TEST03", { price: "0.00", shown: "" }) +
      row("B000TEST04", {
        price: null,
        shown: "",
        extra: `<span class="a-price" data-a-strike="true"><span class="a-offscreen">$99.00</span></span>
          <span class="a-price"><span class="a-offscreen">$49.00</span></span>`,
      }),
  });
  assert.deepEqual(
    parsed.cart.map((item: { listedPrice: number | null }) => item.listedPrice),
    [24.5, 7.25, null, 49],
  );
  assert.equal(parsed.complete.cart, true);
});

test("the cart keeps a coupon that names a value and drops one that does not", () => {
  const parsed = readCart({
    subtotal: "Subtotal (2 items):",
    cart:
      row("B000TEST01", { extra: `<span class="sc-coupon-badge">Save 10% with coupon</span>` }) +
      row("B000TEST02", { extra: `<span class="a-color-success">In Stock</span><div class="coupon">Clip coupon</div>` }),
  });
  assert.equal(parsed.cart[0].couponText, "Save 10% with coupon");
  assert.equal(parsed.cart[1].couponText, null);
});

for (const language of LANGUAGES) {
  const label = `${language.host} "${language.saved(2)}"`;

  test(`lists are complete only when Amazon's own counts agree: ${label}`, () => {
    const cart = row("B000TEST01", { quantity: 2 }) + row("B000TEST02");
    const saved = row("B000TEST03") + row("B000TEST04");

    const full = readCart(
      { subtotal: language.subtotal(3), cart, savedHeading: language.saved(2), saved },
      language.host,
    );
    assert.deepEqual(full.complete, { cart: true, saved: true });
    assert.equal(full.cart.length, 2);
    assert.equal(full.savedForLater.length, 2);

    const partial = readCart(
      { subtotal: language.subtotal(4), cart, savedHeading: language.saved(12), saved },
      language.host,
    );
    assert.deepEqual(partial.complete, { cart: false, saved: false });
    assert.equal(partial.savedForLater.length, 2, "what is there is still sent");
    assert.deepEqual(partial.seen, { saved: 2, savedTotal: 12 });

    const unknown = readCart({ cart, savedHeading: "?", saved }, language.host);
    assert.deepEqual(unknown.complete, { cart: false, saved: false }, "unknown means incomplete");
  });

  test(`a positively empty cart is complete: ${label}`, () => {
    const empty = readCart(
      {
        header: `<div class="sc-cart-header"><h2>${language.empty}</h2></div>`,
        cart: "",
        savedHeading: language.saved(0),
        saved: "",
      },
      language.host,
    );
    assert.deepEqual(empty.complete, { cart: true, saved: true });
    assert.equal(empty.syncCart, true);
    assert.equal(empty.syncSaved, true);
    assert.equal(empty.cart.length, 0);
  });
}

test("an unloaded or hidden empty state never counts as an empty cart", () => {
  for (const options of [
    { cart: "" },
    { cart: "", header: `<div class="aok-hidden"><div class="sc-your-amazon-cart-is-empty">Your Amazon Cart is empty</div></div>` },
    { header: "<p>Your recently viewed items are empty</p>" },
  ]) {
    const parsed = readCart(options);
    assert.equal(parsed.complete.cart, false);
    assert.equal(parsed.syncCart, false, "nothing is said about the cart");
  }
});

test("a row that cannot be read keeps the cart incomplete", () => {
  const parsed = readCart({
    subtotal: "Subtotal (1 item):",
    cart: row("B000TEST01") + row("B000TEST02", { title: "" }),
  });
  assert.equal(parsed.cart.length, 1);
  assert.equal(parsed.complete.cart, false);
});

test("removed rows and carousels are not cart items", () => {
  const parsed = readCart({
    subtotal: "Subtotal (1 item):",
    cart:
      row("B000TEST01") +
      row("B000TEST02", { attributes: `data-removed="true"` }) +
      `<div class="a-carousel"><div data-asin="B000TEST09"><a href="/dp/B000TEST09">Contoso Hub</a></div></div>`,
  });
  assert.deepEqual(
    parsed.cart.map((item: { asin: string }) => item.asin),
    ["B000TEST01"],
  );
  assert.equal(parsed.complete.cart, true);
});

test("an unticked row is complete only when the header's cart count agrees too", () => {
  const cart = row("B000TEST01") + row("B000TEST02", { attributes: `data-isselected="0"` });
  assert.equal(readCart({ subtotal: "Subtotal (1 item):", cart }).complete.cart, false);
  assert.equal(readCart({ subtotal: "Subtotal (1 item):", cart, cartCount: 5 }).complete.cart, false);
  assert.equal(readCart({ subtotal: "Subtotal (1 item):", cart, cartCount: 2 }).complete.cart, true);
});

test("a signed-out cart is never complete, so it cannot archive anything", () => {
  const parsed = readCart({
    greeting: "Hello, sign in",
    header: `<div class="sc-your-amazon-cart-is-empty"><h2>Your Amazon Cart is empty</h2>
      <a href="/ap/signin?x=1">Sign in to your account</a></div>`,
    cart: "",
  });
  assert.equal(parsed.signedOut, true);
  assert.deepEqual(parsed.complete, { cart: false, saved: false });
  assert.equal(parsed.syncCart, false);
  assert.equal(parsers.cartSettled(parsed, 0), true, "there is nothing to wait for");
});

test("sign-in pages and robot checks are recognised, ordinary carts are not", () => {
  const block = (body: string, url = "https://www.amazon.ca/gp/cart/view.html", title = "Cart") =>
    parsers.detectAmazonBlock(page(body, title), url);
  assert.equal(block(`<form name="signIn"></form>`), "signin");
  assert.equal(block("", "https://www.amazon.ca/ap/signin?return=cart"), "signin");
  assert.equal(block(`<form action="/errors/validateCaptcha"><input id="captchacharacters"></form>`), "robot_check");
  assert.equal(block("<p>Enter the characters you see below</p>"), "robot_check");
  assert.equal(block("<p></p>", undefined, "Robot Check"), "robot_check");
  assert.equal(block(`<div id="sc-active-cart">${row("B000TEST01")}</div>`), null);
});

test("waiting stops when both lists are complete, and the signature follows items, quantities and prices", () => {
  const options = { subtotal: "Subtotal (1 item):", cart: row("B000TEST01"), savedHeading: "Saved for later (2 items)" };
  const partial = readCart({ ...options, saved: row("B000TEST02") });
  const full = readCart({ ...options, saved: row("B000TEST02") + row("B000TEST03") });
  assert.equal(parsers.cartSettled(partial, 7000), false);
  assert.equal(parsers.cartSettled(full, 0), true);
  const noSavedList = readCart({ subtotal: "Subtotal (1 item):", cart: row("B000TEST01") });
  assert.equal(parsers.cartSettled(noSavedList, 500), false);
  assert.equal(parsers.cartSettled(noSavedList, 3000), true);

  const signature = (price: string, quantity: number) =>
    parsers.cartSignature(readCart({ subtotal: `Subtotal (${quantity} items):`, cart: row("B000TEST01", { price, quantity }) }));
  assert.equal(signature("19.99", 1), signature("19.99", 1));
  assert.notEqual(signature("19.99", 1), signature("18.99", 1));
  assert.notEqual(signature("19.99", 1), signature("19.99", 2));
  assert.notEqual(parsers.cartSignature(partial), parsers.cartSignature(full));
});

test("amazon.fr stays amazon.fr", () => {
  const parsed = readCart({ subtotal: "Sous-total (1 article)", cart: row("B000TEST01", { shown: "12,50 €" }) }, "www.amazon.fr");
  assert.equal(parsed.region, "FR");
  assert.equal(parsed.cart[0].url, "https://www.amazon.fr/dp/B000TEST01");
  assert.equal(parsed.cart[0].currency, "EUR");
  assert.equal(parsers.amazonCartUrl("FR"), "https://www.amazon.fr/gp/cart/view.html");
  assert.equal(parsers.amazonCartUrl("XX"), null);
});

test("product pages ignore the crossed-out price and never report zero", () => {
  const product = (price: string) =>
    parsers.parseAmazonProductPage(
      page(`<span id="productTitle"> Acme Desk Lamp </span>
        <div id="corePriceDisplay_desktop_feature_div">
          <span class="a-price" data-a-strike="true"><span class="a-offscreen">$80.00</span></span>
          <span class="a-price priceToPay"><span class="a-offscreen">${price}</span></span>
        </div>
        <span class="couponLabelText">Apply 10% coupon</span>`),
      "https://www.amazon.de/Acme-Lamp/dp/B000TEST07?th=1",
      "www.amazon.de",
    );
  assert.equal(product("$45.00").listedPrice, 45);
  assert.equal(product("$45.00").couponText, "Apply 10% coupon");
  assert.equal(product("$45.00").url, "https://www.amazon.de/dp/B000TEST07");
  assert.equal(product("$0.00").listedPrice, null);
});

test("page kinds cover the five marketplaces", () => {
  const kind = (url: string) => parsers.pageKind(url).kind;
  assert.equal(kind("https://www.amazon.fr/gp/cart/view.html"), "amazon_cart");
  assert.equal(kind("https://www.amazon.ca/-/fr/cart"), "amazon_cart");
  assert.equal(kind("https://www.amazon.co.uk/Acme-Lamp/dp/B000TEST07"), "amazon_product");
  assert.equal(kind("https://www.amazon.de/gp/product/B000TEST07"), "amazon_product");
  assert.equal(kind("https://www.amazon.com/cart-accessories/b"), "other");
  assert.equal(kind("https://www.ebay.fr/mye/myebay/watchlist"), "ebay_watchlist");
  assert.equal(kind("https://www.ebay.ca/sch/i.html?_nkw=watchlist"), "ebay_search");
  assert.equal(kind("https://www.ebay.de/itm/296000000001"), "ebay_item");
  assert.equal(kind("https://deals.example.com/cart"), "other");
  assert.equal(kind(undefined as unknown as string), "other");
});

// ---------- eBay ----------

const watchRow = (id: string, name: string, extra = "") =>
  `<div class="m-item" data-itemid="${id}"><a href="/itm/${id}"><h3 class="item-title">${name}</h3></a>
    <span class="item-price">C $15.00</span>${extra}</div>`;

test("the eBay watchlist archives only when the page shows all of it", () => {
  const rows = watchRow("296000000001", "Fabrikam Water Bottle") + watchRow("296000000002", "Contoso USB Hub");
  const read = (extra: string, body = rows) =>
    parsers.parseEbayWatchlistPage(page(`<main>${extra}${body}</main>`), "www.ebay.ca");

  assert.equal(read(`<h2>All (2)</h2>`).archiveMissing, true);
  assert.equal(read("").archiveMissing, false, "no total from eBay means unknown");
  assert.equal(read(`<h2>All (40)</h2>`).archiveMissing, false);
  assert.equal(
    read(`<h2>All (2)</h2><nav class="pagination"><ul><li>1</li><li>2</li></ul></nav>`).archiveMissing,
    false,
  );
  assert.equal(read("<p>You are not watching any items</p>", "").archiveMissing, true);
  assert.equal(read("<p>Loading</p>", "").archiveMissing, false);
});

test("eBay sales counts do not mark a listing out of stock", () => {
  const read = (extra: string) =>
    parsers.parseEbayWatchlistPage(page(`<main>${watchRow("296000000001", "Fabrikam Bottle Sold As Is", extra)}</main>`), "www.ebay.ca")
      .watchlist[0];
  assert.equal(read("<span>37 sold</span><span>Sold by someshop</span>").inStock, true);
  assert.equal(read("<span>This listing has ended</span>").inStock, false);
  assert.equal(read("<span>This item sold on Monday</span>").inStock, false);
});

test("ebay.fr listings are read in euros with French shipping text", () => {
  const parsed = parsers.parseEbaySearchPage(
    page(`<ul class="srp-results"><li class="s-item">
      <a href="https://www.ebay.fr/itm/296000000003"><div class="s-item__title">Bouilloire Northwind</div></a>
      <span class="s-item__price">1&#8239;234,50 EUR</span><span class="s-item__shipping">Livraison gratuite</span>
    </li></ul>`),
    "https://www.ebay.fr/sch/i.html?_nkw=bouilloire&vantage_compare=4",
    "www.ebay.fr",
  );
  assert.equal(parsed.region, "FR");
  assert.equal(parsed.compareItemId, 4);
  assert.equal(parsed.listings[0].listedPrice, 1234.5);
  assert.equal(parsed.listings[0].shippingCost, 0);
  assert.equal(parsed.listings[0].url, "https://www.ebay.fr/itm/296000000003");
});

test("an empty results page is told apart from a page that is not results", () => {
  const read = (body: string) =>
    parsers.parseEbaySearchPage(page(body), "https://www.ebay.ca/sch/i.html?_nkw=x&vantage_compare=4", "www.ebay.ca");
  assert.equal(read(`<div class="srp-controls">0 results</div>`).resultsPage, true);
  assert.equal(read("<h1>Something else</h1>").resultsPage, false);
  assert.equal(parsers.detectEbayBlock(page("", "Pardon Our Interruption..."), "https://www.ebay.ca/sch/i.html"), "robot_check");
  assert.equal(parsers.detectEbayBlock(page(""), "https://www.ebay.ca/splashui/challenge?ap=1"), "robot_check");
  assert.equal(parsers.detectEbayBlock(page("<p>x</p>"), "https://www.ebay.ca/sch/i.html"), null);
});

test("extension parsers strip duplicated titles, Opens in a new tab, loading GIFs, and parse modern eBay Watchlist DOM", () => {
  assert.equal(
    parsers.sanitizeTitle(
      "Northwind Laser Distance Measure High Accuracy 50M...Northwind Laser Distance Measure High Accuracy 50M Opens in a new tab",
    ),
    "Northwind Laser Distance Measure High Accuracy 50M",
  );
  assert.equal(
    parsers.isPlaceholderImageUrl("https://img.example.com/ui/loadIndicators/loading-large.gif"),
    true,
  );
  assert.equal(parsers.isPlaceholderImageUrl("https://img.example.com/I/71abc._AC_SL1500_.jpg"), false);

  // Modern eBay Watchlist DOM without legacy .m-item classes (anchor walker + skip carousel)
  const parsed = parsers.parseEbayWatchlistPage(
    page(`<main>
      <div><a href="https://www.ebay.ca/itm/296123456789?itmmeta=1"><h3>Contoso Headphones</h3></a>
        <span>C $299.99</span><span>Free shipping</span><span>12 bids</span>
        <img src="https://img.example.com/s-l500.jpg"></div>
      <div class="carousel"><a href="https://www.ebay.ca/itm/111222333444">Sponsored</a><span>C $19.99</span></div>
    </main>`),
    "www.ebay.ca",
  );
  assert.equal(parsed.watchlist.length, 1);
  assert.equal(parsed.watchlist[0].itemId, "296123456789");
  assert.equal(parsed.watchlist[0].listedPrice, 299.99);
  assert.equal(parsed.watchlist[0].shippingCost, 0);
  assert.equal(parsed.watchlist[0].listingType, "auction");
  assert.equal(parsed.watchlist[0].imageUrl, "https://img.example.com/s-l500.jpg");

  const relist = parsers.parseEbayWatchlistPage(
    page(`<p>You are not watching any items</p><div><a href="/itm/860153405163">View relisted item</a></div>`),
    "www.ebay.ca",
  );
  assert.equal(relist.watchlist.length, 0);
  assert.equal(relist.archiveMissing, true);
});

// ---------- The service worker, with a fake chrome and a fake server ----------

type Answer = [number, unknown] | "offline" | "hang";
type Store = Record<string, any>;

const SERVER = "https://deals.example.com";
const CONFIG = { serverUrl: SERVER, apiToken: "test-token" };
const CHECK = { name: workerLib.CHECK_ALARM };

function fakeServer(overrides: Record<string, () => Answer> = {}) {
  const calls: Array<{ key: string; url: string; headers: Record<string, string>; body: any }> = [];
  const routes: Record<string, () => Answer> = {
    "GET /api/health": () => [200, { status: "ok", name: "vantage", version: "0.6.0" }],
    "GET /api/sync/verify": () => [200, { ok: true, version: "0.6.0" }],
    "POST /api/sync/amazon": () => [200, { ok: true, added: 1, updated: 0, archived: 0 }],
    "POST /api/sync/ebay": () => [200, { ok: true, added: 0, updated: 1, archived: 0 }],
    "GET /api/compare/queue": () => [200, { queue: [] }],
    ...overrides,
  };
  const fetch = async (url: string, init: any) => {
    const path = new URL(url).pathname.replace(/\/compare\/\d+\//, "/compare/:id/");
    const key = `${init.method} ${path}`;
    calls.push({ key, url, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined });
    const answer = routes[key]?.() ?? [404, { error: "API route not found" }];
    if (answer === "offline") throw new TypeError("fetch failed");
    if (answer === "hang") {
      return new Promise<Response>((_, reject) =>
        init.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))),
      );
    }
    return new Response(JSON.stringify(answer[1]), { status: answer[0] });
  };
  const count = (key: string) => calls.filter((call) => call.key === key).length;
  return { fetch, calls, count };
}

interface SetupOptions {
  local?: Store;
  session?: Store;
  routes?: Record<string, () => Answer>;
  limits?: Record<string, number>;
  openTabs?: number[];
}

function setup(options: SetupOptions = {}) {
  const local: Store = { ...CONFIG, ...options.local };
  const session: Store = { ...options.session };
  const area = (store: Store) => ({
    async get(keys: string[]) {
      return Object.fromEntries(keys.filter((key) => key in store).map((key) => [key, structuredClone(store[key])]));
    },
    async set(values: Store) {
      Object.assign(store, structuredClone(values));
    },
    async remove(keys: string | string[]) {
      for (const key of [keys].flat()) delete store[key];
    },
  });
  const tabs = new Map<number, Store>((options.openTabs ?? []).map((id) => [id, { id }]));
  const opened: Store[] = [];
  const closed: number[] = [];
  const alarms = new Map<string, unknown>();
  const browser = {
    idleState: "active",
    onNavigate: (_tabId: number, _url: string) => {},
  };
  let nextTab = 100;
  const chrome = {
    storage: { local: area(local), session: area(session) },
    runtime: { getManifest: () => ({ version: "0.6.0" }), getPlatformInfo: async () => ({}) },
    tabs: {
      async create(properties: Store) {
        const tab = { id: nextTab++, muted: false, ...properties };
        tabs.set(tab.id, tab);
        opened.push(tab);
        return tab;
      },
      async update(id: number, properties: Store) {
        const tab = tabs.get(id);
        if (!tab) throw new Error("No tab");
        Object.assign(tab, properties);
        if (properties.url) setImmediate(() => browser.onNavigate(id, properties.url));
        return tab;
      },
      async remove(id: number) {
        if (!tabs.delete(id)) throw new Error("No tab");
        closed.push(id);
      },
    },
    alarms: {
      create: async (name: string, info: unknown) => void alarms.set(name, info),
      get: async (name: string) => alarms.get(name),
      clear: async (name: string) => alarms.delete(name),
    },
    idle: { queryState: async () => browser.idleState },
    permissions: { contains: async () => true },
  };
  const server = fakeServer(options.routes);
  const worker = workerLib.createWorker({
    chrome,
    fetch: server.fetch,
    limits: { retryMs: 1, compareGapMs: 1, ...options.limits },
  });
  const replies: unknown[] = [];
  const send = (message: Store, tabId?: number) =>
    new Promise<any>((resolveReply) => {
      const keptOpen = worker.onMessage(message, tabId === undefined ? {} : { tab: { id: tabId } }, (reply: unknown) => {
        replies.push(reply);
        resolveReply(reply);
      });
      assert.equal(keptOpen, true);
    });
  return { local, session, tabs, opened, closed, alarms, browser, chrome, server, worker, send, replies };
}

const settle = () => new Promise((done) => setTimeout(done, 30));

function cartMessage(price = 19.99, force = false) {
  return {
    type: "SYNC_AMAZON",
    force,
    payload: {
      region: "CA",
      syncCart: true,
      syncSaved: false,
      cart: [{ asin: "B000TEST01", quantity: 1, listedPrice: price, title: "Northwind Kettle" }],
      savedForLater: [],
      complete: { cart: true, saved: false },
      seen: { saved: 0, savedTotal: null },
    },
  };
}

test("a sync sends the extension version on every call and says what is complete", async () => {
  const t = setup();
  const reply = await t.send(cartMessage());
  assert.equal(reply.ok, true);
  assert.equal(reply.summary.prices, 1);
  assert.equal(t.server.calls.length, 3);
  for (const call of t.server.calls) assert.equal(call.headers["x-vantage-extension"], "0.6.0", call.key);
  const sent = t.server.calls.at(-1)!;
  assert.deepEqual(sent.body.complete, { cart: true, saved: false });
  assert.equal(sent.headers.authorization, "Bearer test-token");
  assert.equal(t.local.lastSync.kind, "cart");
  assert.ok(t.local.lastCartSyncAt > 0);
});

test("a failed request answers with a sentence, retrying only what may pass", async () => {
  const cases: Array<[Answer, number, RegExp]> = [
    ["offline", 2, /Could not reach your Vantage server/],
    [[503, {}], 2, /had a problem/],
    [[502, {}], 2, /had a problem/],
    [[500, { error: "boom" }], 1, /had a problem/],
    [[401, {}], 1, /refused the token/],
    [[400, { error: "Cart is not a list" }], 1, /did not accept it: Cart is not a list/],
    [[404, { error: "API route not found" }], 1, /Update Vantage to 0\.6\.0/],
  ];
  for (const [answer, attempts, sentence] of cases) {
    const t = setup({ routes: { "POST /api/sync/amazon": () => answer } });
    const reply = await t.send(cartMessage());
    assert.equal(reply.ok, false);
    assert.match(reply.error, sentence);
    assert.equal(t.server.count("POST /api/sync/amazon"), attempts, JSON.stringify(answer));
    assert.equal(t.local.lastSyncError.error, reply.error);
  }
});

test("a request that never answers is given up after the time limit", async () => {
  assert.equal(workerLib.LIMITS.requestMs, 20_000);
  const t = setup({ routes: { "POST /api/sync/amazon": () => "hang" }, limits: { requestMs: 40 } });
  const reply = await t.send(cartMessage());
  assert.match(reply.error, /did not answer within/);
  assert.equal(t.server.count("POST /api/sync/amazon"), 2);
});

test("every message is answered exactly once and unknown ones are left alone", async () => {
  const t = setup({ routes: { "GET /api/health": () => "offline" } });
  assert.equal(t.worker.onMessage({ type: "SOMETHING_ELSE" }, {}, () => assert.fail("answered")), false);
  assert.equal(t.worker.onMessage(null, {}, () => assert.fail("answered")), false);
  t.chrome.storage.local.set = async () => {
    throw new Error("storage is broken");
  };
  const reply = await t.send(cartMessage());
  assert.equal(reply.ok, false);
  assert.match(reply.error, /Something went wrong in the extension/);
  await settle();
  assert.equal(t.replies.length, 1);
});

test("the two minute limit starts only after a successful sync and lets changes through", async () => {
  let fail = true;
  const t = setup({
    routes: { "POST /api/sync/amazon": () => (fail ? [500, {}] : [200, { ok: true }]) },
  });
  assert.equal((await t.send(cartMessage())).ok, false);
  assert.equal(t.session.autoSync, undefined, "a failure starts no limit");
  fail = false;
  assert.equal((await t.send(cartMessage())).summary.prices, 1);
  assert.equal(t.server.count("POST /api/sync/amazon"), 2);

  assert.equal((await t.send(cartMessage())).skipped, true);
  assert.equal(t.server.count("POST /api/sync/amazon"), 2);
  await t.send(cartMessage(17.5));
  assert.equal(t.server.count("POST /api/sync/amazon"), 3, "a changed price is sent at once");
  await t.send(cartMessage(17.5, true));
  assert.equal(t.server.count("POST /api/sync/amazon"), 4, "a sync asked for by hand is sent");
  assert.ok((t.session as Store).autoSync["amazon:CA"].at > 0, "kept in session storage, so a restart keeps it");
});

test("nothing is sent to a server older than 0.6.0", async () => {
  const t = setup({ routes: { "GET /api/health": () => [200, { status: "ok", name: "vantage", version: "0.5.2" }] } });
  const reply = await t.send(cartMessage());
  assert.equal(reply.ok, false);
  assert.match(reply.error, /0\.5\.2.*Update it to 0\.6\.0/);
  assert.equal(t.server.count("POST /api/sync/amazon"), 0);
  assert.equal(t.session.server.state, "old_server");
});

test("the connection check names each state", async () => {
  const states: Array<[SetupOptions, string]> = [
    [{}, "connected"],
    [{ local: { apiToken: "" } }, "not_setup"],
    [{ routes: { "GET /api/health": () => "offline" } }, "unreachable"],
    [{ routes: { "GET /api/health": () => [200, { hello: "router page" }] } }, "unreachable"],
    [{ routes: { "GET /api/health": () => [503, { status: "error", name: "vantage" }] } }, "server_problem"],
    [{ routes: { "GET /api/sync/verify": () => [401, { ok: false }] } }, "token_refused"],
  ];
  for (const [options, state] of states) {
    const reply = await setup(options).send({ type: "CHECK_SERVER" });
    assert.equal(reply.server.state, state);
  }
});

test("a comparison or cart check cut off by a restart is closed, not left running", async () => {
  const t = setup({
    local: { compare: { running: true, completed: 2, total: 5 } },
    session: { compareRun: { tabId: 7 }, cartCheck: { running: true, tabId: 8, startedAt: Date.now() - 9000 } },
    openTabs: [7, 8, 9],
  });
  await t.worker.ready;
  assert.deepEqual(t.closed.sort(), [7, 8]);
  assert.equal(t.local.compare.running, false);
  assert.match(t.local.compare.message, /after 2 of 5/);
  assert.equal(t.session.cartCheck.running, false);
  assert.equal(t.session.compareRun, undefined);
  assert.equal(t.local.lastCheck.ok, false);
  assert.match(t.local.lastCheck.error, /cut off/);
});

test("after a browser restart no tab is closed on the strength of an old id", async () => {
  const t = setup({ local: { compare: { running: true, completed: 1, total: 3 } }, openTabs: [7] });
  await t.worker.ready;
  assert.deepEqual(t.closed, []);
  assert.equal(t.local.compare.running, false);
});

test("the check alarm exists only while the setting is on", async () => {
  const t = setup();
  await t.worker.ready;
  assert.equal(t.alarms.size, 0);
  await t.send({ type: "SAVE_SETTINGS", settings: { cartCheckHours: 12 } });
  assert.ok(t.alarms.has(workerLib.CHECK_ALARM));
  await t.send({ type: "SAVE_SETTINGS", settings: { cartCheckHours: 0 } });
  assert.equal(t.alarms.size, 0);
  assert.equal((await t.send({ type: "SAVE_SETTINGS", settings: { cartCheckHours: 1 } })).settings.cartCheckHours, 0);
});

test("two settings changed in a row are both kept", async () => {
  const t = setup();
  await Promise.all([
    t.send({ type: "SAVE_SETTINGS", settings: { cartCheckHours: 6 } }),
    t.send({ type: "SAVE_SETTINGS", settings: { compareWithEbay: true } }),
  ]);
  assert.equal(t.local.settings.cartCheckHours, 6);
  assert.equal(t.local.settings.compareWithEbay, true);
});

const ON = { settings: { cartCheckHours: 6 }, lastCartRegion: "CA" };

// The background tab's content script, as the worker sees it.
function cartTabSyncs(t: ReturnType<typeof setup>) {
  t.browser.onNavigate = async (tabId, url) => {
    if (!url.includes("amazon")) return;
    const hello = await t.send({ type: "PAGE_SEEN", region: "CA", signedOut: false }, tabId);
    assert.equal(hello.background, true);
    await t.send(cartMessage(19.99, true), tabId);
  };
}

test("a due check opens one muted inactive tab, syncs and closes it", async () => {
  const t = setup({ local: { ...ON, lastCartSyncAt: Date.now() - 7 * 3_600_000 } });
  cartTabSyncs(t);
  await t.worker.onAlarm(CHECK);
  assert.equal(t.opened.length, 1);
  assert.equal(t.opened[0].active, false);
  assert.equal(t.opened[0].muted, true);
  assert.equal(t.opened[0].url, "https://www.amazon.ca/gp/cart/view.html");
  assert.deepEqual(t.closed, [t.opened[0].id]);
  assert.equal(t.server.count("POST /api/sync/amazon"), 1);
  assert.equal(t.local.lastCheck.ok, true);
  assert.equal(t.local.lastSync.background, true);
  assert.equal(t.session.cartCheck.running, false);
  assert.equal(t.server.count("GET /api/compare/queue"), 0, "comparing is a separate setting");
});

test("a background check is skipped when off, locked, recent, blocked or during a comparison", async () => {
  const skips: Array<[string, SetupOptions, string?]> = [
    ["off", { local: { lastCartRegion: "CA" } }],
    ["locked", { local: ON }, "locked"],
    ["recent", { local: { ...ON, lastCartSyncAt: Date.now() - 3_600_000 } }],
    ["recent", { local: { ...ON, lastCheck: { openedAt: Date.now() - 3_600_000, ok: false } } }],
    ["blocked", { local: { ...ON, checkBlocked: { reason: "signin" } } }],
    ["server", { local: ON, routes: { "GET /api/health": () => "offline" } }],
    ["marketplace", { local: { settings: { cartCheckHours: 6 } } }],
  ];
  for (const [why, options, idle] of skips) {
    const t = setup(options);
    if (idle) t.browser.idleState = idle;
    const result = await t.worker.onAlarm(CHECK);
    assert.equal(result.skipped, why);
    assert.equal(t.opened.length, 0, why);
  }

  const t = setup({ local: ON, routes: { "GET /api/compare/queue": () => [200, { queue: [ebayEntry(1)] }] } });
  await t.send({ type: "START_COMPARE" });
  await settle();
  const result = await t.worker.onAlarm(CHECK);
  assert.equal(result.skipped, "compare");
  assert.equal(t.opened.length, 1, "only the comparison's tab");
  await t.send({ type: "STOP_COMPARE" });
});

test("the marketplace comes from the last cart page, else the server, else the popup", async () => {
  const opens = async (local: Store, routes?: Record<string, () => Answer>) => {
    const t = setup({ local, routes, limits: { checkMs: 20 } });
    await t.worker.onAlarm(CHECK);
    return t.opened[0]?.url;
  };
  const on = { cartCheckHours: 6, marketplace: "FR" };
  assert.match(await opens({ settings: on, lastCartRegion: "UK", serverRegion: "DE" }), /amazon\.co\.uk/);
  assert.match(await opens({ settings: on }, { "GET /api/sync/verify": () => [200, { ok: true, defaultRegion: "DE" }] }), /amazon\.de/);
  assert.match(await opens({ settings: on }), /amazon\.fr/);
});

for (const [name, message] of [
  ["a sign-in page", { type: "SHOP_BLOCKED", shop: "amazon", reason: "signin" }],
  ["a robot check", { type: "SHOP_BLOCKED", shop: "amazon", reason: "robot_check" }],
  ["a signed-out cart", { type: "PAGE_SEEN", region: "CA", signedOut: true }],
] as const) {
  test(`${name} closes the tab and pauses checks until the user opens the cart`, async () => {
    const t = setup({ local: ON });
    t.browser.onNavigate = (tabId) => void t.send(message, tabId);
    await t.worker.onAlarm(CHECK);
    assert.deepEqual(t.closed, [t.opened[0].id]);
    assert.ok(t.local.checkBlocked);
    assert.match(t.local.lastCheck.error, /paused/);
    assert.equal(t.server.count("POST /api/sync/amazon"), 0);

    delete t.local.lastCheck;
    assert.equal((await t.worker.onAlarm(CHECK)).skipped, "blocked");
    assert.equal((await t.send({ type: "CHECK_CART_NOW" })).ok, false);
    assert.equal(t.opened.length, 1);

    // The same page in the user's own tab changes nothing until they are through it.
    await t.send(message, 5);
    assert.ok(t.local.checkBlocked);
    await t.send({ type: "PAGE_SEEN", region: "CA", signedOut: false }, 5);
    assert.equal(t.local.checkBlocked, undefined);
    cartTabSyncs(t);
    await t.worker.onAlarm(CHECK);
    assert.equal(t.opened.length, 2);
  });
}

test("a check that hears nothing closes its tab after the time limit", async () => {
  assert.equal(workerLib.LIMITS.checkMs, 45_000);
  const t = setup({ local: ON, limits: { checkMs: 30 } });
  await t.worker.onAlarm(CHECK);
  assert.deepEqual(t.closed, [t.opened[0].id]);
  assert.match(t.local.lastCheck.error, /45 seconds/);
  assert.equal(t.local.checkBlocked, undefined);
});

test("a failed check stops being reported once the cart has been read again", async () => {
  const t = setup({ local: ON, limits: { checkMs: 20 } });
  await t.worker.onAlarm(CHECK);
  const note = () =>
    popupView.cartCheckView({ settings: ON.settings, marketplace: { region: "CA" }, lastCheck: t.local.lastCheck }).note;
  assert.match(note(), /Last check.*45 seconds/);
  await t.send(cartMessage(), 5);
  assert.doesNotMatch(note(), /Last check|Checked/);

  const blocked = setup({ local: ON });
  blocked.browser.onNavigate = (tabId) => void blocked.send({ type: "SHOP_BLOCKED", shop: "amazon", reason: "signin" }, tabId);
  await blocked.worker.onAlarm(CHECK);
  await blocked.send({ type: "PAGE_SEEN", region: "CA", signedOut: false }, 5);
  assert.equal(blocked.local.lastCheck.resolved, true, "the advice to open the cart was followed");
});

test("closing the check's tab ends the check", async () => {
  const t = setup({ local: ON });
  t.browser.onNavigate = (tabId) => {
    t.tabs.delete(tabId);
    t.worker.onTabRemoved(tabId);
  };
  await t.worker.onAlarm(CHECK);
  assert.match(t.local.lastCheck.error, /closed/);
});

test("checking by hand works with the setting off and answers before the tab is done", async () => {
  const t = setup({ local: { lastCartRegion: "CA", lastCartSyncAt: Date.now() } });
  cartTabSyncs(t);
  const reply = await t.send({ type: "CHECK_CART_NOW" });
  assert.equal(reply.started, true);
  await settle();
  assert.equal(t.server.count("POST /api/sync/amazon"), 1);
  assert.equal(t.local.lastCheck.ok, true);
});

function ebayEntry(id: number) {
  return {
    amazonItemId: id,
    query: `Northwind Kettle ${id}`,
    searchUrl: `https://www.ebay.ca/sch/i.html?_nkw=kettle&vantage_compare=${id}`,
  };
}

const QUEUE = () => [200, { queue: [1, 2, 3, 4].map(ebayEntry) }] as Answer;
const INGEST = () => [200, { ok: true, link: { winner: "ebay", bestMatchTier: "steal" } }] as Answer;

function ebayTabAnswers(t: ReturnType<typeof setup>, other = t.browser.onNavigate) {
  t.browser.onNavigate = (tabId, url) => {
    if (!url.includes("ebay")) return void other(tabId, url);
    const compareItemId = Number(new URL(url).searchParams.get("vantage_compare"));
    void t.send({ type: "INGEST_EBAY_SEARCH", payload: { region: "CA", compareItemId, listings: [] } }, tabId);
  };
}

test("after a background check, old comparisons are run when that setting is on", async () => {
  const t = setup({
    local: { ...ON, settings: { cartCheckHours: 6, compareWithEbay: true } },
    routes: { "GET /api/compare/queue": QUEUE, "POST /api/compare/:id/ingest": INGEST },
  });
  cartTabSyncs(t);
  ebayTabAnswers(t);
  await t.worker.onAlarm(CHECK);
  const queue = t.server.calls.find((call) => call.key === "GET /api/compare/queue")!;
  assert.match(queue.url, /limit=12&staleMinutes=4320$/);
  assert.equal(t.server.count("POST /api/compare/:id/ingest"), 4);
  assert.equal(t.opened.length, 2, "one cart tab, one eBay tab");
  assert.equal(t.tabs.size, 0);
  assert.equal(t.local.compare.message, "Compared 4 of 4. 4 good deals on eBay.");
  assert.equal(t.local.lastSync.kind, "cart");
});

test("only eBay search pages from the queue are opened", async () => {
  const t = setup({
    routes: {
      "GET /api/compare/queue": () => [200, { queue: [{ amazonItemId: 1, searchUrl: "https://deals.example.com/x" }] }],
    },
  });
  await t.send({ type: "START_COMPARE" });
  await settle();
  assert.equal(t.opened.length, 0);
  assert.equal(t.local.compare.running, false);
});

test("an eBay check stops the comparison and pauses automatic ones", async () => {
  const t = setup({ routes: { "GET /api/compare/queue": QUEUE } });
  t.browser.onNavigate = (tabId) => void t.send({ type: "SHOP_BLOCKED", shop: "ebay", reason: "robot_check" }, tabId);
  await t.send({ type: "START_COMPARE" });
  await settle();
  assert.match(t.local.compare.message, /eBay asked for a check, so this stopped after 0 of 4/);
  assert.ok(t.local.ebayPausedUntil > Date.now());
  assert.equal(t.tabs.size, 0);
});

test("eBay going silent stops the comparison after three in a row", async () => {
  const t = setup({ routes: { "GET /api/compare/queue": QUEUE }, limits: { compareWaitMs: 10 } });
  await t.send({ type: "START_COMPARE" });
  await new Promise((done) => setTimeout(done, 150));
  assert.equal(t.local.compare.message, "Stopped after 3 of 4. eBay stopped answering.");
  assert.equal(t.tabs.size, 0);
});

test("stopping a comparison closes its tab at once", async () => {
  const t = setup({ routes: { "GET /api/compare/queue": QUEUE } });
  await t.send({ type: "START_COMPARE" });
  await settle();
  assert.equal(t.local.compare.running, true);
  assert.equal((await t.send({ type: "STOP_COMPARE" })).stopping, true);
  await settle();
  assert.equal(t.local.compare.running, false);
  assert.match(t.local.compare.message, /Stopped after 0 of 4/);
  assert.equal(t.tabs.size, 0);
  assert.equal(t.alarms.size, 0, "no watchdog left behind");
});

// ---------- What the popup says ----------

test("the popup words the last sync, its age and what was left out", () => {
  const now = Date.parse("2030-01-01T12:00:00Z");
  const last = {
    at: "2030-01-01T10:00:00Z",
    kind: "cart",
    domain: "www.amazon.ca",
    items: 12,
    prices: 11,
    syncCart: true,
    syncSaved: true,
    complete: { cart: true, saved: false },
    seen: { saved: 10, savedTotal: 24 },
  };
  const view = popupView.lastSyncView(last, now);
  assert.equal(view.headline, "11 prices, 2 hours ago");
  assert.match(view.detail, /Cart and Saved for later on amazon\.ca/);
  assert.match(view.detail, /1 item had no readable price/);
  assert.match(view.detail, /loaded 10 of 24, so nothing was archived/);
  assert.equal(popupView.lastSyncView(null, now).headline, "Nothing synced yet");
  assert.equal(popupView.lastSyncView({ at: last.at, summary: "Synced 3 items" }, now).detail, "Synced 3 items");
  const busy = popupView.cartCheckView({ settings: {}, marketplace: { region: "CA" }, compare: { running: true } });
  assert.match(busy.note, /when the eBay comparison is done/);
});

test("the popup tells apart an old server and an old extension", () => {
  const connected = (version: string) => popupView.connectionView({ state: "connected", version }, "0.6.0");
  assert.equal(connected("0.6.0").label, "Connected to Vantage 0.6.0");
  assert.equal(connected("0.6.0").notice, "");
  assert.match(connected("0.7.0").notice, /older than your server/);
  const old = popupView.connectionView({ state: "old_server", error: "Update it." }, "0.6.0");
  assert.equal(old.label, "Server needs an update");
  assert.equal(popupView.connectionView({ state: "no_access", error: "x" }, "0.6.0").action, "allow");
});

test("the button for the current page is named for it or says why it is off", () => {
  const ready = { connected: true, answered: true, blocked: null };
  assert.deepEqual(popupView.tabAction("amazon_cart", ready), { label: "Sync this cart", disabled: false, reason: "" });
  assert.equal(popupView.tabAction("amazon_product", ready).label, "Track this product");
  assert.equal(popupView.tabAction("ebay_watchlist", ready).label, "Sync watchlist");
  assert.match(popupView.tabAction("other", ready).reason, /Open a cart, product or Watchlist page/);
  assert.match(popupView.tabAction("amazon_cart", { ...ready, answered: false }).reason, /Reload this page/);
  assert.equal(popupView.tabAction("amazon_cart", { ...ready, connected: false }).disabled, true);
});

// ---------- The package ----------

function zipNames(buffer: Buffer): string[] {
  const names: string[] = [];
  let offset = buffer.readUInt32LE(buffer.length - 6);
  for (let i = 0; i < buffer.readUInt16LE(buffer.length - 12); i++) {
    const length = buffer.readUInt16LE(offset + 28);
    names.push(buffer.toString("utf8", offset + 46, offset + 46 + length));
    offset += 46 + length + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return names;
}

test("the manifest asks for no more than it uses", () => {
  const manifest = JSON.parse(readFileSync(resolve(REPO_ROOT, "extension/manifest.json"), "utf8"));
  assert.equal(manifest.name, "Vantage Companion");
  assert.doesNotMatch(manifest.description, /[\u2013\u2014]|--/);
  assert.ok(manifest.description.length <= 132);
  assert.deepEqual(manifest.permissions, ["storage", "activeTab", "alarms", "idle"]);
  assert.equal(manifest.host_permissions, undefined);
  const matches: string[] = manifest.content_scripts.flatMap((entry: { matches: string[] }) => entry.matches);
  for (const tld of ["ca", "com", "co.uk", "de", "fr"]) {
    for (const path of ["cart*", "gp/cart/*", "dp/*", "*/dp/*", "gp/product/*", "ap/signin*"]) {
      assert.ok(matches.includes(`https://www.amazon.${tld}/${path}`), `amazon.${tld}/${path}`);
    }
    for (const path of ["mye/*", "sch/*", "itm/*"]) {
      assert.ok(matches.includes(`https://www.ebay.${tld}/${path}`), `ebay.${tld}/${path}`);
    }
  }
});

test("packExtension ships every referenced file and nothing stray", () => {
  const res = packExtension(REPO_ROOT);
  assert.ok(existsSync(res.outFile));
  const names = zipNames(readFileSync(res.outFile));
  const needed = referencedFiles(resolve(REPO_ROOT, "extension"));
  for (const name of needed) assert.ok(names.includes(name), name);
  assert.deepEqual([...names].sort(), needed, "nothing in the zip is unused");

  const scratch = mkdtempSync(join(tmpdir(), "vantage-pack-"));
  try {
    const extension = join(scratch, "extension");
    mkdirSync(extension);
    writeFileSync(join(extension, "manifest.json"), JSON.stringify({ background: { service_worker: "bg.js" } }));
    writeFileSync(join(extension, "bg.js"), `importScripts("core.js");`);
    for (const stray of ["notes.md", "bg.test.js", ".hidden.js"]) writeFileSync(join(extension, stray), "x");
    assert.throws(() => packExtension(scratch), /core\.js/);
    writeFileSync(join(extension, "core.js"), "");
    const packed = zipNames(readFileSync(packExtension(scratch).outFile));
    assert.deepEqual(packed.sort(), ["bg.js", "core.js", "manifest.json"]);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
