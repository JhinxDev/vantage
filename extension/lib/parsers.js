// Pure page reading. Loaded by the content scripts, the service worker, the popup and Node tests,
// so nothing here may touch chrome.* or run at load time.
(function (root) {
  "use strict";

  const AMAZON_DOMAINS = {
    CA: "www.amazon.ca",
    US: "www.amazon.com",
    UK: "www.amazon.co.uk",
    DE: "www.amazon.de",
    FR: "www.amazon.fr",
  };
  const EBAY_DOMAINS = {
    CA: "www.ebay.ca",
    US: "www.ebay.com",
    UK: "www.ebay.co.uk",
    DE: "www.ebay.de",
    FR: "www.ebay.fr",
  };

  const SHOP_HOST = /^(?:www\.)?(amazon|ebay)\.(?:ca|com|co\.uk|de|fr)$/i;
  // Amazon puts a language prefix in front of the path, for example /-/fr/cart.
  const CART_PATH = /^(?:\/-\/[a-z]{2}(?:_[a-z]{2})?)?\/(?:cart|gp\/cart)(?:\/|$)/i;
  const ASIN_PATH = /\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?=[/?#]|$)/i;

  const OUT_OF_STOCK =
    /currently unavailable|out of stock|derzeit nicht verfügbar|nicht auf lager|actuellement indisponible|en rupture de stock/i;
  const FREE_WORD = /free|gratuit|kostenlos|gratis/i;

  function cleanText(val) {
    return String(val || "").replace(/\s+/g, " ").trim();
  }

  function queryOne(node, selector) {
    return node && typeof node.querySelector === "function" ? node.querySelector(selector) : null;
  }

  function queryAll(node, selector) {
    if (!node) return [];
    const list = typeof node.querySelectorAll === "function" ? Array.from(node.querySelectorAll(selector)) : [];
    if (list.length === 0) {
      const one = queryOne(node, selector);
      if (one) list.push(one);
    }
    return list;
  }

  function textOf(el) {
    return cleanText(el ? el.textContent : "");
  }

  function closestOf(el, selector) {
    return el && typeof el.closest === "function" ? el.closest(selector) : null;
  }

  function parseUrl(href) {
    try {
      return new URL(String(href));
    } catch {
      return null;
    }
  }

  // ---------- Shops ----------

  function regionFromHost(hostname) {
    const host = String(hostname || "").toLowerCase();
    if (host.endsWith(".ca")) return "CA";
    if (host.endsWith(".co.uk")) return "UK";
    if (host.endsWith(".de")) return "DE";
    if (host.endsWith(".fr")) return "FR";
    return "US";
  }

  function isRegion(value) {
    return typeof value === "string" && Object.prototype.hasOwnProperty.call(AMAZON_DOMAINS, value);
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

  function amazonCartUrl(region) {
    return isRegion(region) ? `https://${AMAZON_DOMAINS[region]}/gp/cart/view.html` : null;
  }

  function pageKind(href) {
    const url = parseUrl(href);
    const shop = url ? url.hostname.match(SHOP_HOST) : null;
    if (!shop) return { kind: "other", shop: null, host: url ? url.hostname : "" };
    const host = url.hostname.toLowerCase();
    const path = url.pathname;
    let kind = "other";
    if (shop[1].toLowerCase() === "amazon") {
      if (CART_PATH.test(path)) kind = "amazon_cart";
      else if (ASIN_PATH.test(path)) kind = "amazon_product";
    } else if (/^\/sch\//i.test(path)) {
      // Checked first so a search for the word "watchlist" stays a search.
      kind = "ebay_search";
    } else if (/^\/itm\//i.test(path)) {
      kind = "ebay_item";
    } else if (/watchlist/i.test(`${path}${url.search}${url.hash}`)) {
      kind = "ebay_watchlist";
    }
    return { kind, shop: shop[1].toLowerCase(), host };
  }

  // ---------- Money ----------

  // Thousands are grouped by a comma, a dot, an apostrophe or a no-break space, never a plain space.
  const NUMBER = /\d{1,3}(?:[.,'\u00a0\u202f]\d{3})+(?:[.,]\d{1,2})?(?!\d)|\d+(?:[.,]\d{1,2})?(?!\d)|\d+/;

  function parseNumber(text) {
    const match = String(text).match(NUMBER);
    if (!match) return null;
    const token = match[0].replace(/['\u00a0\u202f]/g, "");
    const mark = Math.max(token.lastIndexOf("."), token.lastIndexOf(","));
    const decimals = mark === -1 ? 0 : token.length - mark - 1;
    const value =
      decimals === 1 || decimals === 2
        ? Number(`${token.slice(0, mark).replace(/[.,]/g, "")}.${token.slice(mark + 1)}`)
        : Number(token.replace(/[.,]/g, ""));
    return Number.isFinite(value) ? value : null;
  }

  /** Any amount, including zero. For shipping and fees. */
  function parseMoney(raw) {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
    const text = String(raw || "").trim();
    if (!text) return null;
    if (/^(?:free|gratuit|gratis|kostenlos)/i.test(text)) return 0;
    return parseNumber(text);
  }

  /** The price of a thing. Zero, "free" and unreadable are all unknown. */
  function parsePrice(raw) {
    const value = parseMoney(raw);
    return value !== null && value > 0 ? value : null;
  }

  function couponFromText(raw) {
    const text = cleanText(raw);
    if (!text || text.length > 200) return null;
    if (!/coupon|save|\boff\b|rabatt|gutschein|spare|économisez|economisez|remise|réduction/i.test(text)) return null;
    if (/subscribe/i.test(text)) return null;
    const namesAValue = /\d\s?%|[$£€]\s?\d|\d\s?(?:[$£€]|(?:EUR|CAD|USD|GBP)\b)/i.test(text);
    return namesAValue ? text : null;
  }

  // ---------- Titles and pictures ----------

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
    const imgs = [];
    for (const sel of selectorList) imgs.push(...queryAll(card, sel));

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

  // ---------- Amazon ----------

  function firstPrice(node, selectors) {
    for (const selector of selectors) {
      for (const el of queryAll(node, selector)) {
        // Crossed-out and per-unit prices are not what the item costs.
        if (closestOf(el, "[data-a-strike='true'], .basisPrice, .sc-unit-price, .pricePerUnit")) continue;
        const price = parsePrice(el.textContent);
        if (price !== null) return price;
      }
    }
    return null;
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
      const cleaned = sanitizeTitle(textOf(queryOne(card, sel)));
      if (cleaned) return cleaned;
    }
    return "";
  }

  const CART_ROW = ".sc-list-item[data-asin], [data-itemid][data-asin]";

  function amazonRows(container) {
    if (!container) return [];
    let rows = Array.from(container.querySelectorAll(CART_ROW));
    if (rows.length === 0) {
      rows = Array.from(container.querySelectorAll("[data-asin]")).filter(
        (el) => !closestOf(el, "[class*='carousel'], [class*='recommend'], [class*='p13n']"),
      );
    }
    return rows.filter(
      (el) => cleanText(el.getAttribute("data-asin")) && el.getAttribute("data-removed") !== "true",
    );
  }

  function readAmazonRow(card, region) {
    const asin = cleanText(card.getAttribute("data-asin")).toUpperCase();
    if (!/^[A-Z0-9]{10}$/.test(asin)) return null;
    const title = extractAmazonCardTitle(card);
    if (!title) return null;

    const listedPrice =
      parsePrice(card.getAttribute("data-price")) ??
      firstPrice(card, [".sc-product-price", ".sc-price", ".apexPriceToPay .a-offscreen", ".a-price .a-offscreen"]);

    let couponText = null;
    for (const el of queryAll(card, ".sc-coupon-badge, [class*='coupon'], .a-color-success")) {
      couponText = couponFromText(el.textContent);
      if (couponText) break;
    }

    const qtySelect = queryOne(card, "select[name='quantity'], input[name='quantity'], .sc-quantity-textfield");
    const qtyVal = card.getAttribute("data-quantity") || (qtySelect ? qtySelect.value : "1");

    return {
      asin,
      region,
      currency: currencyForRegion(region),
      url: `https://${AMAZON_DOMAINS[region]}/dp/${asin}`,
      title,
      imageUrl: extractBestImageUrl(card, ["img.sc-product-image", ".sc-item-product-image img", "img"]),
      listedPrice,
      couponText,
      quantity: Math.max(1, Number.parseInt(String(qtyVal || "1"), 10) || 1),
      inStock: !OUT_OF_STOCK.test(textOf(card)),
      isPrime: Boolean(queryOne(card, "[aria-label*='Prime'], .a-icon-prime")),
    };
  }

  function readAmazonList(container, region) {
    const rows = amazonRows(container);
    const byAsin = new Map();
    const list = { items: [], rowCount: rows.length, unparsed: 0, units: 0, selectedUnits: 0, deselected: 0 };
    for (const row of rows) {
      const item = readAmazonRow(row, region);
      if (!item) {
        list.unparsed += 1;
        continue;
      }
      list.units += item.quantity;
      if (row.getAttribute("data-isselected") === "0") list.deselected += 1;
      else list.selectedUnits += item.quantity;

      const first = byAsin.get(item.asin);
      if (first) {
        first.quantity += item.quantity;
        first.listedPrice = first.listedPrice ?? item.listedPrice;
      } else {
        byAsin.set(item.asin, item);
        list.items.push(item);
      }
    }
    return list;
  }

  function countInText(text) {
    const match = cleanText(text).match(/(\d{1,4})\s*(?:items?|artikel|articles?|produits?|produkte?)(?![a-zà-ü])/i);
    return match ? Number(match[1]) : null;
  }

  /** "Subtotal (3 items)": Amazon's own count of the units it is adding up. */
  function amazonSubtotalCount(doc) {
    for (const el of queryAll(doc, "[id^='sc-subtotal-label']")) {
      const count = countInText(textOf(el));
      if (count !== null) return count;
    }
    return null;
  }

  const SAVED_WORDS = /saved|later|später|gespeichert|merkzettel|plus tard|de côté|enregistr|sauvegard/i;

  /** "Saved for later (12 items)": Amazon's own count of the saved list. */
  function amazonSavedCount(container) {
    const headings = "h1, h2, h3, h4, .sc-list-caption, [role='heading'], [role='tab'], #sc-saved-cart-list-caption-text";
    for (const el of queryAll(container, headings)) {
      const text = textOf(el);
      if (!SAVED_WORDS.test(text)) continue;
      const bare = text.match(/\(\s*(\d{1,4})\s*\)/);
      const count = countInText(text) ?? (bare ? Number(bare[1]) : null);
      if (count !== null) return count;
    }
    return null;
  }

  const EMPTY_CART = /(?:cart|basket) is empty|einkaufs(?:wagen|korb) ist leer|panier(?: \S+)? est vide/i;
  const EMPTY_SAVED = /no items saved for later|keine artikel[^.]{0,40}(?:gespeichert|für später)|aucun article/i;
  const HIDDEN = ".aok-hidden, .a-hidden, [hidden], [style*='display: none'], [style*='display:none']";

  function cartShowsEmpty(doc) {
    const visible = (el) => !closestOf(el, HIDDEN);
    if (queryAll(doc, ".sc-your-amazon-cart-is-empty, #sc-empty-cart").some(visible)) return true;
    const headings = "#sc-active-cart h1, #sc-active-cart h2, .sc-cart-header h1, .sc-cart-header h2";
    return queryAll(doc, headings).some((el) => visible(el) && EMPTY_CART.test(textOf(el)));
  }

  function amazonSignedOut(doc) {
    const greeting =
      queryOne(doc, "#nav-link-accountList-nav-line-1") || queryOne(doc, "#nav-link-accountList .nav-line-1");
    if (greeting && /sign[\s-]?in|anmelden|identifiez-vous|connectez-vous|se connecter/i.test(textOf(greeting))) {
      return true;
    }
    return Boolean(
      queryOne(
        doc,
        "#sc-active-cart a[href*='/ap/signin'], .sc-your-amazon-cart-is-empty a[href*='/ap/signin'], #sc-empty-cart a[href*='/ap/signin']",
      ),
    );
  }

  /** "signin" or "robot_check" when Amazon is showing something else than the page asked for. */
  function detectAmazonBlock(doc, href) {
    const url = parseUrl(href);
    if ((url && /\/(?:ap\/signin|ax\/claim)/i.test(url.pathname)) || queryOne(doc, "form[name='signIn']")) {
      return "signin";
    }
    if (queryOne(doc, "form[action*='validateCaptcha'], #captchacharacters")) return "robot_check";
    if (/robot check/i.test(doc.title || "")) return "robot_check";
    if (!queryOne(doc, "#sc-active-cart") && !queryOne(doc, "#productTitle") && doc.body) {
      const robot =
        /enter the characters you see|type the characters you see|make sure you(?:'|’)re not a robot|geben sie die (?:unten )?(?:angezeigten )?zeichen|saisissez les caractères/i;
      if (robot.test(textOf(doc.body))) return "robot_check";
    }
    return null;
  }

  function parseAmazonCartPage(doc, hostname) {
    const region = regionFromHost(hostname);
    const activeContainer = queryOne(doc, "#sc-active-cart");
    const savedContainer = queryOne(doc, "#sc-saved-cart");
    const signedOut = amazonSignedOut(doc);
    const cart = readAmazonList(activeContainer, region);
    const saved = readAmazonList(savedContainer, region);
    const subtotal = amazonSubtotalCount(doc);
    const savedTotal = savedContainer ? amazonSavedCount(savedContainer) : null;
    const emptyCart = cart.rowCount === 0 && cartShowsEmpty(doc);
    const emptySaved = Boolean(savedContainer) && saved.rowCount === 0 && EMPTY_SAVED.test(textOf(savedContainer));

    // Complete means Amazon's own count agrees with what was read. Anything unknown is incomplete,
    // because the server archives whatever a complete list no longer holds.
    let cartComplete = false;
    if (!signedOut && (activeContainer || emptyCart)) {
      if (cart.rowCount === 0) {
        cartComplete = emptyCart || subtotal === 0;
      } else if (cart.unparsed === 0 && cart.selectedUnits === subtotal) {
        // The subtotal skips unticked rows, so then the header's cart count has to agree as well.
        cartComplete =
          cart.deselected === 0 || parseNumber(textOf(queryOne(doc, "#nav-cart-count"))) === cart.units;
      }
    }
    let savedComplete = false;
    if (!signedOut && savedContainer) {
      savedComplete =
        saved.rowCount === 0
          ? emptySaved || savedTotal === 0
          : saved.unparsed === 0 && saved.rowCount === savedTotal;
    }

    return {
      region,
      signedOut,
      syncCart: cart.items.length > 0 || cartComplete,
      syncSaved: saved.items.length > 0 || savedComplete,
      cart: cart.items,
      savedForLater: saved.items,
      complete: { cart: cartComplete, saved: savedComplete },
      hasSaved: Boolean(savedContainer),
      seen: { saved: saved.rowCount - saved.unparsed, savedTotal },
    };
  }

  /** Whether waiting longer for a cart page can still add anything. */
  function cartSettled(parsed, elapsedMs) {
    if (parsed.signedOut) return true;
    // A page without a saved list gets a moment in case it is still on its way.
    const savedDone = parsed.hasSaved ? parsed.complete.saved : elapsedMs >= 3000;
    return parsed.complete.cart && savedDone;
  }

  /** Changes when the set of items, a quantity, a price or completeness changes. */
  function cartSignature(parsed) {
    const rows = (items) =>
      (items || [])
        .map((i) => `${i.asin}:${i.quantity}:${i.listedPrice ?? ""}`)
        .sort()
        .join(",");
    const complete = parsed.complete || {};
    return [parsed.region, rows(parsed.cart), rows(parsed.savedForLater), Boolean(complete.cart), Boolean(complete.saved)].join("|");
  }

  function parseAmazonProductPage(doc, href, hostname) {
    const urlMatch = String(href || "").match(ASIN_PATH);
    if (!urlMatch) return null;
    const asin = urlMatch[1].toUpperCase();
    const titleEl = queryOne(doc, "#productTitle");
    const title = sanitizeTitle(titleEl ? titleEl.textContent : doc.title);
    const listedPrice = firstPrice(doc, [
      "#corePriceDisplay_desktop_feature_div .priceToPay .a-offscreen",
      "#corePriceDisplay_desktop_feature_div .a-price .a-offscreen",
      "#corePrice_feature_div .a-price .a-offscreen",
      ".apexPriceToPay .a-offscreen",
      "#priceblock_ourprice",
      "#priceblock_dealprice",
    ]);
    let couponText = null;
    for (const el of queryAll(doc, "[id^='couponTextpctch'], .couponLabelText")) {
      couponText = couponFromText(el.textContent);
      if (couponText) break;
    }

    return {
      marketplace: "amazon",
      region: regionFromHost(hostname),
      asin,
      url: `https://${hostname}/dp/${asin}`,
      title: title || `Amazon Item ${asin}`,
      imageUrl: extractBestImageUrl(doc, ["#landingImage", "#imgBlkFront"]),
      listedPrice,
      couponText,
      inStock: !OUT_OF_STOCK.test(textOf(queryOne(doc, "#availability"))),
      isPrime: Boolean(queryOne(doc, "#prime_benefit, [aria-label='Amazon Prime']")),
    };
  }

  // ---------- eBay ----------

  function detectEbayBlock(doc, href) {
    const url = parseUrl(href);
    if (url && /^signin\./i.test(url.hostname)) return "signin";
    if (url && /\/splashui\//i.test(url.pathname)) return "robot_check";
    if (queryOne(doc, "#captcha_form")) return "robot_check";
    if (/pardon our interruption|security measure|sicherheitsma(?:ß|ss)nahme|mesure de sécurité/i.test(doc.title || "")) {
      return "robot_check";
    }
    return null;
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

  function findEnclosingEbayCard(linkEl) {
    let best = linkEl;
    let cur = linkEl ? linkEl.parentElement : null;
    for (let depth = 0; depth < 6 && cur; depth++) {
      const tag = String(cur.tagName || "").toUpperCase();
      if (tag === "MAIN" || tag === "BODY" || tag === "HTML") break;
      const ids = extractDistinctEbayItemIds(cur);
      if (ids.size > 1) break;
      best = cur;
      const text = cleanText(cur.textContent);
      if (/(?:[$£€]\s*\d|\d\s*€|EUR\s*\d)/.test(text) && text.length > 20) {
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
    return Boolean(
      closestOf(
        el,
        "footer, nav, header, [class*='carousel'], [class*='merch'], [class*='recommend'], [class*='similar'], [class*='sponsored']",
      ),
    );
  }

  const IGNORED_EBAY_ACTION_TITLE_RE =
    /^(?:view relisted item|view similar items?|sell one like this|shop on ebay|sponsored)$/i;

  const PRICE_IN_TEXT =
    /(?:(?:C|CA|US|AU)\s*)?[$£€]\s*\d[\d.,\u00a0\u202f]*|\bEUR\s*\d[\d.,]*|\d[\d.,\u00a0\u202f]*\s*(?:€|EUR\b)/;

  function extractEbayCardFields(card, itemId, region, domain) {
    let title = sanitizeTitle(
      textOf(
        queryOne(
          card,
          ".s-card__title, .s-item__title, .item-title, .m-item-title, [role='heading'], [class*='item-title'], [class*='title'], h2, h3",
        ),
      ),
    );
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

    const priceEl = queryOne(card, ".s-card__price, .s-item__price, .item-price, .m-item-price, [class*='price']");
    let listedPrice = parsePrice(priceEl ? priceEl.textContent : null);
    const fullText = cleanText(card.textContent);
    if (listedPrice === null) {
      // The raw text keeps the no-break spaces that group thousands.
      const moneyMatch = String(card.textContent || "").match(PRICE_IN_TEXT);
      if (moneyMatch) listedPrice = parsePrice(moneyMatch[0].replace(/^[^\d]+/, ""));
    }

    let shippingCost = 0;
    const shipText = textOf(
      queryOne(card, ".s-card__shipping, .s-item__shipping, .item-shipping, [class*='shipping'], [class*='logistics']"),
    );
    if (shipText) {
      shippingCost = FREE_WORD.test(shipText) ? 0 : (parseMoney(shipText) ?? 0);
    } else if (fullText) {
      const free =
        /(?:free|kostenloser?)\s+(?:international\s+)?(?:shipping|delivery|versand)|livraison gratuite|gratis versand/i;
      if (!free.test(fullText)) {
        const shipMatch = fullText.match(
          /\+\s*(?:CA|US|AU|C)?\s*(?:[$£€]|EUR)?\s*(\d+(?:[.,]\d{2})?)\s*(?:€|EUR)?\s*(?:shipping|delivery|versand|(?:de )?livraison)/i,
        );
        if (shipMatch) shippingCost = parseMoney(shipMatch[1]) ?? 0;
      }
    }

    const condText = textOf(queryOne(card, ".s-card__subtitle, .SECONDARY_INFO, [class*='subtitle']"));
    const conditionLabel = condText && condText.length <= 40 ? condText : null;

    let importCharges = 0;
    const importMatch = fullText.match(
      /(?:import charges|customs|duties)[^0-9]{0,24}(?:CA|US|AU|C)?\s*[$£€]\s*(\d{1,3}(?:,\d{3})*(?:\.\d{2})|\d+\.\d{2}|\d+)/i,
    );
    if (importMatch) {
      importCharges = parseMoney(importMatch[1]) ?? 0;
    } else {
      const revImportMatch = fullText.match(
        /\+\s*(?:CA|US|AU|C)?\s*[$£€]\s*(\d+(?:\.\d{2})?)\s*(?:import|customs|duties)/i,
      );
      if (revImportMatch) importCharges = parseMoney(revImportMatch[1]) ?? 0;
    }

    let sellerLocation = null;
    const locText = textOf(queryOne(card, ".s-item__location, .s-card__location, [class*='itemLocation']"));
    if (locText) sellerLocation = locText.replace(/^from\s+/i, "").trim();
    if (!sellerLocation && fullText) {
      const locMatch = fullText.match(/\bfrom\s+([A-Z][A-Za-z .]{2,28})/);
      if (locMatch) sellerLocation = cleanText(locMatch[1]);
    }

    // "37 sold" counts past sales of a listing that is still for sale.
    const state = fullText
      .replace(title, " ")
      .replace(/\d[\d.,]*\+?\s*sold\b/gi, " ")
      .replace(/\bsold by\b/gi, " ");

    return {
      itemId,
      region,
      currency: currencyForRegion(region),
      url: `https://${domain}/itm/${itemId}`,
      title,
      imageUrl: extractBestImageUrl(card, ["img"]),
      conditionLabel,
      listedPrice,
      shippingCost,
      importCharges,
      sellerLocation,
      isCrossBorder: Boolean(sellerLocation && !/\b(?:canada|ca)\b/i.test(sellerLocation)),
      listingType: /\bbid(?:s)?\b|place bid|current bid/i.test(fullText) ? "auction" : "fixed",
      inStock: !/\bended\b|\bout of stock\b|\bsold\b/i.test(state),
    };
  }

  function parseEbaySearchPage(doc, href, hostname) {
    const region = regionFromHost(hostname);
    const domain = EBAY_DOMAINS[region];

    let query = "";
    let huntId = null;
    let compareItemId = null;
    let isSoldComp = false;
    const u = parseUrl(href || `https://${domain}/sch/i.html`);
    if (u) {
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
    }

    const seen = new Set();
    const listings = [];
    const resultsList = queryOne(doc, "ul.srp-results, .srp-results");
    const rawChildren =
      resultsList && resultsList.children && resultsList.children.length
        ? [...resultsList.children]
        : typeof doc.querySelectorAll === "function"
          ? [...doc.querySelectorAll(".srp-results li.s-card, .srp-results li.s-item, ul.srp-results > li")]
          : [];

    for (const card of rawChildren) {
      const cls = String((typeof card.getAttribute === "function" ? card.getAttribute("class") : "") || card.className || "");
      const rawText = cleanText(card.textContent || "");

      // Stop at eBay's "Results matching fewer words" divider: what follows is a different search.
      if (
        /REWRITE_START|srp-river-answer--REWRITE/i.test(cls) ||
        /results matching fewer words|showing results for|no exact matches found|ergebnisse für weniger suchbegriffe|résultats correspondant à moins de mots/i.test(
          rawText,
        )
      ) {
        break;
      }

      if (isIgnoredEbayChrome(card)) continue;

      // Skip sponsored cards inside the main results list
      const sponsorTag = queryOne(card, ".s-item__title--tag, .s-card__attribute-row, [class*='sponsored']");
      if (sponsorTag && /\bsponsored\b|gesponsert|sponsorisé/i.test(textOf(sponsorTag))) continue;

      const linkEl = queryOne(card, "a[href*='/itm/']");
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
      // True once the page is recognisably a results page, so "no listings" means none were found.
      resultsPage: Boolean(resultsList || listings.length || queryOne(doc, ".srp-controls")),
    };
  }

  const WATCH_TOTAL =
    /^(?:all(?: items)?|watchlist|watching|alle(?: artikel)?|tous(?: les (?:objets|articles))?|beobachtungsliste|beobachtete artikel|objets suivis|articles suivis|liste de suivi)\s*\(\s*(\d[\d.,]*)\s*\)$/i;
  const WATCH_RANGE = /\d+\s*(?:-|\u2013|to|bis|à)\s*\d+\s+(?:of|von|sur)\s+(\d[\d.,]*)/i;
  const EMPTY_WATCHLIST =
    /not watching any items|watchlist is empty|no items in your watchlist|beobachte(?:n|st)(?: sie| du)?(?: noch)? keine artikel|sie beobachten keine artikel|vous ne suivez(?: encore)? aucun|liste de suivi est vide/i;

  function ebayWatchTotal(doc) {
    const labels = "h1, h2, [role='tab'], [class*='tab'], [class*='chip'], [class*='filter'] a, [class*='filter'] button";
    for (const el of queryAll(doc, labels)) {
      const match = textOf(el).match(WATCH_TOTAL);
      if (match) return Number(match[1].replace(/[.,]/g, ""));
    }
    for (const el of queryAll(doc, "[class*='pagination'], [class*='summary']")) {
      const match = textOf(el).match(WATCH_RANGE);
      if (match) return Number(match[1].replace(/[.,]/g, ""));
    }
    return null;
  }

  function ebayHasMorePages(doc) {
    const next = queryAll(doc, "[class*='pagination'] [class*='next'], a[rel='next']");
    if (next.some((el) => el.getAttribute("aria-disabled") !== "true")) return true;
    return queryAll(doc, "[class*='pagination'] li").length > 1;
  }

  function parseEbayWatchlistPage(doc, hostname) {
    const region = regionFromHost(hostname);
    const domain = EBAY_DOMAINS[region];
    const seen = new Set();
    const watchlist = [];

    const cardSelectors =
      "[data-itemid], .m-item, .m-item-card, .watch-item-row, li[id^='item'], [class*='watchlist-item'], [class*='item-card']";
    const cards = typeof doc.querySelectorAll === "function" ? doc.querySelectorAll(cardSelectors) : [];

    for (const card of cards) {
      if (isIgnoredEbayChrome(card)) continue;
      const linkEl = queryOne(card, "a[href*='/itm/']");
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
      const rootScope = queryOne(doc, "main, #mainContent, .m-container, [role='main']") || doc;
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

        const card = findEnclosingEbayCard(linkEl);
        const extracted = extractEbayCardFields(card, itemId, region, domain);
        if (extracted && (extracted.listedPrice !== null || extracted.imageUrl)) {
          watchlist.push(extracted);
        }
      }
    }

    // The watchlist comes in pages. Only a page that shows all of it may archive what is missing.
    const total = ebayWatchTotal(doc);
    const complete =
      watchlist.length === 0
        ? total === 0 || EMPTY_WATCHLIST.test(textOf(doc.body))
        : total === watchlist.length && !ebayHasMorePages(doc);

    return { region, watchlist, total, archiveMissing: complete };
  }

  function parseEbayItemPage(doc, href, hostname) {
    const idMatch = String(href || "").match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
    if (!idMatch) return null;
    const itemId = idMatch[1];
    const titleEl = queryOne(doc, "h1.x-item-title__mainTitle, #itemTitle");
    const title = sanitizeTitle(titleEl ? titleEl.textContent : doc.title);
    const priceEl = queryOne(doc, ".x-price-primary span, #prcIsum, #mm-saleDscPrc");
    const shipText = textOf(queryOne(doc, ".ux-labels-values--shipping .ux-textspans"));

    return {
      marketplace: "ebay",
      region: regionFromHost(hostname),
      itemId,
      url: `https://${hostname}/itm/${itemId}`,
      title: title || `eBay Item ${itemId}`,
      imageUrl: extractBestImageUrl(doc, [".ux-image-carousel-item img", "#icImg"]),
      listedPrice: parsePrice(priceEl ? priceEl.textContent : null),
      shippingCost: FREE_WORD.test(shipText) ? 0 : (parseMoney(shipText) ?? 0),
      listingType: queryOne(doc, "[data-testid='x-bid-action'], #bidBtn_btn") ? "auction" : "fixed",
      inStock: !/listing has ended|out of stock/i.test(textOf(doc.body)),
    };
  }

  const api = {
    AMAZON_DOMAINS,
    EBAY_DOMAINS,
    cleanText,
    sanitizeTitle,
    isPlaceholderImageUrl,
    parseMoney,
    parsePrice,
    couponFromText,
    regionFromHost,
    isRegion,
    amazonCartUrl,
    pageKind,
    amazonSignedOut,
    detectAmazonBlock,
    detectEbayBlock,
    parseAmazonCartPage,
    cartSettled,
    cartSignature,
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
