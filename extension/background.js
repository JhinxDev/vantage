const AUTO_THROTTLE_MS = 2 * 60 * 1000;
const lastSyncTimestamps = new Map();

let sweepRunning = false;
let sweepAbortRequested = false;
const sweepWaiters = new Map();

async function getConfig() {
  const stored = await chrome.storage.local.get(["serverUrl", "apiToken"]);
  const serverUrl = String(stored.serverUrl || "").replace(/\/+$/, "");
  const apiToken = String(stored.apiToken || "").trim();
  return { serverUrl, apiToken };
}

async function setSweepStatus(status) {
  await chrome.storage.local.set({ sweepStatus: status });
}

async function getFromVantage(path) {
  const { serverUrl, apiToken } = await getConfig();
  if (!serverUrl || !apiToken) {
    return { ok: false, error: "Configure your Vantage server URL and API token in the popup first." };
  }
  const res = await fetch(`${serverUrl}${path}`, {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${apiToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data.error || `HTTP ${res.status}` };
  }
  return { ok: true, data };
}

async function postToVantage(path, payload) {
  const { serverUrl, apiToken } = await getConfig();
  if (!serverUrl || !apiToken) {
    return { ok: false, error: "Configure your Vantage server URL and API token in the popup first." };
  }

  const res = await fetch(`${serverUrl}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${apiToken}`,
    },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, error: data.error || `HTTP ${res.status}` };
  }

  await chrome.storage.local.set({
    lastSync: {
      at: new Date().toISOString(),
      path,
      summary: data.event ? data.event.detail : data.link && data.link.verdict ? data.link.verdict : "Tracked item synced",
    },
  });

  return { ok: true, data };
}

function waitForCompareIngest(compareItemId, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      sweepWaiters.delete(compareItemId);
      resolve({ timedOut: true });
    }, timeoutMs);
    sweepWaiters.set(compareItemId, (result) => {
      clearTimeout(timer);
      sweepWaiters.delete(compareItemId);
      resolve(result);
    });
  });
}

function delay(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runCompareSweep() {
  if (sweepRunning) return;
  sweepRunning = true;
  sweepAbortRequested = false;
  let tabId = null;

  try {
    const queueRes = await getFromVantage("/api/compare/queue?limit=40");
    if (!queueRes.ok) {
      await setSweepStatus({
        running: false,
        total: 0,
        completed: 0,
        dealsFound: 0,
        message: queueRes.error || "Failed to fetch comparison queue",
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    const queue = Array.isArray(queueRes.data.queue) ? queueRes.data.queue : [];
    if (queue.length === 0) {
      await setSweepStatus({
        running: false,
        total: 0,
        completed: 0,
        dealsFound: 0,
        message: "No linked Amazon items to sweep yet.",
        updatedAt: new Date().toISOString(),
      });
      return;
    }

    let completed = 0;
    let dealsFound = 0;
    await setSweepStatus({
      running: true,
      total: queue.length,
      completed: 0,
      dealsFound: 0,
      message: `Starting sweep of ${queue.length} Amazon item(s)...`,
      updatedAt: new Date().toISOString(),
    });

    const createdTab = await chrome.tabs.create({ url: "about:blank", active: false });
    tabId = createdTab.id;

    for (const entry of queue) {
      if (sweepAbortRequested) {
        await setSweepStatus({
          running: false,
          total: queue.length,
          completed,
          dealsFound,
          message: `Stopped after ${completed}/${queue.length} items (${dealsFound} eBay win(s)).`,
          updatedAt: new Date().toISOString(),
        });
        return;
      }

      await setSweepStatus({
        running: true,
        total: queue.length,
        completed,
        dealsFound,
        message: `Sweeping ${completed + 1}/${queue.length}: ${entry.query}`,
        updatedAt: new Date().toISOString(),
      });

      const waitPromise = waitForCompareIngest(entry.amazonItemId, 13000);
      await chrome.tabs.update(tabId, { url: entry.searchUrl });
      const ingestRes = await waitPromise;
      completed += 1;

      if (ingestRes && ingestRes.ok && ingestRes.data && ingestRes.data.link) {
        const tier = ingestRes.data.link.bestMatchTier;
        if (ingestRes.data.link.winner === "ebay" && (tier === "steal" || tier === "strong")) {
          dealsFound += 1;
        }
      }

      if (completed < queue.length && !sweepAbortRequested) {
        await delay(1500);
      }
    }

    await setSweepStatus({
      running: false,
      total: queue.length,
      completed,
      dealsFound,
      message: `Sweep complete: ${completed}/${queue.length} checked · ${dealsFound} strong eBay deal(s).`,
      updatedAt: new Date().toISOString(),
    });
  } catch (err) {
    await setSweepStatus({
      running: false,
      total: 0,
      completed: 0,
      dealsFound: 0,
      message: `Sweep error: ${err instanceof Error ? err.message : String(err)}`,
      updatedAt: new Date().toISOString(),
    });
  } finally {
    sweepRunning = false;
    sweepAbortRequested = false;
    if (tabId !== null) {
      chrome.tabs.remove(tabId).catch(() => {});
    }
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === "SYNC_AMAZON") {
    const key = "amazon";
    const last = lastSyncTimestamps.get(key) || 0;
    if (!msg.force && Date.now() - last < AUTO_THROTTLE_MS) {
      sendResponse({ ok: true, skipped: true });
      return false;
    }
    lastSyncTimestamps.set(key, Date.now());
    postToVantage("/api/sync/amazon", msg.payload).then(sendResponse);
    return true;
  }

  if (msg.type === "SYNC_EBAY") {
    const key = "ebay";
    const last = lastSyncTimestamps.get(key) || 0;
    if (!msg.force && Date.now() - last < AUTO_THROTTLE_MS) {
      sendResponse({ ok: true, skipped: true });
      return false;
    }
    lastSyncTimestamps.set(key, Date.now());
    postToVantage("/api/sync/ebay", msg.payload).then(sendResponse);
    return true;
  }

  if (msg.type === "TRACK_ITEM") {
    postToVantage("/api/items", msg.payload).then(sendResponse);
    return true;
  }

  if (msg.type === "INGEST_EBAY_SEARCH") {
    const compareItemId = msg.payload && msg.payload.compareItemId ? Number(msg.payload.compareItemId) : null;
    const huntId = msg.payload && msg.payload.huntId ? Number(msg.payload.huntId) : null;
    const path = compareItemId
      ? `/api/compare/${compareItemId}/ingest`
      : huntId
        ? `/api/hunts/ebay/${huntId}/ingest`
        : "/api/hunts/ebay/ingest-by-query";
    postToVantage(path, msg.payload).then((result) => {
      if (compareItemId && sweepWaiters.has(compareItemId)) {
        const resolver = sweepWaiters.get(compareItemId);
        resolver(result);
      }
      sendResponse(result);
    });
    return true;
  }

  if (msg.type === "START_COMPARE_SWEEP") {
    void runCompareSweep();
    sendResponse({ ok: true, started: true });
    return false;
  }

  if (msg.type === "STOP_COMPARE_SWEEP") {
    sweepAbortRequested = true;
    sendResponse({ ok: true, stopping: true });
    return false;
  }

  if (msg.type === "GET_SWEEP_STATUS") {
    chrome.storage.local.get(["sweepStatus"]).then((stored) => {
      sendResponse({ ok: true, running: sweepRunning, sweepStatus: stored.sweepStatus || null });
    });
    return true;
  }

  return false;
});
