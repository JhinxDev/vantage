const parsers = globalThis.VantageParsers;
const view = globalThis.VantagePopupView;

const $ = (id) => document.getElementById(id);
const connState = $("conn-state");
const notice = $("notice");
const noticeButton = $("notice-btn");
const main = $("main");
const connection = $("connection");
const form = $("connect-form");
const serverInput = $("server-url");
const tokenInput = $("api-token");
const saveButton = $("save-btn");
const openApp = $("open-app");
const tabButton = $("tab-btn");
const checkButton = $("check-btn");
const openCartButton = $("open-cart-btn");
const intervalSelect = $("interval");
const compareToo = $("compare-too");
const marketSelect = $("market");
const compareButton = $("compare-btn");
const stopButton = $("stop-btn");
const progress = $("compare-progress");

let config = { serverUrl: "", apiToken: "" };
let tab = null;
let page = { kind: "other" };
let pageInfo = null;
let busyTab = false;
let noticeAction = null;
let cartRegion = null;
let shownState = null;
let checkProblem = "";
let compareProblem = "";
let renderRound = 0;
let saving = 0;

const send = (message) => chrome.runtime.sendMessage(message);
const originPattern = (serverUrl) => {
  const url = new URL(serverUrl);
  return `${url.protocol}//${url.hostname}/*`;
};

function write(id, text, tone) {
  const el = $(id);
  if (el.textContent !== text) el.textContent = text;
  if (tone) el.dataset.tone = tone;
  else delete el.dataset.tone;
}

function normalizeAddress(raw) {
  let text = raw.trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // A bare address with a port or a number is a server on the home network, which speaks http.
    const local = /^(?:localhost|\[|\d+\.\d+\.\d+\.\d+)/i.test(text) || /^[^/]+:\d+/.test(text);
    text = `${local ? "http" : "https"}://${text}`;
  }
  try {
    const url = new URL(text);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

async function loadConfig() {
  const stored = await chrome.storage.local.get(["serverUrl", "apiToken"]);
  config = { serverUrl: stored.serverUrl || "", apiToken: stored.apiToken || "" };
}

async function render() {
  const round = ++renderRound;
  await loadConfig();
  const state = await send({ type: "GET_STATE" });
  // A newer render is on its way, or a choice just made is still being stored.
  if (!state?.ok || round !== renderRound || saving) return;

  const configured = Boolean(config.serverUrl && config.apiToken);
  // A check of another address says nothing about this one.
  const server = !configured
    ? { state: "not_setup" }
    : state.server?.serverUrl === config.serverUrl
      ? state.server
      : null;
  const connected = server?.state === "connected";

  const conn = view.connectionView(server, state.version);
  write("conn-state", conn.label, conn.tone);
  write("notice-text", conn.notice);
  notice.hidden = !conn.notice;
  noticeAction = conn.action;
  noticeButton.hidden = !conn.action;
  noticeButton.textContent = conn.action === "allow" ? "Allow access" : "Try again";

  main.hidden = !configured;
  connection.classList.toggle("first-run", !configured);
  // Opened or closed only when the state changes, so a choice made by hand stays.
  const next = configured ? server?.state || "checking" : "not_setup";
  if (next !== shownState) {
    if (next === "not_setup" || next === "token_refused") connection.open = true;
    else if (next === "connected" && shownState !== null && !$("form-feedback").textContent) connection.open = false;
    // A refused token is fixed in the form, so the form moves up to it.
    if (next === "token_refused") main.before(connection);
    else main.after(connection);
    // A refusal from before the change may no longer be true.
    checkProblem = "";
    compareProblem = "";
    shownState = next;
  }
  // A broken connection leaves only what still says something: the message, the last sync and the form.
  const broken = configured && Boolean(server) && !connected;
  const comparing = Boolean(state.compare?.running);
  $("cart-section").hidden = broken;
  $("compare-section").hidden = broken && !comparing;
  openApp.hidden = !config.serverUrl;
  if (config.serverUrl) openApp.href = config.serverUrl;
  if (!configured) return;

  const last = view.lastSyncView(state.lastSync);
  write("sync-headline", last.headline);
  write("sync-detail", last.detail);
  const error = state.lastSyncError;
  $("sync-error").hidden = !error;
  write("sync-error", error ? `The last try, ${view.ageText(error.at)}, failed. ${error.error}` : "", "danger");

  const action = view.tabAction(page.kind, {
    connected,
    answered: pageInfo !== null,
    blocked: pageInfo?.blocked,
  });
  tabButton.hidden = broken;
  tabButton.textContent = busyTab ? "Syncing" : action.label;
  tabButton.disabled = busyTab || action.disabled;
  write("tab-reason", server && !broken ? action.reason : "");

  const check = view.cartCheckView(state);
  cartRegion = check.cartRegion;
  checkButton.hidden = check.button === "open";
  openCartButton.hidden = check.button !== "open";
  openCartButton.disabled = !cartRegion;
  checkButton.textContent = check.button === "busy" ? "Checking your cart" : "Check my cart now";
  checkButton.disabled = check.button === "busy" || !connected || comparing || !cartRegion;
  write("check-note", checkProblem || check.note, checkProblem ? "danger" : check.tone);
  intervalSelect.value = String(state.settings.cartCheckHours);
  compareToo.checked = state.settings.compareWithEbay;
  $("market-row").hidden = !check.needsMarket;
  marketSelect.value = state.settings.marketplace;

  const compare = state.compare;
  $("compare-section").classList.toggle("running", comparing);
  compareButton.hidden = comparing;
  compareButton.disabled = !connected || state.checking;
  stopButton.hidden = !comparing;
  progress.hidden = !comparing;
  progress.max = compare?.total || 1;
  progress.value = compare?.completed || 0;
  let compareText = compare?.message || "";
  if (compareText && !comparing && compare.updatedAt) {
    const age = view.ageText(compare.updatedAt);
    compareText = `${compareText} ${age.charAt(0).toUpperCase()}${age.slice(1)}.`;
  }
  write("compare-text", compareProblem || compareText, compareProblem ? "danger" : undefined);
}

let renderTimer = null;
function renderSoon() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => void render(), 60);
}

