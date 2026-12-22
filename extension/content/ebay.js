(function () {
  const parsers = globalThis.VantageParsers;
  if (!parsers) return;

  function isWatchlistPage() {
    const target = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    return /watchlist/i.test(target);
  }

  function isSearchPage() {
    return /^\/sch\//i.test(window.location.pathname);
  }

  function collectWatchlist() {
    return parsers.parseEbayWatchlistPage(document, window.location.hostname);
  }

  function collectSearchResults() {
    return parsers.parseEbaySearchPage(document, window.location.href, window.location.hostname);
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

  function syncSearchResults(force) {
    const payload = collectSearchResults();
    if (payload.listings.length === 0) {
      if (!force && payload.compareItemId) {
        return chrome.runtime.sendMessage({
          type: "INGEST_EBAY_SEARCH",
          force: false,
          payload,
        });
      }
      return Promise.resolve({
        ok: false,
        error: "No priced eBay listings found on this search page yet.",
      });
    }
    return chrome.runtime.sendMessage({
      type: "INGEST_EBAY_SEARCH",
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
  } else if (isSearchPage()) {
    const initial = collectSearchResults();
    if (initial.huntId || initial.compareItemId) {
      setTimeout(() => {
        syncSearchResults(false).catch(() => {});
      }, 1500);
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
      if (isSearchPage()) {
        syncSearchResults(true)
          .then(sendResponse)
          .catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      const product = parsers.parseEbayItemPage(document, window.location.href, window.location.hostname);
      if (!product) {
        sendResponse({ ok: false, error: "Open your eBay Watchlist, a search results page, or an item page to sync" });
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
