// Everything the service worker does. background.js only connects it to Chrome's events and the
// tests drive it with a fake chrome object. The worker can be stopped at any time, so anything
// that must outlive it is kept in storage.
(function (root) {
  "use strict";

  const parsers =
    typeof module !== "undefined" && module.exports ? require("./parsers.js") : root.VantageParsers;

  const MIN_SERVER_VERSION = "0.6.0";
  const LIMITS = {
    requestMs: 20_000,
    retryMs: 1_000,
    autoSyncMs: 2 * 60_000,
    checkMs: 45_000,
    compareWaitMs: 13_000,
    compareGapMs: 1_500,
    serverCacheMs: 10 * 60_000,
  };
  const CHECK_ALARM = "vantage-cart-check";
  const WATCHDOG_ALARM = "vantage-watchdog";
  const CHECK_HOURS = [0, 6, 12, 24];
  const HOUR_MS = 3_600_000;
  const STALE_MINUTES = 3 * 24 * 60;
  const BACKGROUND_COMPARE_LIMIT = 12;
  const MANUAL_COMPARE_LIMIT = 40;

  function compareVersions(a, b) {
    const parts = (v) =>
      String(v || "")
        .split(/[.+-]/)
        .map((n) => Number.parseInt(n, 10) || 0);
    const x = parts(a);
    const y = parts(b);
    for (let i = 0; i < 3; i++) {
      const diff = (x[i] || 0) - (y[i] || 0);
      if (diff) return Math.sign(diff);
    }
    return 0;
  }

  function normalizeSettings(raw) {
    const hours = Number(raw?.cartCheckHours);
    return {
      cartCheckHours: CHECK_HOURS.includes(hours) ? hours : 0,
      compareWithEbay: Boolean(raw?.compareWithEbay),
      marketplace: parsers.isRegion(raw?.marketplace) ? raw.marketplace : "",
    };
  }

  function failureSentence(status, data) {
    const detail = typeof data?.error === "string" ? data.error.trim() : "";
    if (status === 401) return "The server refused the token. Copy it again from Vantage, Settings, Browser extension.";
    if (status === 403) return "The server refused this request. Check the address under Connection.";
    if (status === 404) {
      return data?.code === "not_found" && detail
        ? detail
        : `This server does not know that request. Update Vantage to ${MIN_SERVER_VERSION} or newer.`;
    }
    if (status === 413) return "That was more than the server accepts at once.";
    if (status >= 500) return "Your Vantage server had a problem. Its log has the details.";
    return detail ? `The server did not accept it: ${detail}` : `The server did not accept it (${status}).`;
  }

  function cutOffMessage(compare) {
    return `The browser paused the extension after ${compare.completed || 0} of ${compare.total || 0}. Start the comparison again.`;
  }

  function createWorker({ chrome, fetch, limits: overrides = {} }) {
    const limits = { ...LIMITS, ...overrides };
    const local = chrome.storage.local;
    const session = chrome.storage.session;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let checkRun = null; // the cart check running in this worker
    let compareRun = null; // the eBay comparison running in this worker
    let keepAliveTimer = null;

    const read = async (area, key) => (await area.get([key]))[key];

    // ---------- Talking to the server ----------

    async function getConfig() {
      const stored = await local.get(["serverUrl", "apiToken"]);
      return {
        serverUrl: String(stored.serverUrl || "").replace(/\/+$/, ""),
        apiToken: String(stored.apiToken || "").trim(),
      };
    }

    async function call(path, { method = "GET", body, auth = true } = {}) {
      const { serverUrl, apiToken } = await getConfig();
      if (!serverUrl || !apiToken) {
        return { ok: false, code: "not_setup", error: "Add your server address and token first." };
      }
      const headers = { accept: "application/json", "x-vantage-extension": chrome.runtime.getManifest().version };
      if (auth) headers.authorization = `Bearer ${apiToken}`;
      if (body !== undefined) headers["content-type"] = "application/json";

      for (let attempt = 0; ; attempt++) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), limits.requestMs);
        let status = 0;
        let data = null;
        let failure = null;
        try {
          const res = await fetch(`${serverUrl}${path}`, {
            method,
            headers,
            body: body === undefined ? undefined : JSON.stringify(body),
            signal: controller.signal,
          });
          status = res.status;
          data = await res.json().catch((error) => {
            if (controller.signal.aborted) throw error;
            return null;
          });
        } catch {
          failure = controller.signal.aborted ? "timeout" : "network";
        } finally {
          clearTimeout(timer);
        }

        if (attempt === 0 && (failure || status === 502 || status === 503 || status === 504)) {
          await sleep(limits.retryMs);
          continue;
        }
        if (failure) {
          return {
            ok: false,
            code: failure,
            error:
              failure === "timeout"
                ? `Your Vantage server did not answer within ${Math.round(limits.requestMs / 1000)} seconds. Try again.`
                : "Could not reach your Vantage server. Check the address and that the server is running.",
          };
        }
        if (status < 200 || status >= 300) {
          return { ok: false, status, code: data?.code, data, error: failureSentence(status, data) };
        }
        if (!data || typeof data !== "object") {
          return {
            ok: false,
            status,
            code: "not_vantage",
            error: "Something answered, but not Vantage. A sign-in page in front of your server can cause this.",
          };
        }
        return { ok: true, status, data };
      }
    }

    async function saveServer(state) {
      const server = { ...state, checkedAt: Date.now() };
      await session.set({ server });
      return server;
    }

    async function hasAccess(serverUrl) {
      if (!chrome.permissions) return true;
      const url = new URL(serverUrl);
      // Match patterns take no port.
      return chrome.permissions.contains({ origins: [`${url.protocol}//${url.hostname}/*`] });
    }

    async function checkServer() {
      const { serverUrl, apiToken } = await getConfig();
      if (!serverUrl || !apiToken) {
        return saveServer({ state: "not_setup", error: "Add your server address and token first." });
      }
      const fail = (state, error, extra) => saveServer({ serverUrl, state, error, ...extra });
      if (!(await hasAccess(serverUrl))) {
        return fail("no_access", `The browser has not allowed the extension to reach ${serverUrl}.`);
      }
      const health = await call("/api/health", { auth: false });
      if (health.data?.name === "vantage" && health.data.status !== "ok") {
        return fail("server_problem", "Your Vantage server reports a problem. Its log has the details.");
      }
      if (!health.ok) return fail("unreachable", health.error);
      if (health.data.name !== "vantage") return fail("unreachable", "Something answered, but not Vantage.");

      const version = String(health.data.version || "");
      if (compareVersions(version, MIN_SERVER_VERSION) < 0) {
        return fail(
          "old_server",
          `Your Vantage server is ${version || "an old version"}. Update it to ${MIN_SERVER_VERSION} or newer, then sync again.`,
          { version },
        );
      }
      const verify = await call("/api/sync/verify");
      if (verify.status === 401) return fail("token_refused", verify.error, { version });
      if (!verify.ok) return fail("unreachable", verify.error, { version });
      await rememberServerRegion(verify.data);
      return saveServer({ serverUrl, state: "connected", version });
    }

    async function rememberServerRegion(data) {
      const region = data?.defaultRegion || data?.region;
      if (parsers.isRegion(region)) await local.set({ serverRegion: region });
    }

    async function usableServer() {
      const server = await read(session, "server");
      const { serverUrl } = await getConfig();
      const recent =
        server?.state === "connected" &&
        server.serverUrl === serverUrl &&
        Date.now() - server.checkedAt < limits.serverCacheMs;
      return recent ? server : checkServer();
    }

    // Every write goes through here, so nothing is sent to an old server: it would archive items
    // that a partly loaded page did not show.
    async function post(path, body) {
      const server = await usableServer();
      if (server.state !== "connected") return { ok: false, code: server.state, error: server.error };
      const result = await call(path, { method: "POST", body });
      const state =
        result.status === 401 ? "token_refused" : result.code === "network" || result.code === "timeout" ? "unreachable" : null;
      if (state) await saveServer({ serverUrl: server.serverUrl, state, error: result.error, version: server.version });
      return result;
    }

    // ---------- Syncing what the pages show ----------

    // Once the cart has been read again, an earlier failed check is old news.
    async function resolveFailedCheck() {
      const lastCheck = await read(local, "lastCheck");
      if (lastCheck && !lastCheck.ok) await local.set({ lastCheck: { ...lastCheck, resolved: true } });
    }

    async function recordSync(summary) {
      await local.set({ lastSync: { at: new Date().toISOString(), ...summary } });
      await local.remove("lastSyncError");
    }

    async function failed(result) {
      await local.set({ lastSyncError: { at: new Date().toISOString(), error: result.error } });
      return result;
    }

    async function sentRecently(key, signature) {
      const last = (await read(session, "autoSync"))?.[key];
      return Boolean(last && last.signature === signature && Date.now() - last.at < limits.autoSyncMs);
    }

    async function rememberSent(key, signature) {
      const sent = (await read(session, "autoSync")) || {};
      await session.set({ autoSync: { ...sent, [key]: { at: Date.now(), signature } } });
    }

    const counts = (data) => ({
      added: data.added || 0,
      updated: data.updated || 0,
      archived: data.archived || 0,
    });
    const priced = (items) => items.filter((item) => item.listedPrice > 0).length;

    const isCheckTab = (sender) =>
      Boolean(checkRun && checkRun.tabId !== null && sender.tab?.id === checkRun.tabId);

    // The page has said all it will say: stop the clock and close the background tab.
    function endCheckTab(run) {
      run.received = true;
      clearTimeout(run.timer);
      void closeTab(run.tabId);
    }

    async function syncAmazon(message, sender) {
      const cart = message.payload || {};
      const run = isCheckTab(sender) ? checkRun : null;
      const key = `amazon:${cart.region}`;
      const signature = parsers.cartSignature(cart);
      if (!run && !message.force && (await sentRecently(key, signature))) return { ok: true, skipped: true };
      if (run) {
        if (run.received) return { ok: true, skipped: true };
        endCheckTab(run);
      }

      const result = await post("/api/sync/amazon", {
        region: cart.region,
        syncCart: cart.syncCart,
        syncSaved: cart.syncSaved,
        cart: cart.cart,
        savedForLater: cart.savedForLater,
        complete: cart.complete,
      });
      let answer = result;
      if (result.ok) {
        const items = [...(cart.cart || []), ...(cart.savedForLater || [])];
        const summary = {
          kind: "cart",
          domain: parsers.AMAZON_DOMAINS[cart.region],
          background: Boolean(run),
          items: items.length,
          prices: priced(items),
          ...counts(result.data),
          syncCart: cart.syncCart,
          syncSaved: cart.syncSaved,
          complete: cart.complete,
          seen: cart.seen,
        };
        await recordSync(summary);
        await local.set({ lastCartSyncAt: Date.now() });
        await resolveFailedCheck();
        await rememberSent(key, signature);
        answer = { ok: true, summary };
      } else {
        await failed(result);
      }
      run?.finish(answer);
      return answer;
    }

    async function syncEbay(message) {
      const page = message.payload || {};
      const watchlist = page.watchlist || [];
      const key = `ebay:${page.region}`;
      const signature = [
        ...watchlist.map((i) => `${i.itemId}:${i.listedPrice ?? ""}:${i.shippingCost}`).sort(),
        Boolean(page.archiveMissing),
      ].join(",");
      if (!message.force && (await sentRecently(key, signature))) return { ok: true, skipped: true };

      const result = await post("/api/sync/ebay", {
        region: page.region,
        watchlist,
        archiveMissing: Boolean(page.archiveMissing),
      });
      if (!result.ok) return failed(result);
      const summary = {
        kind: "watchlist",
        domain: parsers.EBAY_DOMAINS[page.region],
        items: watchlist.length,
        prices: priced(watchlist),
        ...counts(result.data),
        complete: Boolean(page.archiveMissing),
      };
      await recordSync(summary);
      await rememberSent(key, signature);
      return { ok: true, summary };
    }

    async function trackItem(message) {
      const product = message.payload || {};
      const result = await post("/api/items", product);
      if (!result.ok) return failed(result);
      const summary = {
        kind: "product",
        title: result.data.item?.title || product.title,
        items: 1,
        prices: product.listedPrice > 0 ? 1 : 0,
      };
      await recordSync(summary);
      return { ok: true, summary };
    }

    async function ingestSearch(message, sender) {
      const page = message.payload || {};
      const compareId = Number(page.compareItemId) || null;
      const huntId = Number(page.huntId) || null;
      const path = compareId
        ? `/api/compare/${compareId}/ingest`
        : huntId
          ? `/api/hunts/ebay/${huntId}/ingest`
          : "/api/hunts/ebay/ingest-by-query";

      const run = compareRun;
      const awaited = run && compareId === run.waitingFor && sender.tab?.id === run.tabId ? run.answer : null;
      if (awaited) run.stopClock();

      const result = await post(path, page);
      if (awaited) {
        awaited(result);
        return result;
      }
      if (!result.ok) return failed(result);
      const found = (page.listings || []).length;
      const summary = { kind: "ebay_search", domain: parsers.EBAY_DOMAINS[page.region], items: found, prices: found };
      if (!compareId) await recordSync(summary);
      return { ok: true, summary };
    }

    async function pageSeen(message, sender) {
      if (isCheckTab(sender)) {
        if (!message.signedOut) return { ok: true, background: true };
        await stopCheckForBlock("signin");
        return { ok: true, background: true, stop: true };
      }
      // The user opened their own cart: that marketplace is theirs, and checks may resume.
      if (!message.signedOut && parsers.isRegion(message.region)) {
        await local.set({ lastCartRegion: message.region });
        if (await read(local, "checkBlocked")) {
          await local.remove("checkBlocked");
          await resolveFailedCheck();
        }
      }
      return { ok: true, background: false };
    }

    async function shopBlocked(message, sender) {
      if (message.shop === "amazon" && isCheckTab(sender)) await stopCheckForBlock(message.reason);
      if (message.shop === "ebay" && compareRun && sender.tab?.id === compareRun.tabId) {
        compareRun.answer?.({ ok: false, blocked: true });
      }
      return { ok: true };
    }

    // ---------- Background tabs ----------

    async function closeTab(tabId) {
      if (tabId === null || tabId === undefined) return;
      try {
        await chrome.tabs.remove(tabId);
      } catch {
        // Already closed.
      }
    }

    function holdAwake() {
      if (keepAliveTimer) return;
      // Any extension call restarts Chrome's 30 second idle timer.
      keepAliveTimer = setInterval(() => void chrome.runtime.getPlatformInfo?.(), 20_000);
    }

    function releaseAwake() {
      if (checkRun || compareRun) return;
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }

    // ---------- Checking the cart in the background ----------

    async function resolveMarketplace() {
      const stored = await local.get(["lastCartRegion", "serverRegion", "settings"]);
      if (parsers.isRegion(stored.lastCartRegion)) return { region: stored.lastCartRegion, from: "cart" };
      if (parsers.isRegion(stored.serverRegion)) return { region: stored.serverRegion, from: "server" };
      const chosen = normalizeSettings(stored.settings).marketplace;
      return chosen ? { region: chosen, from: "choice" } : { region: null, from: null };
    }

    async function stopCheckForBlock(reason) {
      const run = checkRun;
      if (!run || run.received) return;
      endCheckTab(run);
      await local.set({ checkBlocked: { reason, at: new Date().toISOString() } });
      const what = reason === "signin" ? "asked you to sign in" : "showed a robot check";
      run.finish({
        ok: false,
        blocked: reason,
        error: `Amazon ${what}, so automatic cart checks are paused. Open your cart yourself to start them again.`,
      });
    }

    // Why no tab should be opened now, or null. Nothing is opened unless the result can be delivered.
    async function reasonToSkip(manual) {
      const stored = await local.get(["settings", "checkBlocked", "lastCartSyncAt", "lastCheck"]);
      const hours = normalizeSettings(stored.settings).cartCheckHours;
      if (stored.checkBlocked) {
        return { ok: false, skipped: "blocked", error: "Open your cart yourself first. Amazon asked for you." };
      }
      if (!manual) {
        if (!hours) return { ok: true, skipped: "off" };
        if ((await chrome.idle.queryState(60)) === "locked") return { ok: true, skipped: "locked" };
        const last = Math.max(stored.lastCartSyncAt || 0, stored.lastCheck?.openedAt || 0);
        if (Date.now() - last < hours * HOUR_MS) return { ok: true, skipped: "recent" };
      }
      const server = await checkServer();
      if (server.state !== "connected") return { ok: false, skipped: "server", error: server.error };
      if (!(await resolveMarketplace()).region) {
        return { ok: false, skipped: "marketplace", error: "Choose which Amazon is yours first." };
      }
      return null;
    }

    async function startCartCheck({ manual }) {
      if (checkRun) return { ok: false, skipped: "running", error: "Your cart is already being checked." };
      if (compareRun) {
        return { ok: false, skipped: "compare", error: "Wait for the eBay comparison to finish, or stop it first." };
      }
      // Claimed before the first await, so two triggers cannot both open a tab.
      const run = (checkRun = { tabId: null, received: false, timer: null });
      run.outcome = new Promise((resolve) => (run.finish = resolve));
      let skip = { ok: false, skipped: "error", error: "The check could not start. Try again." };
      try {
        skip = await reasonToSkip(manual);
      } finally {
        if (skip) checkRun = null;
      }
      if (skip) return skip;
      run.done = runCartCheck(run);
      return { ok: true, started: true, done: run.done };
    }

    async function runCartCheck(run) {
      const startedAt = Date.now();
      let outcome;
      holdAwake();
      try {
        const { region } = await resolveMarketplace();
        await session.set({ cartCheck: { running: true, tabId: null, startedAt } });
        await chrome.alarms.create(WATCHDOG_ALARM, { delayInMinutes: 1 });
        run.tabId = (await chrome.tabs.create({ url: "about:blank", active: false })).id;
        await session.set({ cartCheck: { running: true, tabId: run.tabId, startedAt } });
        // Muted before the shop's page loads.
        await chrome.tabs.update(run.tabId, { muted: true });
        run.timer = setTimeout(
          () => run.finish({ ok: false, error: "Amazon did not show your cart within 45 seconds, so the check stopped." }),
          limits.checkMs,
        );
        await chrome.tabs.update(run.tabId, { url: parsers.amazonCartUrl(region) });
        outcome = await run.outcome;
      } catch {
        outcome = { ok: false, error: "The browser could not open a background tab. Open a window and try again." };
      }
      clearTimeout(run.timer);
      await closeTab(run.tabId);
      checkRun = null;
      await session.set({ cartCheck: { running: false } });
      await chrome.alarms.clear(WATCHDOG_ALARM);
      await local.set({
        lastCheck: {
          at: new Date().toISOString(),
          openedAt: startedAt,
          ok: outcome.ok,
          error: outcome.ok ? null : outcome.error,
        },
      });
      releaseAwake();

      if (outcome.ok && normalizeSettings(await read(local, "settings")).compareWithEbay) {
        await (await startCompare({ source: "background" })).done;
      }
    }

    // ---------- Comparing with eBay ----------

    async function startCompare({ source = "manual" } = {}) {
      if (compareRun) return { ok: true, running: true, done: compareRun.done };
      if (checkRun && source === "manual") {
        return { ok: false, error: "Wait for the cart check to finish, then compare." };
      }
      const run = (compareRun = { tabId: null, waitingFor: null, answer: null, stopReason: null, source });
      run.done = runCompare(run);
      return { ok: true, started: true, done: run.done };
    }

    function visit(run, entry) {
      return new Promise((resolve) => {
        const done = (answer) => {
          clearTimeout(timer);
          run.answer = null;
          resolve(answer);
        };
        const timer = setTimeout(() => done({ ok: false, error: "eBay stopped answering." }), limits.compareWaitMs);
        run.waitingFor = Number(entry.amazonItemId);
        run.answer = done;
        run.stopClock = () => clearTimeout(timer);
        run.interrupt = () => done({ stopped: true });
        chrome.tabs.update(run.tabId, { url: entry.searchUrl }).catch(() => done({ stopped: true }));
      });
    }

    async function runCompare(run) {
      const background = run.source === "background";
      const status = { running: true, source: run.source, total: 0, completed: 0, better: 0, message: "" };
      const report = async (changes) => {
        Object.assign(status, changes, { updatedAt: new Date().toISOString() });
        await local.set({ compare: { ...status } });
      };
      const finish = (message) => report({ running: false, message });

      holdAwake();
      try {
        await report({ message: "Getting the list to compare." });
        if (background && (await read(local, "ebayPausedUntil")) > Date.now()) {
          await finish("eBay asked for a check recently, so automatic comparisons are paused for a day.");
          return;
        }
        const server = await usableServer();
        if (server.state !== "connected") {
          await finish(server.error);
          return;
        }
        const limit = background ? BACKGROUND_COMPARE_LIMIT : MANUAL_COMPARE_LIMIT;
        const staleMinutes = background ? STALE_MINUTES : 0;
        const queue = await call(`/api/compare/queue?limit=${limit}&staleMinutes=${staleMinutes}`);
        if (!queue.ok) {
          await finish(queue.error);
          return;
        }
        await rememberServerRegion(queue.data);
        // Only eBay search pages are ever opened, whatever the server answers.
        const entries = (Array.isArray(queue.data.queue) ? queue.data.queue : [])
          .filter((e) => Number(e.amazonItemId) > 0 && parsers.pageKind(e.searchUrl).kind === "ebay_search")
          .slice(0, limit);
        if (entries.length === 0) {
          await finish(
            background
              ? "Every comparison is less than 3 days old."
              : "Nothing to compare yet. Sync your Amazon cart first.",
          );
          return;
        }

        await chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 1 });
        run.tabId = (await chrome.tabs.create({ url: "about:blank", active: false })).id;
        await session.set({ compareRun: { tabId: run.tabId } });
        await chrome.tabs.update(run.tabId, { muted: true });
        await report({ total: entries.length });

        let failures = 0;
        let lastError = "";
        for (const entry of entries) {
          if (run.stopReason) break;
          await report({ message: `Comparing ${status.completed + 1} of ${entries.length}: ${entry.query}` });
          const answer = await visit(run, entry);
          if (answer.stopped) break;
          if (answer.blocked) {
            run.stopReason = "blocked";
            break;
          }
          status.completed += 1;
          if (answer.ok) {
            failures = 0;
            const link = answer.data?.link;
            if (link?.winner === "ebay" && (link.bestMatchTier === "steal" || link.bestMatchTier === "strong")) {
              status.better += 1;
            }
          } else {
            lastError = answer.error;
            // Three in a row without an answer: stop asking.
            if (++failures >= 3) {
              run.stopReason = "failing";
              break;
            }
          }
          if (status.completed < entries.length && !run.stopReason) await sleep(limits.compareGapMs);
        }

        const done = `${status.completed} of ${entries.length}`;
        const deals =
          status.better === 1 ? "1 good deal on eBay" : `${status.better || "No"} good deals on eBay`;
        if (run.stopReason === "blocked") {
          await local.set({ ebayPausedUntil: Date.now() + 24 * HOUR_MS });
          await finish(`eBay asked for a check, so this stopped after ${done}. Open eBay and finish it before comparing again.`);
        } else if (run.stopReason === "closed") {
          await finish(`The eBay tab was closed after ${done}.`);
        } else if (run.stopReason === "failing") {
          await finish(`Stopped after ${done}. ${lastError}`);
        } else if (run.stopReason === "stopped") {
          await finish(`Stopped after ${done}. ${deals}.`);
        } else {
          await finish(`Compared ${done}. ${deals}.`);
        }
      } catch {
        await finish("The comparison stopped because the browser could not continue. Start it again.");
      } finally {
        compareRun = null;
        await closeTab(run.tabId);
        await session.remove("compareRun");
        if (!checkRun) await chrome.alarms.clear(WATCHDOG_ALARM);
        releaseAwake();
      }
    }

    async function stopCompare() {
      if (compareRun) {
        compareRun.stopReason = "stopped";
        compareRun.interrupt?.();
        return { ok: true, stopping: true };
      }
      const compare = await read(local, "compare");
      if (compare?.running) await local.set({ compare: { ...compare, running: false, message: "Stopped." } });
      return { ok: true };
    }

    function onTabRemoved(tabId) {
      if (checkRun && checkRun.tabId === tabId && !checkRun.received) {
        checkRun.received = true;
        checkRun.finish({ ok: false, error: "The cart tab was closed before the check finished." });
      }
      if (compareRun && compareRun.tabId === tabId) {
        compareRun.stopReason = compareRun.stopReason || "closed";
        compareRun.interrupt?.();
      }
    }

    // ---------- Settings, alarms and startup ----------

    async function ensureAlarm() {
      const hours = normalizeSettings(await read(local, "settings")).cartCheckHours;
      const existing = await chrome.alarms.get(CHECK_ALARM);
      if (!hours) {
        if (existing) await chrome.alarms.clear(CHECK_ALARM);
      } else if (!existing) {
        // A short period: each tick only asks whether a check is due.
        await chrome.alarms.create(CHECK_ALARM, { delayInMinutes: 1, periodInMinutes: 30 });
      }
    }

    let settingsSaved = Promise.resolve();

    // One after the other: each change is merged into what the one before it stored.
    function saveSettings(message) {
      const saved = settingsSaved.then(async () => {
        const current = normalizeSettings(await read(local, "settings"));
        const settings = normalizeSettings({ ...current, ...message.settings });
        await local.set({ settings });
        await ensureAlarm();
        return { ok: true, settings };
      });
      settingsSaved = saved.catch(() => {});
      return saved;
    }

    async function connectionChanged() {
      await session.remove(["server", "autoSync"]);
      await local.remove(["serverRegion", "lastSyncError"]);
      return { ok: true, server: await checkServer() };
    }

    async function getState() {
      const stored = await local.get(["settings", "lastSync", "lastSyncError", "compare", "lastCheck", "checkBlocked"]);
      return {
        ok: true,
        version: chrome.runtime.getManifest().version,
        server: (await read(session, "server")) || null,
        settings: normalizeSettings(stored.settings),
        lastSync: stored.lastSync || null,
        lastSyncError: stored.lastSyncError || null,
        compare: stored.compare || null,
        checking: Boolean(checkRun),
        lastCheck: stored.lastCheck || null,
        checkBlocked: stored.checkBlocked || null,
        marketplace: await resolveMarketplace(),
      };
    }

    // Runs once each time the worker starts. Anything stored as running has no one running it.
    async function recover() {
      const { compare } = await local.get(["compare"]);
      const { cartCheck, compareRun: orphan } = await session.get(["cartCheck", "compareRun"]);
      // Tab ids live in session storage only: after a browser restart an old id could be anyone's tab.
      if (orphan) {
        await closeTab(orphan.tabId);
        await session.remove("compareRun");
      }
      if (compare?.running) {
        await local.set({ compare: { ...compare, running: false, message: cutOffMessage(compare) } });
      }
      if (cartCheck?.running) {
        await closeTab(cartCheck.tabId);
        await session.set({ cartCheck: { running: false } });
        await local.set({
          lastCheck: {
            at: new Date().toISOString(),
            openedAt: cartCheck.startedAt,
            ok: false,
            error: "The last cart check was cut off before it finished.",
          },
        });
      }
      await local.remove("sweepStatus");
      await chrome.alarms.clear(WATCHDOG_ALARM);
      await ensureAlarm();
    }

    const ready = recover().catch(() => {});

    const handlers = {
      PAGE_SEEN: pageSeen,
      SYNC_AMAZON: syncAmazon,
      SYNC_EBAY: syncEbay,
      TRACK_ITEM: trackItem,
      INGEST_EBAY_SEARCH: ingestSearch,
      SHOP_BLOCKED: shopBlocked,
      GET_STATE: getState,
      CHECK_SERVER: async () => ({ ok: true, server: await checkServer() }),
      CONNECTION_CHANGED: connectionChanged,
      SAVE_SETTINGS: saveSettings,
      // The popup watches storage for progress, so it is only told whether the run began.
      CHECK_CART_NOW: async () => ({ ...(await startCartCheck({ manual: true })), done: undefined }),
      START_COMPARE: async () => ({ ...(await startCompare()), done: undefined }),
      STOP_COMPARE: stopCompare,
    };

    function onMessage(message, sender, sendResponse) {
      const type = message?.type;
      if (!Object.prototype.hasOwnProperty.call(handlers, type)) return false;
      ready
        .then(() => handlers[type](message, sender || {}))
        .then(sendResponse, () => sendResponse({ ok: false, error: "Something went wrong in the extension. Try again." }));
      return true;
    }

    async function onAlarm(alarm) {
      await ready;
      // The watchdog alarm has no work of its own: waking the worker runs recover().
      if (alarm?.name !== CHECK_ALARM) return null;
      const started = await startCartCheck({ manual: false });
      await started.done;
      return started;
    }

    return { ready, onMessage, onAlarm, onTabRemoved };
  }

  const api = {
    createWorker,
    compareVersions,
    normalizeSettings,
    MIN_SERVER_VERSION,
    LIMITS,
    CHECK_ALARM,
    WATCHDOG_ALARM,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.VantageWorker = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
