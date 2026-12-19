const AUTO_THROTTLE_MS = 2 * 60 * 1000;
const lastSyncTimestamps = new Map();

async function getConfig() {
  const stored = await chrome.storage.local.get(["serverUrl", "apiToken"]);
  const serverUrl = String(stored.serverUrl || "").replace(/\/+$/, "");
  const apiToken = String(stored.apiToken || "").trim();
  return { serverUrl, apiToken };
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
      summary: data.event ? data.event.detail : "Tracked item synced",
    },
  });

  return { ok: true, data };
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
    const huntId = msg.payload && msg.payload.huntId ? Number(msg.payload.huntId) : null;
    const path = huntId ? `/api/hunts/ebay/${huntId}/ingest` : "/api/hunts/ebay/ingest-by-query";
    postToVantage(path, msg.payload).then(sendResponse);
    return true;
  }

  return false;
});
