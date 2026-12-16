(function () {
  const parsers = globalThis.VantageParsers;
  if (!parsers) return;

  function isCartPage() {
    return /\/(cart|gp\/cart)/.test(window.location.pathname);
  }

  function syncCart(force) {
    const payload = parsers.parseAmazonCartPage(document, window.location.hostname);
    if (!payload.syncCart && !payload.syncSaved) {
      return Promise.resolve({ ok: false, error: "Amazon cart containers not found on this page" });
    }
    return chrome.runtime.sendMessage({
      type: "SYNC_AMAZON",
      force: Boolean(force),
      payload,
    });
  }

  if (isCartPage()) {
    setTimeout(() => {
      syncCart(false).catch(() => {});
    }, 1200);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg && msg.type === "FORCE_SYNC_PAGE") {
      if (isCartPage()) {
        syncCart(true).then(sendResponse).catch((err) => sendResponse({ ok: false, error: String(err) }));
        return true;
      }
      const product = parsers.parseAmazonProductPage(document, window.location.href, window.location.hostname);
      if (!product) {
        sendResponse({ ok: false, error: "Open an Amazon Cart or product page to sync" });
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
