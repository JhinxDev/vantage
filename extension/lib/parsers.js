(function (root) {
  function cleanText(val) {
    return String(val || "").replace(/\s+/g, " ").trim();
  }

  function parseMoney(raw) {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    const text = cleanText(raw);
    if (!text) return null;
    if (/^free\b/i.test(text)) return 0;
    const euroComma = text.match(/(\d+,\d{2})(?!\d)/);
    if (euroComma && !text.includes(".")) {
      const n = Number.parseFloat(euroComma[1].replace(",", "."));
      return Number.isFinite(n) ? n : null;
    }
    const m = text.match(/(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})|\d+\.\d{1,2}|\d+)/);
    if (!m) return null;
    const n = Number.parseFloat(m[1].replace(/,/g, ""));
    return Number.isFinite(n) ? n : null;
  }

  function regionFromHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    if (host.endsWith(".ca")) return "CA";
    if (host.endsWith(".co.uk")) return "UK";
    if (host.endsWith(".de")) return "DE";
    if (host.endsWith(".fr")) return "FR";
    return "US";
  }

  function currencyForRegion(region) {
    switch (region) {
      case "CA":
        return "CAD";
      case "UK":
        return "GBP";
      case "DE":
      case "FR":
        return "EUR";
      default:
        return "USD";
    }
  }

  function parseAmazonCartContainer(container, region) {
    if (!container) return [];
    const cards = container.querySelectorAll("[data-asin]");
    const seen = new Set();
    const items = [];
    const domain = region === "CA" ? "www.amazon.ca" : region === "UK" ? "www.amazon.co.uk" : region === "DE" ? "www.amazon.de" : "www.amazon.com";

    for (const card of cards) {
      const asin = cleanText(card.getAttribute("data-asin")).toUpperCase();
      if (!/^[A-Z0-9]{10}$/.test(asin) || seen.has(asin)) continue;
      if (card.getAttribute("data-removed") === "true") continue;

      const titleEl =
        card.querySelector(".sc-product-title, .a-truncate-full, .a-truncate-cut, h4 a, .sc-grid-item-product-title") ||
        card.querySelector("a[href*='/dp/']");
      const title = cleanText(titleEl ? titleEl.textContent : "");
      if (!title) continue;

      seen.add(asin);

      const priceAttr = card.getAttribute("data-price");
      const priceEl = card.querySelector(
        ".sc-product-price, .sc-price, .a-price .a-offscreen, .apexPriceToPay .a-offscreen",
      );
      const listedPrice = parseMoney(priceAttr || (priceEl ? priceEl.textContent : null));

      const couponEl = card.querySelector(
        ".sc-coupon-badge, [class*='coupon'], .a-color-success",
      );
      const couponTextRaw = cleanText(couponEl ? couponEl.textContent : "");
      const couponText = /coupon|save|off/i.test(couponTextRaw) ? couponTextRaw : null;

      const imgEl = card.querySelector("img.sc-product-image, img");
      const imageUrl = imgEl ? imgEl.getAttribute("src") : null;

      const qtyAttr = card.getAttribute("data-quantity");
      const qtySelect = card.querySelector("select[name='quantity'], .sc-quantity-textfield");
      const qtyVal = qtyAttr || (qtySelect ? qtySelect.value : "1");
      const quantity = Math.max(1, Number.parseInt(String(qtyVal || "1"), 10) || 1);

      const cardText = cleanText(card.textContent);
      const inStock = !/currently unavailable|out of stock/i.test(cardText);
      const isPrime = Boolean(card.querySelector("[aria-label*='Prime'], .a-icon-prime"));

      items.push({
        asin,
        region,
        currency: currencyForRegion(region),
        url: `https://${domain}/dp/${asin}`,
        title,
        imageUrl,
        listedPrice,
        couponText,
        quantity,
        inStock,
        isPrime,
      });
    }

    return items;
  }

  function parseAmazonCartPage(doc, hostname) {
    const region = regionFromHost(hostname);
    const activeContainer = doc.querySelector("#sc-active-cart");
    const savedContainer = doc.querySelector("#sc-saved-cart");
    return {
      region,
      syncCart: Boolean(activeContainer),
      syncSaved: Boolean(savedContainer),
      cart: parseAmazonCartContainer(activeContainer, region),
      savedForLater: parseAmazonCartContainer(savedContainer, region),
    };
  }

  function parseAmazonProductPage(doc, href, hostname) {
    const urlMatch = String(href || "").match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})/i);
    if (!urlMatch) return null;
    const asin = urlMatch[1].toUpperCase();
    const region = regionFromHost(hostname);
    const titleEl = doc.querySelector("#productTitle");
    const title = cleanText(titleEl ? titleEl.textContent : doc.title);
    const priceEl = doc.querySelector(
      "#corePriceDisplay_desktop_feature_div .a-price .a-offscreen, .apexPriceToPay .a-offscreen, #priceblock_ourprice, #priceblock_dealprice",
    );
    const listedPrice = parseMoney(priceEl ? priceEl.textContent : null);
    const couponEl = doc.querySelector("[id^='couponTextpctch'], .couponLabelText");
    const couponText = couponEl ? cleanText(couponEl.textContent) : null;
    const imgEl = doc.querySelector("#landingImage, #imgBlkFront");
    const imageUrl = imgEl ? imgEl.getAttribute("src") : null;
    const availEl = doc.querySelector("#availability");
    const inStock = !/currently unavailable|out of stock/i.test(cleanText(availEl ? availEl.textContent : ""));
    const isPrime = Boolean(doc.querySelector("#prime_benefit, [aria-label='Amazon Prime']"));

    return {
      marketplace: "amazon",
      region,
      asin,
      url: `https://${hostname}/dp/${asin}`,
      title: title || `Amazon Item ${asin}`,
      imageUrl,
      listedPrice,
      couponText,
      inStock,
      isPrime,
    };
  }

  function parseEbayWatchlistPage(doc, hostname) {
    const region = regionFromHost(hostname);
    const domain = region === "CA" ? "www.ebay.ca" : region === "UK" ? "www.ebay.co.uk" : region === "DE" ? "www.ebay.de" : "www.ebay.com";
    const cards = doc.querySelectorAll("[data-itemid], .m-item, .watch-item-row, li[id^='item']");
    const seen = new Set();
    const watchlist = [];

    for (const card of cards) {
      const linkEl = card.querySelector("a[href*='/itm/']");
      const href = linkEl ? linkEl.getAttribute("href") || "" : "";
      const idAttr = card.getAttribute("data-itemid") || "";
      const idMatch = idAttr.match(/^(\d{9,15})$/) || href.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
      if (!idMatch) continue;
      const itemId = idMatch[1];
      if (seen.has(itemId)) continue;
      seen.add(itemId);

      const titleEl = card.querySelector(".item-title, .s-item__title, h3, a[href*='/itm/']");
      const title = cleanText(titleEl ? titleEl.textContent : "");
      if (!title) continue;

      const priceEl = card.querySelector(".item-price, .s-item__price, [class*='price']");
      const listedPrice = parseMoney(priceEl ? priceEl.textContent : null);

      const shipEl = card.querySelector(".item-shipping, .s-item__shipping, [class*='shipping']");
      const shipText = cleanText(shipEl ? shipEl.textContent : "");
      const shippingCost = /free/i.test(shipText) ? 0 : (parseMoney(shipText) ?? 0);

      const imgEl = card.querySelector("img");
      const imageUrl = imgEl ? imgEl.getAttribute("src") : null;

      const fullText = cleanText(card.textContent);
      const listingType = /bid/i.test(fullText) ? "auction" : "fixed";
      const inStock = !/ended|out of stock|sold/i.test(fullText);

      watchlist.push({
        itemId,
        region,
        currency: currencyForRegion(region),
        url: `https://${domain}/itm/${itemId}`,
        title,
        imageUrl,
        listedPrice,
        shippingCost,
        listingType,
        inStock,
      });
    }

    return { region, watchlist };
  }

  function parseEbayItemPage(doc, href, hostname) {
    const idMatch = String(href || "").match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
    if (!idMatch) return null;
    const itemId = idMatch[1];
    const region = regionFromHost(hostname);
    const titleEl = doc.querySelector("h1.x-item-title__mainTitle, #itemTitle");
    const title = cleanText(titleEl ? titleEl.textContent : doc.title);
    const priceEl = doc.querySelector(".x-price-primary span, #prcIsum, #mm-saleDscPrc");
    const listedPrice = parseMoney(priceEl ? priceEl.textContent : null);
    const shipEl = doc.querySelector(".ux-labels-values--shipping .ux-textspans");
    const shipText = cleanText(shipEl ? shipEl.textContent : "");
    const shippingCost = /free/i.test(shipText) ? 0 : (parseMoney(shipText) ?? 0);
    const imgEl = doc.querySelector(".ux-image-carousel-item img, #icImg");
    const imageUrl = imgEl ? imgEl.getAttribute("src") : null;
    const listingType = doc.querySelector("[data-testid='x-bid-action'], #bidBtn_btn") ? "auction" : "fixed";

    return {
      marketplace: "ebay",
      region,
      itemId,
      url: `https://${hostname}/itm/${itemId}`,
      title: title || `eBay Item ${itemId}`,
      imageUrl,
      listedPrice,
      shippingCost,
      listingType,
      inStock: !/listing has ended|out of stock/i.test(cleanText(doc.body ? doc.body.textContent : "")),
    };
  }

  const api = {
    parseMoney,
    regionFromHost,
    parseAmazonCartPage,
    parseAmazonProductPage,
    parseEbayWatchlistPage,
    parseEbayItemPage,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.VantageParsers = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
