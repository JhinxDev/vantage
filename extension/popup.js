const serverInput = document.getElementById("server-url");
const tokenInput = document.getElementById("api-token");
const saveBtn = document.getElementById("save-btn");
const syncBtn = document.getElementById("sync-btn");
const sweepBtn = document.getElementById("sweep-btn");
const sweepStatusText = document.getElementById("sweep-status");
const statusPill = document.getElementById("status-pill");
let sweepPollTimer = null;
const lastSyncText = document.getElementById("last-sync-text");
const feedback = document.getElementById("feedback");

function setFeedback(text, kind) {
  feedback.textContent = text;
  feedback.className = `feedback${kind ? ` ${kind}` : ""}`;
}

function setStatusPill(text, variant) {
  statusPill.textContent = text;
  statusPill.className = `pill ${variant}`;
}

async function persistDrafts() {
  try {
    await chrome.storage.local.set({
      draftServerUrl: serverInput.value.trim(),
      draftApiToken: tokenInput.value.trim(),
    });
  } catch {
    // Ignore storage errors while typing
  }
}

serverInput.addEventListener("input", () => {
  void persistDrafts();
});

tokenInput.addEventListener("input", () => {
  void persistDrafts();
});

async function testConnection(serverUrl, apiToken) {
  if (!serverUrl) {
    setStatusPill("Not connected", "pill-muted");
    return { reachable: false, tokenValid: false };
  }
  try {
    const res = await fetch(`${serverUrl}/api/health`);
    if (!res.ok) {
      setStatusPill("Offline", "pill-muted");
      return { reachable: false, tokenValid: false };
    }
    const data = await res.json();
    if (!data || data.status !== "ok") {
      setStatusPill("Offline", "pill-muted");
      return { reachable: false, tokenValid: false };
    }

    if (!apiToken) {
      setStatusPill("Token missing", "pill-warn");
      return { reachable: true, tokenValid: false };
    }

    const verifyRes = await fetch(`${serverUrl}/api/sync/verify`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    if (verifyRes.ok) {
      setStatusPill(`Connected · v${data.version || "0.1.1"}`, "pill-ok");
      return { reachable: true, tokenValid: true };
    }
    if (verifyRes.status === 401) {
      setStatusPill("Token invalid", "pill-warn");
      return { reachable: true, tokenValid: false };
    }
    setStatusPill(`v${data.version || "0.1.1"}`, "pill-ok");
    return { reachable: true, tokenValid: true };
  } catch {
    setStatusPill("Offline", "pill-muted");
    return { reachable: false, tokenValid: false };
  }
}

async function init() {
  const stored = await chrome.storage.local.get([
    "serverUrl",
    "apiToken",
    "draftServerUrl",
    "draftApiToken",
    "lastSync",
  ]);
  const initialUrl = stored.serverUrl || stored.draftServerUrl || "";
  const initialToken = stored.apiToken || stored.draftApiToken || "";
  if (initialUrl) serverInput.value = initialUrl;
  if (initialToken) tokenInput.value = initialToken;

  if (stored.lastSync && stored.lastSync.summary) {
    lastSyncText.textContent = `${stored.lastSync.summary} (${new Date(stored.lastSync.at).toLocaleString()})`;
  }
  if (stored.serverUrl) {
    const result = await testConnection(stored.serverUrl, stored.apiToken);
    if (result.reachable && !result.tokenValid && stored.apiToken) {
      setFeedback("Server reached, but the API token did not match. Generate a fresh token in Extension & Sync.", "err");
    }
  }
  await refreshSweepStatus();
}

async function refreshSweepStatus() {
  if (!sweepBtn || !sweepStatusText) return;
  try {
    const resp = await chrome.runtime.sendMessage({ type: "GET_SWEEP_STATUS" });
    const status = resp && resp.sweepStatus;
    const running = Boolean((resp && resp.running) || (status && status.running));
    sweepBtn.textContent = running ? "Stop Sweep" : "Sweep Amazon vs eBay";
    if (status && status.message) {
      sweepStatusText.textContent = status.message;
    } else {
      sweepStatusText.textContent = "";
    }
    if (running && !sweepPollTimer) {
      sweepPollTimer = setInterval(() => void refreshSweepStatus(), 1200);
    } else if (!running && sweepPollTimer) {
      clearInterval(sweepPollTimer);
      sweepPollTimer = null;
    }
  } catch {
    // Ignore background wake errors
  }
}

if (sweepBtn) {
  sweepBtn.addEventListener("click", async () => {
    const resp = await chrome.runtime.sendMessage({ type: "GET_SWEEP_STATUS" });
    const running = Boolean(resp && resp.running);
    if (running) {
      await chrome.runtime.sendMessage({ type: "STOP_COMPARE_SWEEP" });
      setFeedback("Stopping sweep after current item...", "");
    } else {
      await chrome.runtime.sendMessage({ type: "START_COMPARE_SWEEP" });
      setFeedback("Started background eBay Canada sweep!", "ok");
    }
    setTimeout(() => void refreshSweepStatus(), 400);
  });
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

  // Persist credentials BEFORE requesting host permission because Edge/Chrome
  // closes the extension popup immediately when showing the permission prompt.
  await chrome.storage.local.set({
    serverUrl: parsed.origin,
    apiToken: token,
    draftServerUrl: parsed.origin,
    draftApiToken: token,
  });

  const originPattern = `${parsed.origin}/*`;
  const alreadyGranted = await chrome.permissions.contains({ origins: [originPattern] });
  if (!alreadyGranted) {
    setFeedback("Saved. Click Allow in the browser prompt, then reopen the popup.", "ok");
    const granted = await chrome.permissions.request({ origins: [originPattern] });
    if (!granted) {
      setFeedback("Saved settings, but host permission was declined.", "err");
      return;
    }
  }

  const check = await testConnection(parsed.origin, token);
  if (check.reachable && check.tokenValid) {
    setFeedback("Connected and verified!", "ok");
  } else if (check.reachable) {
    setFeedback("Saved, but the API token was rejected (401). Copy the current token from Extension & Sync.", "err");
  } else {
    setFeedback("Saved settings, but /api/health did not respond.", "err");
  }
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
