// The words the popup shows, worked out from stored state. Pure, so Node can test them.
(function (root) {
  "use strict";

  const isNode = typeof module !== "undefined" && module.exports;
  const parsers = isNode ? require("./parsers.js") : root.VantageParsers;
  const { compareVersions } = isNode ? require("./background-core.js") : root.VantageWorker;

  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const shop = (domain) => String(domain || "").replace(/^www\./, "");

  function ageText(iso, now = Date.now()) {
    const ms = now - Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const minutes = Math.floor(ms / 60_000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${plural(minutes, "minute")} ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${plural(hours, "hour")} ago`;
    return `${plural(Math.floor(hours / 24), "day")} ago`;
  }

  function lastSyncView(last, now = Date.now()) {
    if (!last?.at) {
      return {
        headline: "Nothing synced yet",
        detail: "Your Cart and Watchlist sync when you open them.",
      };
    }
    const age = ageText(last.at, now);
    // Entries written by 0.5 have no kind.
    if (!last.kind) return { headline: `Synced ${age}`, detail: last.summary || "" };
    if (last.kind === "product") {
      const unreadable = last.prices ? "" : " No price could be read on its page.";
      return { headline: `1 product tracked, ${age}`, detail: `${last.title || "Product"}.${unreadable}` };
    }
    if (last.kind === "ebay_search") {
      return { headline: `${plural(last.items, "eBay result")} saved, ${age}`, detail: `From ${shop(last.domain)}.` };
    }

    const detail = [];
    if (last.kind === "cart") {
      const lists = [last.syncCart && "Cart", last.syncSaved && "Saved for later"].filter(Boolean).join(" and ");
      detail.push(`From your ${lists || "Cart"} on ${shop(last.domain)}${last.background ? ", checked in the background" : ""}.`);
    } else {
      detail.push(`From your Watchlist on ${shop(last.domain)}.`);
    }
    const unread = last.items - last.prices;
    if (unread > 0) detail.push(`${plural(unread, "item")} had no readable price.`);
    if (last.added) detail.push(`${last.added} new.`);
    if (last.archived) detail.push(`${last.archived} archived.`);
    if (last.kind === "cart") {
      if (last.syncCart && !last.complete?.cart) {
        detail.push("The Cart could not be counted in full, so nothing was archived from it.");
      }
      if (last.syncSaved && !last.complete?.saved) {
        const loaded = last.seen?.savedTotal ? `loaded ${last.seen.saved} of ${last.seen.savedTotal}` : "may not have loaded in full";
        detail.push(`Saved for later ${loaded}, so nothing was archived from it.`);
      }
    } else if (!last.complete) {
      detail.push("eBay did not show the whole list, so nothing was archived.");
    }
    return { headline: `${plural(last.prices, "price")}, ${age}`, detail: detail.join(" ") };
  }

  function connectionView(server, extensionVersion) {
    const view = (tone, label, notice = "", action = null) => ({ tone, label, notice, action });
    switch (server?.state) {
      case "connected": {
        const newer = compareVersions(server.version, extensionVersion) > 0;
        return view(
          newer ? "warn" : "ok",
          `Connected to Vantage ${server.version}`,
          newer
            ? `This extension is ${extensionVersion}, older than your server. Download the new one in Vantage, Settings, Browser extension.`
            : "",
        );
      }
      case "not_setup":
        return view("muted", "Not set up");
      case "unreachable":
        return view("danger", "Server not reachable", server.error, "retry");
      case "token_refused":
        return view(
          "danger",
          "Token refused",
          "Copy the current token from Vantage, Settings, Browser extension, and save it under Connection.",
          "retry",
        );
      case "old_server":
        return view("warn", "Server needs an update", server.error, "retry");
      case "server_problem":
        return view("warn", "Server has a problem", server.error, "retry");
      case "no_access":
        return view("warn", "Access not allowed yet", server.error, "allow");
      default:
        return view("muted", "Checking the server");
    }
  }

  const TAB_LABELS = {
    amazon_cart: "Sync this cart",
    amazon_product: "Track this product",
    ebay_watchlist: "Sync watchlist",
    ebay_item: "Track this product",
    ebay_search: "Save these eBay results",
  };

  function tabAction(kind, { connected, answered, blocked }) {
    const label = TAB_LABELS[kind];
    const off = (reason) => ({ label: label || "Sync this page", disabled: true, reason });
    if (!label) return off("Open a cart, product or Watchlist page first.");
    if (!connected) return off("Fix the connection first.");
    if (!answered) return off("Reload this page, then open Vantage again.");
    if (blocked) return off("This page is a sign-in or a robot check. Finish it yourself, then reload.");
    return { label, disabled: false, reason: "" };
  }

  function cartCheckView({ settings, marketplace, checking, compare, lastCheck, checkBlocked }, now = Date.now()) {
    const domain = marketplace?.region ? shop(parsers.AMAZON_DOMAINS[marketplace.region]) : null;
    const needsMarket = !domain || marketplace.from === "choice";
    const base = { needsMarket, button: "check", tone: "muted", cartRegion: marketplace?.region || null };
    if (checkBlocked) {
      const what = checkBlocked.reason === "signin" ? "asked you to sign in" : "showed a robot check";
      return {
        ...base,
        button: "open",
        tone: "warn",
        note: `Amazon ${what}, so checks are paused. Open your cart yourself to restart them.`,
      };
    }
    if (checking) return { ...base, button: "busy", note: "Checking your cart." };
    if (!domain) return { ...base, note: "Choose your Amazon below, or open your cart once." };
    if (compare?.running) return { ...base, note: "You can check again when the eBay comparison is done." };
    if (lastCheck && !lastCheck.ok && !lastCheck.resolved) {
      return { ...base, tone: "danger", note: `Last check, ${ageText(lastCheck.at, now)}: ${lastCheck.error}` };
    }
    if (lastCheck?.ok) return { ...base, note: `Checked ${domain} ${ageText(lastCheck.at, now)}.` };
    const how = settings?.cartCheckHours ? "While the browser is open, it opens" : "Opens";
    return { ...base, note: `${how} ${domain} in a background tab, reads your cart and closes the tab.` };
  }

  /** What to say after the button for the current page was pressed. */
  function resultText(result) {
    if (!result?.ok) return result?.error || "That did not work. Reload the page and try again.";
    const summary = result.summary;
    if (!summary) return "Already sent. Nothing has changed since.";
    if (summary.kind === "product") {
      return summary.prices ? "Now tracked in Vantage." : "Tracked. No price could be read on this page.";
    }
    if (summary.kind === "ebay_search") return `Saved ${plural(summary.items, "eBay result")}.`;
    return `Sent ${plural(summary.prices, "price")} to Vantage.`;
  }

  const api = { ageText, lastSyncView, connectionView, tabAction, cartCheckView, resultText };

  if (isNode) {
    module.exports = api;
  } else {
    root.VantagePopupView = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
