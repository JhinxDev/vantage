(function (root) {
  function cleanText(val) {
    return String(val || "").replace(/\s+/g, " ").trim();
  }

  function sanitizeTitle(raw) {
    let text = cleanText(raw);
    if (!text) return "";
    text = text
      .replace(/(?:…|\.{3})?\s*Opens in a new (?:window or )?tab\s*$/i, "")
      .replace(/\s+/g, " ")
      .trim();

    // Collapse exact repeated halves (with optional middle ellipsis)
    const half = Math.floor(text.length / 2);
    if (text.length >= 24 && text.length % 2 === 0) {
      const left = text.slice(0, half).trim();
      const right = text.slice(half).trim();
      if (left && left === right) {
        return left;
      }
    }

    // Handle "<title><separator><title>" when Amazon concatenates .a-truncate-cut + .a-truncate-full
    // e.g. "Kiprim Laser Distance ...Kiprim Laser Distance Measure High Accuracy" or "... … ..."
    if (text.length >= 24) {
      const probe = text.slice(0, Math.min(24, Math.floor(text.length / 2)));
      const secondIdx = text.indexOf(probe, 12);
      if (secondIdx >= 12) {
        const firstHalf = text.slice(0, secondIdx).replace(/[….]+\s*$/, "").trim();
        const secondHalf = text.slice(secondIdx).trim();
        const chosen = secondHalf.length >= firstHalf.length ? secondHalf : firstHalf;
        if (chosen.length >= 8) {
          return chosen;
        }
      }
    }

    return text;
  }

  function isPlaceholderImageUrl(rawUrl) {
    const url = cleanText(rawUrl);
    if (!url) return true;
    if (/^(?:data:|javascript:|about:)/i.test(url)) return true;
    return /loadIndicators|loading-large|loading-small|grey-pixel|transparent-pixel|nav-sprite|spinner|placeholder|\.gif(?:$|\?)/i.test(
      url,
    );
  }

  function firstUrlFromSrcset(srcset) {
    const raw = cleanText(srcset);
    if (!raw) return null;
    for (const part of raw.split(",")) {
      const candidate = cleanText(part).split(/\s+/)[0];
      if (candidate && /^https?:\/\//i.test(candidate) && !isPlaceholderImageUrl(candidate)) {
        return candidate;
      }
    }
    return null;
  }

  function extractBestImageUrl(card, selectorList) {
    if (!card) return null;
    let imgs = [];
    if (typeof card.querySelectorAll === "function") {
      for (const sel of selectorList) {
        const found = card.querySelectorAll(sel);
        if (found && found.length) {
          imgs.push(...found);
        }
      }
    }
    if (imgs.length === 0 && typeof card.querySelector === "function") {
      for (const sel of selectorList) {
        const one = card.querySelector(sel);
        if (one) imgs.push(one);
      }
    }

    for (const img of imgs) {
      if (!img || typeof img.getAttribute !== "function") continue;
      for (const attr of ["data-a-hires", "data-old-hires", "data-src", "src"]) {
        const val = cleanText(img.getAttribute(attr));
        if (val && /^https?:\/\//i.test(val) && !isPlaceholderImageUrl(val)) {
          return val;
        }
      }
      const fromSrcset = firstUrlFromSrcset(img.getAttribute("srcset"));
      if (fromSrcset) return fromSrcset;
    }

    return null;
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

  function extractAmazonCardTitle(card) {
    const titleSelectors = [
      ".sc-product-title .a-truncate-full",
      ".sc-grid-item-product-title .a-truncate-full",
      ".a-truncate-full",
      ".sc-product-title .a-truncate-cut",
      ".sc-grid-item-product-title .a-truncate-cut",
      ".a-truncate-cut",
      ".sc-product-title",
      ".sc-grid-item-product-title",
      "h4 a",
      "a[href*='/dp/']",
    ];
    for (const sel of titleSelectors) {
      const el = card.querySelector(sel);
      const cleaned = sanitizeTitle(el ? el.textContent : "");
      if (cleaned) return cleaned;
    }
    return "";
  }

  function parseAmazonCartContainer(container, region) {
    if (!container) return [];
    const cards = container.querySelectorAll("[data-asin]");
    const seen = new Set();
    const items = [];
    const domain =
      region === "CA"
        ? "www.amazon.ca"
        : region === "UK"
          ? "www.amazon.co.uk"
          : region === "DE"
            ? "www.amazon.de"
            : "www.amazon.com";

    for (const card of cards) {
      const asin = cleanText(card.getAttribute("data-asin")).toUpperCase();
      if (!/^[A-Z0-9]{10}$/.test(asin) || seen.has(asin)) continue;
      if (card.getAttribute("data-removed") === "true") continue;

      const title = extractAmazonCardTitle(card);
      if (!title) continue;

      seen.add(asin);

      const priceAttr = card.getAttribute("data-price");
      const priceEl = card.querySelector(
        ".sc-product-price, .sc-price, .a-price .a-offscreen, .apexPriceToPay .a-offscreen",
      );
      const listedPrice = parseMoney(priceAttr || (priceEl ? priceEl.textContent : null));

      const couponEl = card.querySelector(".sc-coupon-badge, [class*='coupon'], .a-color-success");
      const couponTextRaw = cleanText(couponEl ? couponEl.textContent : "");
      const couponText = /coupon|save|off/i.test(couponTextRaw) ? couponTextRaw : null;

      const imageUrl = extractBestImageUrl(card, ["img.sc-product-image", ".sc-item-product-image img", "img"]);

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
    const title = sanitizeTitle(titleEl ? titleEl.textContent : doc.title);
    const priceEl = doc.querySelector(
      "#corePriceDisplay_desktop_feature_div .a-price .a-offscreen, .apexPriceToPay .a-offscreen, #priceblock_ourprice, #priceblock_dealprice",
    );
    const listedPrice = parseMoney(priceEl ? priceEl.textContent : null);
    const couponEl = doc.querySelector("[id^='couponTextpctch'], .couponLabelText");
    const couponText = couponEl ? cleanText(couponEl.textContent) : null;
    const imageUrl = extractBestImageUrl(doc, ["#landingImage", "#imgBlkFront"]);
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

  function extractDistinctEbayItemIds(container) {
    const ids = new Set();
    if (!container || typeof container.querySelectorAll !== "function") return ids;
    const links = container.querySelectorAll("a[href*='/itm/']");
    for (const a of links) {
      const href = a.getAttribute ? a.getAttribute("href") || "" : "";
      const m = href.match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})/);
      if (m) ids.add(m[1]);
    }
    return ids;
  }

  function findEnclosingEbayCard(linkEl, itemId) {
    let best = linkEl;
    let cur = linkEl ? linkEl.parentElement : null;
    for (let depth = 0; depth < 6 && cur; depth++) {
      const tag = String(cur.tagName || "").toUpperCase();
      if (tag === "MAIN" || tag === "BODY" || tag === "HTML") break;
      const ids = extractDistinctEbayItemIds(cur);
      if (ids.size > 1) break;
      best = cur;
      const text = cleanText(cur.textContent);
      if (/(?:C|CA|US|AU)?\s*[\$£€]\s*\d/.test(text) && text.length > 20) {
        return cur;
      }
      cur = cur.parentElement;
    }
    if (best === linkEl && linkEl.parentElement) {
      return linkEl.parentElement;
    }
    return best;
  }

  function isIgnoredEbayChrome(el) {
    if (!el || typeof el.closest !== "function") return false;
    return Boolean(
      el.closest(
        "footer, nav, header, [class*='carousel'], [class*='merch'], [class*='recommend'], [class*='similar'], [class*='sponsored']",
      ),
    );
  }

  const IGNORED_EBAY_ACTION_TITLE_RE =
    /^(?:view relisted item|view similar items?|sell one like this|shop on ebay|sponsored)$/i;

  function extractEbayCardFields(card, itemId, region, domain) {
    let title = "";
    if (typeof card.querySelector === "function") {
      const titleEl = card.querySelector(
        ".s-card__title, .s-item__title, .item-title, .m-item-title, [role='heading'], [class*='item-title'], [class*='title'], h2, h3",
      );
      title = sanitizeTitle(titleEl ? titleEl.textContent : "");
    }
    if (!title && typeof card.querySelectorAll === "function") {
      for (const a of card.querySelectorAll("a[href*='/itm/']")) {
        const cand = sanitizeTitle(a.textContent);
        if (cand && !IGNORED_EBAY_ACTION_TITLE_RE.test(cand) && cand.length > title.length) {
          title = cand;
        }
      }
    }
    if (!title) title = sanitizeTitle(card.textContent);
    if (!title || IGNORED_EBAY_ACTION_TITLE_RE.test(title)) return null;

    let listedPrice = null;
    if (typeof card.querySelector === "function") {
      const priceEl = card.querySelector(".s-card__price, .s-item__price, .item-price, .m-item-price, [class*='price']");
      listedPrice = parseMoney(priceEl ? priceEl.textContent : null);
    }
    const fullText = cleanText(card.textContent);
    if (listedPrice === null && fullText) {
      const moneyMatch = fullText.match(/(?:CA|US|AU|C)?\s*[\$£€]\s*(\d{1,3}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2}|\d+)/);
      if (moneyMatch) listedPrice = parseMoney(moneyMatch[1]);
    }

    let shippingCost = 0;
    let foundShippingText = "";
    if (typeof card.querySelector === "function") {
      const shipEl = card.querySelector(
        ".s-card__shipping, .s-item__shipping, .item-shipping, [class*='shipping'], [class*='logistics']",
      );
      foundShippingText = cleanText(shipEl ? shipEl.textContent : "");
    }
    if (foundShippingText) {
      shippingCost = /free/i.test(foundShippingText) ? 0 : (parseMoney(foundShippingText) ?? 0);
    } else if (fullText) {
      if (/free\s+(?:international\s+)?(?:shipping|delivery)/i.test(fullText)) {
        shippingCost = 0;
      } else {
        const shipMatch = fullText.match(
          /\+\s*(?:CA|US|AU|C)?\s*[\$£€]\s*(\d+(?:\.\d{2})?)\s*(?:shipping|delivery)/i,
        );
        if (shipMatch) shippingCost = parseMoney(shipMatch[1]) ?? 0;
      }
    }

    let conditionLabel = null;
    if (typeof card.querySelector === "function") {
      const condEl = card.querySelector(".s-card__subtitle, .SECONDARY_INFO, [class*='subtitle']");
      const cText = cleanText(condEl ? condEl.textContent : "");
      if (cText && cText.length <= 40) conditionLabel = cText;
    }

    let importCharges = 0;
    const importMatch = fullText.match(
      /(?:import charges|customs|duties)[^0-9]{0,24}(?:CA|US|AU|C)?\s*[\$£€]\s*(\d{1,3}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2}|\d+)/i,
    );
    if (importMatch) {
      importCharges = parseMoney(importMatch[1]) ?? 0;
    } else {
      const revImportMatch = fullText.match(
        /\+\s*(?:CA|US|AU|C)?\s*[\$£€]\s*(\d+(?:\.\d{2})?)\s*(?:import|customs|duties)/i,
      );
      if (revImportMatch) importCharges = parseMoney(revImportMatch[1]) ?? 0;
    }

    let sellerLocation = null;
    if (typeof card.querySelector === "function") {
      const locEl = card.querySelector(".s-item__location, .s-card__location, [class*='itemLocation']");
      const lText = cleanText(locEl ? locEl.textContent : "");
      if (lText) sellerLocation = lText.replace(/^from\s+/i, "").trim();
    }
    if (!sellerLocation && fullText) {
      const locMatch = fullText.match(/\bfrom\s+([A-Z][A-Za-z .]{2,28})/);
      if (locMatch) sellerLocation = cleanText(locMatch[1]);
    }
    const isCrossBorder = Boolean(
      sellerLocation && !/\b(?:canada|ca)\b/i.test(sellerLocation),
    );

    const imageUrl = extractBestImageUrl(card, ["img"]);
    const listingType = /\bbid(?:s)?\b|place bid|current bid/i.test(fullText) ? "auction" : "fixed";
    const inStock = !/\bended\b|\bout of stock\b|\bsold\b/i.test(fullText);

    return {
      itemId,
      region,
      currency: currencyForRegion(region),
      url: `https://${domain}/itm/${itemId}`,
      title,
      imageUrl,
      conditionLabel,
      listedPrice,
      shippingCost,
      importCharges,
      sellerLocation,
      isCrossBorder,
      listingType,
      inStock,
    };
  }

  function parseEbaySearchPage(doc, href, hostname) {
    const region = regionFromHost(hostname);
    const domain =
      region === "CA"
        ? "www.ebay.ca"
        : region === "UK"
          ? "www.ebay.co.uk"
          : region === "DE"
            ? "www.ebay.de"
            : "www.ebay.com";

    let query = "";
    let huntId = null;
    let compareItemId = null;
    let isSoldComp = false;
    try {
      const u = new URL(String(href || `https://${domain}/sch/i.html`));
      query = cleanText(u.searchParams.get("_nkw") || "");
      const rawHuntId = u.searchParams.get("vantage_hunt");
      if (rawHuntId && /^\d+$/.test(rawHuntId)) {
        huntId = Number.parseInt(rawHuntId, 10);
      }
      const rawCompareId = u.searchParams.get("vantage_compare");
      if (rawCompareId && /^\d+$/.test(rawCompareId)) {
        compareItemId = Number.parseInt(rawCompareId, 10);
      }
      isSoldComp = u.searchParams.get("LH_Sold") === "1";
    } catch {
      // Ignore malformed URLs
    }

    const seen = new Set();
    const listings = [];
    const resultsList =
      typeof doc.querySelector === "function"
        ? doc.querySelector("ul.srp-results, .srp-results")
        : null;
    const rawChildren =
      resultsList && resultsList.children && resultsList.children.length
        ? [...resultsList.children]
        : typeof doc.querySelectorAll === "function"
          ? [...doc.querySelectorAll(".srp-results li.s-card, .srp-results li.s-item, ul.srp-results > li")]
          : [];

    for (const card of rawChildren) {
      const cls = String((typeof card.getAttribute === "function" ? card.getAttribute("class") : "") || card.className || "");
      const rawText = cleanText(card.textContent || "");

      // Stop immediately at eBay's degraded "Results matching fewer words" fallback divider
      if (
        /REWRITE_START|srp-river-answer--REWRITE/i.test(cls) ||
        /results matching fewer words|showing results for|no exact matches found/i.test(rawText)
      ) {
        break;
      }

      if (isIgnoredEbayChrome(card)) continue;

      // Skip sponsored/promoted cards inside the main results list
      if (typeof card.querySelector === "function") {
        const sponsorTag = card.querySelector(
          ".s-item__title--tag, .s-card__attribute-row, [class*='sponsored']",
        );
        if (sponsorTag && /\bsponsored\b/i.test(cleanText(sponsorTag.textContent || ""))) {
          continue;
        }
      }

      const linkEl = typeof card.querySelector === "function" ? card.querySelector("a[href*='/itm/']") : null;
      const linkHref = linkEl && typeof linkEl.getAttribute === "function" ? linkEl.getAttribute("href") || "" : "";
      const idMatch = linkHref.match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})/);
      if (!idMatch) continue;
      const itemId = idMatch[1];
      if (seen.has(itemId)) continue;
      seen.add(itemId);

      const extracted = extractEbayCardFields(card, itemId, region, domain);
      if (!extracted || extracted.listedPrice === null) continue;

      listings.push({
        itemId: extracted.itemId,
        title: extracted.title,
        url: extracted.url,
        imageUrl: extracted.imageUrl,
        conditionLabel: extracted.conditionLabel,
        listingType: extracted.listingType,
        listedPrice: extracted.listedPrice,
        shippingCost: extracted.shippingCost,
        importCharges: extracted.importCharges || 0,
        sellerLocation: extracted.sellerLocation || null,
        isCrossBorder: Boolean(extracted.isCrossBorder),
        currency: extracted.currency,
        isSoldComp,
      });
    }

    return {
      region,
      query,
      huntId,
      compareItemId,
      isSoldComp,
      listings,
    };
  }

  function parseEbayWatchlistPage(doc, hostname) {
    const region = regionFromHost(hostname);
    const domain =
      region === "CA"
        ? "www.ebay.ca"
        : region === "UK"
          ? "www.ebay.co.uk"
          : region === "DE"
            ? "www.ebay.de"
            : "www.ebay.com";
    const seen = new Set();
    const watchlist = [];

    const cardSelectors =
      "[data-itemid], .m-item, .m-item-card, .watch-item-row, li[id^='item'], [class*='watchlist-item'], [class*='item-card']";
    const cards = typeof doc.querySelectorAll === "function" ? doc.querySelectorAll(cardSelectors) : [];

    for (const card of cards) {
      if (isIgnoredEbayChrome(card)) continue;
      const linkEl = typeof card.querySelector === "function" ? card.querySelector("a[href*='/itm/']") : null;
      const href = linkEl && typeof linkEl.getAttribute === "function" ? linkEl.getAttribute("href") || "" : "";
      const idAttr = typeof card.getAttribute === "function" ? card.getAttribute("data-itemid") || "" : "";
      const idMatch = idAttr.match(/^(\d{9,15})$/) || href.match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})/);
      if (!idMatch) continue;
      const itemId = idMatch[1];
      if (seen.has(itemId)) continue;
      seen.add(itemId);

      const extracted = extractEbayCardFields(card, itemId, region, domain);
      if (extracted) watchlist.push(extracted);
    }

    // Anchor-first fallback walker for modern React/Marko eBay Watchlist DOM
    if (watchlist.length === 0 && typeof doc.querySelectorAll === "function") {
      const rootScope =
        (typeof doc.querySelector === "function"
          ? doc.querySelector("main, #mainContent, .m-container, [role='main']")
          : null) || doc;
      const links =
        typeof rootScope.querySelectorAll === "function"
          ? rootScope.querySelectorAll("a[href*='/itm/']")
          : doc.querySelectorAll("a[href*='/itm/']");

      for (const linkEl of links) {
        if (isIgnoredEbayChrome(linkEl)) continue;
        const href = typeof linkEl.getAttribute === "function" ? linkEl.getAttribute("href") || "" : "";
        const idMatch = href.match(/\/itm\/(?:[^/?#]+\/)?(\d{9,15})/);
        if (!idMatch) continue;
        const itemId = idMatch[1];
        if (seen.has(itemId)) continue;
        seen.add(itemId);

        const card = findEnclosingEbayCard(linkEl, itemId);
        const extracted = extractEbayCardFields(card, itemId, region, domain);
        if (extracted && (extracted.listedPrice !== null || extracted.imageUrl)) {
          watchlist.push(extracted);
        }
      }
    }

    const bodyText = cleanText(doc.body ? doc.body.textContent : "");
    const isExplicitlyEmpty = /not watching any items|watchlist is empty|no items in your watchlist/i.test(bodyText);

    return {
      region,
      watchlist,
      archiveMissing: watchlist.length > 0 || isExplicitlyEmpty,
    };
  }

  function parseEbayItemPage(doc, href, hostname) {
    const idMatch = String(href || "").match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
    if (!idMatch) return null;
    const itemId = idMatch[1];
    const region = regionFromHost(hostname);
    const titleEl = doc.querySelector("h1.x-item-title__mainTitle, #itemTitle");
    const title = sanitizeTitle(titleEl ? titleEl.textContent : doc.title);
    const priceEl = doc.querySelector(".x-price-primary span, #prcIsum, #mm-saleDscPrc");
    const listedPrice = parseMoney(priceEl ? priceEl.textContent : null);
    const shipEl = doc.querySelector(".ux-labels-values--shipping .ux-textspans");
    const shipText = cleanText(shipEl ? shipEl.textContent : "");
    const shippingCost = /free/i.test(shipText) ? 0 : (parseMoney(shipText) ?? 0);
    const imageUrl = extractBestImageUrl(doc, [".ux-image-carousel-item img", "#icImg"]);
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
    sanitizeTitle,
    isPlaceholderImageUrl,
    parseMoney,
    regionFromHost,
    parseAmazonCartPage,
    parseAmazonProductPage,
    parseEbayWatchlistPage,
    parseEbaySearchPage,
    parseEbayItemPage,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.VantageParsers = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
