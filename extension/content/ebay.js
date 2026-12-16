(function () {
  const parsers = globalThis.VantageParsers;
  if (!parsers) return;

  function isWatchlistPage() {
    return /watchlist/i.test(window.location.pathname);
  }

  function syncWatchlist(force) {
    const payload = parsers.parseEbayWatchlistPage(document, window.location.hostname);
    return chrome.runtime.sendMessage({
      type: "SYNC_EBAY",
      force: Boolean(force),
      payload,
    });
  }

  if (isWatchlistPage()) {
    setTimeout(() => {
      syncWatchlist(false).catch(() => {});
    }, 1400);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "FORCE_SYNC_PAGE") {
      if (isWatchlistPage()) {
        syncWatchlist(true).then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      const product = parsers.parseEbayItemPage(document, window.location.href, window.location.hostname);
      if (!product) {
        sendResponse({ ok: false, error: "Open your eBay Watchlist or an item page to sync" });
        return false;
      }
      chrome.runtime
        .sendMessage({ type: "TRACK_ITEM", payload: product })
        .then(sendResponse)
        .catch((err) => sendResponse({ ok: false, error: String(err) }));
      return true;
    }
    return false;
  });
})();
