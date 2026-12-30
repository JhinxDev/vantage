(function () {
  const parsers = globalThis.VantageParsers;
  if (!parsers) return;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const pageKind = () => parsers.pageKind(window.location.href).kind;
  const block = () => parsers.detectEbayBlock(document, window.location.href);
  const readWatchlist = () => parsers.parseEbayWatchlistPage(document, window.location.hostname);
  const readSearch = () => parsers.parseEbaySearchPage(document, window.location.href, window.location.hostname);

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      return { ok: false, error: "The extension was updated. Reload this page and try again." };
    }
  }

  const reportBlock = (reason) => send({ type: "SHOP_BLOCKED", shop: "ebay", reason });

  function autoSyncWatchlist() {
    let done = false;
    let debounce = null;
    let observer = null;

    const stop = () => {
      observer?.disconnect();
      observer = null;
    };
    const attempt = () => {
      if (done) return;
      const payload = readWatchlist();
      if (payload.watchlist.length === 0 && !payload.archiveMissing) return;
      done = true;
      stop();
      send({ type: "SYNC_EBAY", force: false, payload });
    };

    for (const waitMs of [1400, 3500, 7000]) setTimeout(attempt, waitMs);
    observer = new MutationObserver(() => {
      clearTimeout(debounce);
      debounce = setTimeout(attempt, 600);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(stop, 9000);
  }

  // For searches Vantage opened itself: a saved hunt or a comparison.
  async function autoSendSearch() {
    for (const waitMs of [1500, 2500, 3000]) {
      await sleep(waitMs);
      const blocked = block();
      if (blocked) return reportBlock(blocked);
      const page = readSearch();
      if (page.listings.length > 0) return send({ type: "INGEST_EBAY_SEARCH", payload: page });
    }
    // "Nothing found" is only reported for a comparison, and only from a real results page.
    const page = readSearch();
    if (page.compareItemId && page.resultsPage) return send({ type: "INGEST_EBAY_SEARCH", payload: page });
    return null;
  }

  async function syncCurrentPage() {
    if (block()) return { ok: false, error: "eBay is showing a check. Finish it yourself, then try again." };
    const kind = pageKind();
    if (kind === "ebay_watchlist") {
      const payload = readWatchlist();
      if (payload.watchlist.length === 0 && !payload.archiveMissing) {
        return { ok: false, error: "No Watchlist items found yet. Wait for the page to load, then try again." };
      }
      return send({ type: "SYNC_EBAY", force: true, payload });
    }
    if (kind === "ebay_search") {
      const payload = readSearch();
      if (payload.listings.length === 0) return { ok: false, error: "No priced eBay listings found on this page yet." };
      return send({ type: "INGEST_EBAY_SEARCH", payload });
    }
    const item = parsers.parseEbayItemPage(document, window.location.href, window.location.hostname);
    if (!item) return { ok: false, error: "Open your eBay Watchlist, a search or an item page to sync it." };
    return send({ type: "TRACK_ITEM", payload: item });
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "PAGE_INFO") {
      sendResponse({ ok: true, blocked: block() });
      return false;
    }
    if (msg?.type !== "FORCE_SYNC_PAGE") return false;
    syncCurrentPage().then(sendResponse, () =>
      sendResponse({ ok: false, error: "This page could not be read. Reload it and try again." }),
    );
    return true;
  });

  const blocked = block();
  if (blocked) {
    reportBlock(blocked);
  } else if (pageKind() === "ebay_watchlist") {
    autoSyncWatchlist();
  } else if (pageKind() === "ebay_search") {
    const page = readSearch();
    if (page.huntId || page.compareItemId) autoSendSearch().catch(() => {});
  }
})();
