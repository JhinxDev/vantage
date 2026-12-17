(function () {
  const parsers = globalThis.VantageParsers;
  if (!parsers) return;

  function isWatchlistPage() {
    const target = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    return /watchlist/i.test(target);
  }

  function collectWatchlist() {
    return parsers.parseEbayWatchlistPage(document, window.location.hostname);
  }

  function syncWatchlist(force) {
    const payload = collectWatchlist();
    if (!force && payload.watchlist.length === 0 && !payload.archiveMissing) {
      return Promise.resolve({ ok: true, skippedEmpty: true });
    }
    if (force && payload.watchlist.length === 0 && !payload.archiveMissing) {
      return Promise.resolve({
        ok: false,
        error: "Found 0 watchlist items on this page — wait for items to load or open an item page.",
      });
    }
    return chrome.runtime.sendMessage({
      type: "SYNC_EBAY",
      force: Boolean(force),
      payload,
    });
  }

  if (isWatchlistPage()) {
    let autoSynced = false;
    let debounceTimer = null;
    let observer = null;

    const tryAutoSync = () => {
      if (autoSynced) return;
      const payload = collectWatchlist();
      if (payload.watchlist.length > 0 || payload.archiveMissing) {
        autoSynced = true;
        if (observer) {
          observer.disconnect();
          observer = null;
        }
        chrome.runtime
          .sendMessage({
            type: "SYNC_EBAY",
            force: false,
            payload,
          })
          .catch(() => {});
      }
    };

    for (const delay of [1400, 3500, 7000]) {
      setTimeout(tryAutoSync, delay);
    }

    if (typeof MutationObserver !== "undefined" && document.body) {
      observer = new MutationObserver(() => {
        if (autoSynced) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(tryAutoSync, 600);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      setTimeout(() => {
        if (observer) {
          observer.disconnect();
          observer = null;
        }
      }, 9000);
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "FORCE_SYNC_PAGE") {
      if (isWatchlistPage()) {
        syncWatchlist(true)
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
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