async function saveSettings(settings) {
  checkProblem = "";
  // A render already under way holds the old values and would undo the choice on screen.
  renderRound += 1;
  saving += 1;
  try {
    await send({ type: "SAVE_SETTINGS", settings });
  } finally {
    saving -= 1;
    renderSoon();
  }
}

intervalSelect.addEventListener("change", () => void saveSettings({ cartCheckHours: Number(intervalSelect.value) }));
compareToo.addEventListener("change", () => void saveSettings({ compareWithEbay: compareToo.checked }));
marketSelect.addEventListener("change", () => void saveSettings({ marketplace: marketSelect.value }));

tabButton.addEventListener("click", async () => {
  busyTab = true;
  write("tab-feedback", "");
  await render();
  let result;
  try {
    result = await chrome.tabs.sendMessage(tab.id, { type: "FORCE_SYNC_PAGE" });
  } catch {
    result = { ok: false, error: "Reload this page, then open Vantage again." };
  }
  busyTab = false;
  write("tab-feedback", view.resultText(result), result?.ok ? "ok" : "danger");
  await render();
});

checkButton.addEventListener("click", async () => {
  checkProblem = "";
  checkButton.disabled = true;
  write("check-note", "Contacting your server.");
  const result = await send({ type: "CHECK_CART_NOW" });
  if (!result?.ok) checkProblem = result?.error || "The check could not start. Try again.";
  await render();
});

openCartButton.addEventListener("click", () => {
  if (cartRegion) chrome.tabs.create({ url: parsers.amazonCartUrl(cartRegion) });
});

compareButton.addEventListener("click", async () => {
  compareProblem = "";
  compareButton.disabled = true;
  const result = await send({ type: "START_COMPARE" });
  if (!result?.ok) compareProblem = result?.error || "The comparison could not start. Try again.";
  renderSoon();
});

stopButton.addEventListener("click", async () => {
  await send({ type: "STOP_COMPARE" });
  renderSoon();
});

noticeButton.addEventListener("click", async () => {
  // The permission prompt only opens straight from a click, so it is asked before anything else.
  if (noticeAction === "allow") {
    await chrome.permissions.request({ origins: [originPattern(config.serverUrl)] }).catch(() => false);
  }
  write("conn-state", "Checking the server", "muted");
  await send({ type: "CHECK_SERVER" });
  renderSoon();
});

for (const input of [serverInput, tokenInput]) {
  // Kept as typed: the popup closes as soon as anything else is clicked.
  input.addEventListener("input", () => {
    void chrome.storage.local.set({ draftServerUrl: serverInput.value.trim(), draftApiToken: tokenInput.value.trim() });
  });
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const origin = normalizeAddress(serverInput.value);
  const token = tokenInput.value.trim();
  if (!origin) {
    write("form-feedback", "Enter your server address, for example https://deals.example.com.", "danger");
    serverInput.focus();
    return;
  }
  if (!token) {
    write("form-feedback", "Enter the token from Vantage, Settings, Browser extension.", "danger");
    tokenInput.focus();
    return;
  }

  const previous = config.serverUrl;
  // Both start before any await: the prompt needs the click, and it can close the popup.
  const saving = chrome.storage.local.set({
    serverUrl: origin,
    apiToken: token,
    draftServerUrl: origin,
    draftApiToken: token,
  });
  const asking = chrome.permissions.request({ origins: [originPattern(origin)] }).catch(() => false);
  saveButton.disabled = true;
  write("form-feedback", "Connecting.");
  await saving;
  const granted = await asking;
  serverInput.value = origin;
  if (previous && originPattern(previous) !== originPattern(origin)) {
    await chrome.permissions.remove({ origins: [originPattern(previous)] }).catch(() => false);
  }
  const result = await send({ type: "CONNECTION_CHANGED" });
  saveButton.disabled = false;

  if (result?.server?.state === "connected") {
    write("form-feedback", "");
    connection.open = false;
  } else if (!granted) {
    write("form-feedback", "The browser did not allow access. Save again and choose Allow.", "danger");
  } else {
    write("form-feedback", "Saved, but not connected. See the message above.", "warn");
  }
  await render();
});

async function readCurrentTab() {
  // activeTab gives the address of the page the popup was opened on, and nothing else.
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  page = parsers.pageKind(tab?.url);
  if (page.kind === "other") return;
  pageInfo = (await chrome.tabs.sendMessage(tab.id, { type: "PAGE_INFO" }).catch(() => null)) ?? null;
}

async function init() {
  const stored = await chrome.storage.local.get(["serverUrl", "apiToken", "draftServerUrl", "draftApiToken"]);
  serverInput.value = stored.serverUrl || stored.draftServerUrl || "";
  tokenInput.value = stored.apiToken || stored.draftApiToken || "";
  await readCurrentTab().catch(() => {});
  await render();
  chrome.storage.onChanged.addListener(renderSoon);
  setInterval(renderSoon, 30_000);
  if (config.serverUrl && config.apiToken) await send({ type: "CHECK_SERVER" });
}

init();
