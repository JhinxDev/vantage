// Wiring only. The behaviour is in lib/background-core.js, where Node can test it.
importScripts("lib/parsers.js", "lib/background-core.js");

const worker = globalThis.VantageWorker.createWorker({
  chrome,
  fetch: (url, options) => fetch(url, options),
});

chrome.runtime.onMessage.addListener(worker.onMessage);
chrome.alarms.onAlarm.addListener(worker.onAlarm);
chrome.tabs.onRemoved.addListener(worker.onTabRemoved);
// Creating the worker recovers cut-off runs and restores the check alarm. These listeners only
// make sure it is started when the browser does.
chrome.runtime.onStartup.addListener(() => {});
chrome.runtime.onInstalled.addListener(() => {});
