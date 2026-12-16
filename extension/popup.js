const serverInput = document.getElementById("server-url");
const tokenInput = document.getElementById("api-token");
const saveBtn = document.getElementById("save-btn");
const syncBtn = document.getElementById("sync-btn");
const statusPill = document.getElementById("status-pill");
const lastSyncText = document.getElementById("last-sync-text");
const feedback = document.getElementById("feedback");

function setFeedback(text, kind) {
  feedback.textContent = text;
  feedback.className = `feedback${kind ? ` ${kind}` : ""}`;
}

async function testConnection(serverUrl) {
  if (!serverUrl) return false;
  try {
    const res = await fetch(`${serverUrl}/api/health`);
    if (!res.ok) return false;
    const data = await res.json();
    if (data && data.status === "ok") {
      statusPill.textContent = `v${data.version || "0.1"}`;
      statusPill.className = "pill pill-ok";
      return true;
    }
  } catch {
    // Ignore
  }
  statusPill.textContent = "Offline";
  statusPill.className = "pill pill-muted";
  return false;
}

async function init() {
  const stored = await chrome.storage.local.get(["serverUrl", "apiToken", "lastSync"]);
  if (stored.serverUrl) serverInput.value = stored.serverUrl;
  if (stored.apiToken) tokenInput.value = stored.apiToken;
  if (stored.lastSync && stored.lastSync.summary) {
    lastSyncText.textContent = `${stored.lastSync.summary} (${new Date(stored.lastSync.at).toLocaleString()})`;
  }
  if (stored.serverUrl) {
    await testConnection(stored.serverUrl);
  }
}

saveBtn.addEventListener("click", async () => {
  const rawUrl = serverInput.value.trim().replace(/\/+$/, "");
  const token = tokenInput.value.trim();
  if (!rawUrl || !token) {
    setFeedback("Enter both your Vantage Server URL and API token.", "err");
    return;
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    setFeedback("Enter a valid http:// or https:// URL.", "err");
    return;
  }

  const originPattern = `${parsed.origin}/*`;
  const granted = await chrome.permissions.request({ origins: [originPattern] });
  if (!granted) {
    setFeedback("Host permission was declined for your Vantage server.", "err");
    return;
  }

  await chrome.storage.local.set({ serverUrl: parsed.origin, apiToken: token });
  const ok = await testConnection(parsed.origin);
  setFeedback(ok ? "Connected and saved!" : "Saved settings, but /api/health did not respond.", ok ? "ok" : "err");
});

syncBtn.addEventListener("click", async () => {
  setFeedback("Syncing active tab...", "");
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) {
    setFeedback("No active browser tab found.", "err");
    return;
  }

  chrome.tabs.sendMessage(tab.id, { type: "FORCE_SYNC_PAGE" }, async (response) => {
    if (chrome.runtime.lastError) {
      setFeedback("Open an Amazon Cart/product or eBay Watchlist/item tab first.", "err");
      return;
    }
    if (!response || !response.ok) {
      setFeedback((response && response.error) || "Sync failed.", "err");
      return;
    }
    const stored = await chrome.storage.local.get(["lastSync"]);
    if (stored.lastSync && stored.lastSync.summary) {
      lastSyncText.textContent = `${stored.lastSync.summary} (${new Date(stored.lastSync.at).toLocaleString()})`;
    }
    setFeedback("Synced to Vantage!", "ok");
  });
});

init();
