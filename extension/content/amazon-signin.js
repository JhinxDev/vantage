// Runs on Amazon's sign-in pages only, so a background cart check can stop there.
// It reads nothing from the page and touches nothing on it.
chrome.runtime.sendMessage({ type: "SHOP_BLOCKED", shop: "amazon", reason: "signin" }).catch(() => {});
