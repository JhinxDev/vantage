(function () {
  const parsers = globalThis.VantageParsers;
  if (!parsers) return;

  const SETTLE_LIMIT_MS = 8000;
  const SETTLE_STEP_MS = 500;
  const QUIET_MS = 1500;
  const MAX_DELAY_MS = 6000;

  let sentSignature = null;
  let sending = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const pageKind = () => parsers.pageKind(window.location.href).kind;
  const block = () => parsers.detectAmazonBlock(document, window.location.href);
  const readCart = () => parsers.parseAmazonCartPage(document, window.location.hostname);

  async function send(message) {
    try {
      return await chrome.runtime.sendMessage(message);
    } catch {
      return { ok: false, error: "The extension was updated. Reload this page and try again." };
    }
  }

  // Amazon fills in the saved list as it comes into view. Only used in the tab the extension opened.
  function showSavedList() {
    const saved = document.querySelector("#sc-saved-cart");
    if (saved) (saved.lastElementChild || saved).scrollIntoView({ block: "end" });
  }

  async function waitForLists(scroll) {
    const started = Date.now();
    for (;;) {
      const elapsed = Date.now() - started;
      if (parsers.cartSettled(readCart(), elapsed) || elapsed >= SETTLE_LIMIT_MS) return;
      if (scroll) showSavedList();
      await sleep(SETTLE_STEP_MS);
    }
  }

  async function syncCart(force) {
    const cart = readCart();
    if (!cart.syncCart && !cart.syncSaved) {
      return {
        ok: false,
        error: cart.signedOut
          ? "Sign in to Amazon, then sync your cart."
          : "No cart items found yet. Wait for the page to load, then try again.",
      };
    }
    sentSignature = parsers.cartSignature(cart);
    return send({ type: "SYNC_AMAZON", force, payload: cart });
  }

  function watchCart() {
    let timer = null;
    let firstChangeAt = 0;

    async function check() {
      firstChangeAt = 0;
      if (!chrome.runtime?.id) {
        observer.disconnect();
        return;
      }
      if (sending) {
        schedule();
        return;
      }
      if (block()) return;
      const cart = readCart();
      if (!cart.syncCart && !cart.syncSaved) return;
      if (parsers.cartSignature(cart) === sentSignature) return;
      sending = true;
      try {
        await syncCart(false);
      } finally {
        sending = false;
      }
    }

    // Waits for the page to go quiet, but a page that never does is still read every few seconds.
    function schedule() {
      const now = Date.now();
      if (!firstChangeAt) firstChangeAt = now;
      clearTimeout(timer);
      timer = setTimeout(check, Math.max(0, Math.min(QUIET_MS, firstChangeAt + MAX_DELAY_MS - now)));
    }

    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-quantity", "data-price", "data-removed", "data-isselected"],
    });
  }

  async function start() {
    const blocked = block();
    if (blocked) {
      await send({ type: "SHOP_BLOCKED", shop: "amazon", reason: blocked });
      return;
    }
    if (pageKind() !== "amazon_cart") return;
    const hello = await send({
      type: "PAGE_SEEN",
      region: parsers.regionFromHost(window.location.hostname),
      signedOut: parsers.amazonSignedOut(document),
    });
    if (hello?.stop) return;
    const background = Boolean(hello?.background);
    await waitForLists(background);
    await syncCart(background);
    watchCart();
  }

  async function syncCurrentPage() {
    if (block()) {
      return { ok: false, error: "Amazon is showing a sign-in or a robot check. Finish it yourself, then try again." };
    }
    if (pageKind() === "amazon_cart") {
      await waitForLists(false);
      return syncCart(true);
    }
    const product = parsers.parseAmazonProductPage(document, window.location.href, window.location.hostname);
    if (!product) return { ok: false, error: "Open your Amazon cart or a product page to sync it." };
    return send({ type: "TRACK_ITEM", payload: product });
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

  start().catch(() => {});
})();
