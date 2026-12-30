import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { JobBoard } from "../src/scheduler/jobs.js";
import { VantageScheduler } from "../src/scheduler.js";

const DAY_MS = 86_400_000;
const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/test-token";

type Reply = "price" | "noprice" | "refuse" | "forbidden" | "broken";

function amazonPage(price: string | null): string {
  const priced = price ? `<span class="apexPriceToPay"><span class="a-offscreen">$${price}</span></span>` : "";
  return `<span id="productTitle">Sample Widget</span>${priced}`;
}

function ebayPage(price: string): string {
  const product = { "@type": "Product", name: "Sample Gadget", offers: { price, availability: "InStock" } };
  return `<script type="application/ld+json">${JSON.stringify(product)}</script>`;
}

/** A shop, a price history site, two feeds and Discord, all in memory. */
function setup(t: TestContext) {
  const config = loadConfig({ VANTAGE_DATA_DIR: ".", VANTAGE_CHECK_INTERVAL_MINUTES: "10" });
  const db = new VantageDatabase(config, ":memory:");
  const replies = new Map<string, Reply>();
  const asked: string[] = [];
  const state = { amazon: "price" as Reply, ebay: "price" as Reply, price: "50.00", feeds: 0, history: 404, historyAsked: 0, rss: "<rss></rss>", discord: 204 };

  const fetchImpl = (async (input: unknown) => {
    const url = String(input);
    if (url.includes("redflagdeals") || url.includes("top_drops")) {
      state.feeds += 1;
      return new Response(state.rss, { status: url.includes("top_drops") ? 403 : 200 });
    }
    if (url.includes("camelcamelcamel")) {
      state.historyAsked += 1;
      return new Response("", { status: state.history });
    }
    if (url.includes("discord.com")) {
      if (state.discord === 0) throw new TypeError("fetch failed");
      return new Response(null, { status: state.discord });
    }

    const shop = url.includes("ebay") ? "ebay" : "amazon";
    const id = url.split("/").pop()!;
    asked.push(id);
    const reply = replies.get(id) ?? state[shop];
    if (reply === "refuse") return new Response("", { status: 503 });
    if (reply === "forbidden") return new Response("", { status: 403 });
    if (reply === "broken") return new Response("", { status: 500 });
    const price = reply === "price" ? state.price : null;
    const html = shop === "ebay" ? ebayPage(price ?? "0") : amazonPage(price);
    return new Response(html, { status: 200 });
  }) as typeof fetch;

  const scheduler = new VantageScheduler(db, config, fetchImpl);
  t.after(() => {
    scheduler.stop();
    db.close();
  });

  const add = (marketplace: "amazon" | "ebay", externalId: string, price = 100) =>
    db.upsertItem({
      marketplace,
      region: "CA",
      externalId,
      bucket: "manual",
      url: `https://www.${marketplace}.ca/x/${externalId}`,
      title: `Sample ${externalId}`,
      currency: "CAD",
      listedPrice: price,
      freshnessStatus: "extension_sync",
      snapshotSource: "extension",
    }).item;

  /** Makes a price old, so a check that moves it is visible. */
  const age = (itemId: number, days: number) => {
    const then = new Date(Date.now() - days * DAY_MS).toISOString();
    db.db.prepare("UPDATE price_snapshots SET recorded_at = ? WHERE item_id = ?").run(then, itemId);
    db.db.prepare("UPDATE tracked_items SET first_price_at = ?, last_price_at = ? WHERE id = ?").run(then, then, itemId);
  };

  return { db, scheduler, replies, asked, state, add, age };
}

test("one refusing shop does not stop the other, and every item gets its turn", async (t) => {
  const { db, scheduler, asked, state, add } = setup(t);
  for (let i = 1; i <= 8; i += 1) add("amazon", `AMAZON000${i}`);
  add("ebay", "111111111111");
  add("ebay", "222222222222");
  state.amazon = "refuse";

  const first = await scheduler.startPriceRefresh("manual", 0).finished;
  const firstAmazon = asked.filter((id) => id.startsWith("AMAZON"));
  assert.equal(firstAmazon.length, 3);
  assert.equal(asked.length, 5);
  assert.equal(first.status, "done");
  assert.deepEqual(
    [first.total, first.done, first.updated, first.blocked, first.failed],
    [10, 5, 2, 3, 0],
  );
  assert.equal(first.message, "2 of 5 prices confirmed, Amazon refused 3, 5 left for the next check");
  let [event] = db.listSyncEvents();
  assert.equal(event.status, "partial");
  assert.equal(event.itemsUpdated, 2);
  assert.equal(event.detail, "Amazon refused all 3 price checks");

  // The next cycle starts with items that were not tried yet.
  asked.length = 0;
  await scheduler.runPriceRefreshCycle(0);
  const secondAmazon = asked.filter((id) => id.startsWith("AMAZON"));
  assert.equal(secondAmazon.length, 3);
  assert.ok(secondAmazon.every((id) => !firstAmazon.includes(id)));

  asked.length = 0;
  await scheduler.runPriceRefreshCycle(0);
  const thirdAmazon = asked.filter((id) => id.startsWith("AMAZON"));
  const tried = new Set([...firstAmazon, ...secondAmazon, ...thirdAmazon]);
  assert.equal(tried.size, 8);
  [event] = db.listSyncEvents();
  assert.equal(event.status, "partial");
});

test("a shop that refused is tried three times until it answers", async (t) => {
  const { db, scheduler, replies, asked, add } = setup(t);
  const items = Array.from({ length: 6 }, (_, i) => add("amazon", `AMAZON000${i + 1}`));
  db.markItemChecked(items[5].id, "throttled");
  // The other five are first in line: two network errors, then a refusal.
  replies.set("AMAZON0001", "broken");
  replies.set("AMAZON0002", "broken");
  replies.set("AMAZON0003", "forbidden");

  await scheduler.runPriceRefreshCycle(0);
  assert.equal(asked.length, 3);

  asked.length = 0;
  replies.clear();
  await scheduler.runPriceRefreshCycle(0);
  assert.equal(asked.length, 6);
  assert.deepEqual(db.getFreshness().blockedMarketplaces, []);
});

test("a cycle without a single price says so and is not listed twice", async (t) => {
  const { db, scheduler, state, add, age } = setup(t);
  const item = add("amazon", "AMAZON0001");
  add("amazon", "AMAZON0002");
  add("amazon", "AMAZON0003");
  age(item.id, 4);
  const lastPriceAt = db.getItemById(item.id)!.lastPriceAt;
  state.amazon = "refuse";

  const result = await scheduler.runPriceRefreshCycle(0);
  assert.deepEqual(result, { checked: 3, throttled: 3, alertsSent: 0 });
  await scheduler.runPriceRefreshCycle(0);

  const events = db.listSyncEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].status, "error");
  assert.equal(events[0].detail, "Amazon refused all 3 price checks");
  assert.equal(events[0].itemsUpdated, 0);
  assert.equal(db.getFreshness().lastAttemptStatus, "blocked");
  assert.deepEqual(db.getFreshness().blockedMarketplaces, ["amazon"]);
  assert.equal(db.getItemById(item.id)!.lastPriceAt, lastPriceAt);
  assert.equal(db.getItemById(item.id)!.priceStatus, "stale");
  assert.equal(db.getOverview().lastSyncAt, null);
});

test("a page without a price keeps the old price and is not counted as confirmed", async (t) => {
  const { db, scheduler, state, add, age } = setup(t);
  const item = add("amazon", "AMAZON0001");
  const gadget = add("ebay", "111111111111");
  age(item.id, 4);
  age(gadget.id, 4);
  state.amazon = "noprice";
  state.ebay = "noprice";

  for (const id of [item.id, gadget.id]) {
    const before = db.getItemById(id)!;
    const result = await scheduler.refreshSingleItem(id);
    assert.equal(result.status, "no_price");
    assert.equal(result.item!.effectivePrice, 100);
    assert.equal(result.item!.lastPriceAt, before.lastPriceAt);
    assert.equal(result.item!.checkFailures, 1);
    assert.equal(db.listSnapshots(id).length, 1);
  }

  await scheduler.runPriceRefreshCycle(0);
  const [event] = db.listSyncEvents();
  assert.equal(event.status, "error");
  assert.equal(event.detail, "No price could be read from 2 checks");
  assert.equal(db.getFreshness().lastAttemptStatus, "error");
});

test("refreshing keeps an item archived or purchased", async (t) => {
  const { db, scheduler, add } = setup(t);
  const archived = add("amazon", "AMAZON0001");
  const purchased = add("ebay", "111111111111");
  db.patchItem(archived.id, { status: "archived" });
  db.patchItem(purchased.id, { status: "purchased" });

  assert.equal((await scheduler.refreshSingleItem(archived.id)).item!.status, "archived");
  const second = await scheduler.refreshSingleItem(purchased.id);
  assert.equal(second.item!.status, "purchased");
  assert.equal(second.item!.effectivePrice, 50);
});

test("adding a link again brings it back, and a refused check there is recorded", async (t) => {
  const { db, scheduler, state, add, age } = setup(t);
  const item = add("amazon", "AMAZON0001");
  age(item.id, 4);
  db.patchItem(item.id, { status: "archived" });
  const lastPriceAt = db.getItemById(item.id)!.lastPriceAt;
  state.amazon = "refuse";

  const res = await scheduler.trackUrl({ url: "https://www.amazon.ca/dp/AMAZON0001", listedPrice: 0 });
  assert.equal(res.item.status, "active");
  assert.equal(res.item.effectivePrice, 100);
  assert.equal(res.item.lastPriceAt, lastPriceAt);
  assert.equal(res.item.title, "Sample AMAZON0001");
  assert.equal(res.item.checkFailures, 1);
  assert.equal(res.item.freshnessStatus, "throttled");
});

test("a hidden deal is held back and the held back alert is written once", async (t) => {
  const { db, scheduler, add } = setup(t);
  db.updateSettings({ discordWebhookUrl: "https://discord.com/api/webhooks/1/test" });
  const item = add("amazon", "AMAZON0001", 50);
  db.patchItem(item.id, { targetPrice: 60, dismissedDealAt: new Date().toISOString() });

  await scheduler.refreshSingleItem(item.id);
  await scheduler.refreshSingleItem(item.id);
  const logs = db.listAlertLogs({ itemId: item.id });
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, "suppressed");
  assert.equal(logs[0].repeatCount, 2);
  assert.equal(logs[0].detail, "Hidden by you until the price drops below 50.00");
});

test("no alert goes out for an old price, and it does once the price is confirmed", async (t) => {
  const { db, scheduler, add, age } = setup(t);
  db.updateSettings({ discordWebhookUrl: "https://discord.com/api/webhooks/123456789012345678/test-token" });
  const item = add("amazon", "B0OLD00001", 50);
  db.patchItem(item.id, { targetPrice: 60 });
  age(item.id, 4);

  assert.equal(await scheduler.evaluateAndNotifyItem(db.getItemById(item.id)!), false);
  assert.equal(db.listAlertLogs({ itemId: item.id })[0].detail, "The price is more than 3 days old");
  assert.equal((await scheduler.refreshSingleItem(item.id)).alertSent, true);
});

test("eBay alerts need an active item with a price that is not old", async (t) => {
  const { db, scheduler, add, age } = setup(t);
  db.updateSettings({ discordWebhookUrl: WEBHOOK });
  const listing = (itemId: string) => ({
    itemId,
    title: "Basalt P5 2TB NVMe SSD Brand New Sealed",
    url: `https://www.ebay.ca/itm/${itemId}`,
    imageUrl: null,
    conditionLabel: "Brand New",
    listedPrice: 90,
    shippingCost: 0,
    currency: "CAD",
    sellerLocation: "Toronto, Canada",
    listingType: "fixed" as const,
  });
  const track = (asin: string) => {
    const item = add("amazon", asin, 200);
    db.db.prepare("UPDATE tracked_items SET title = 'Basalt P5 2TB NVMe SSD' WHERE id = ?").run(item.id);
    return item.id;
  };

  const loud = track("B0LOUD0001");
  assert.equal((await scheduler.ingestCrossMarketListings(loud, [listing("406000000001")]))?.alertsSent, 1);

  const quiet = track("B0QUIET001");
  db.patchItem(quiet, { snoozedUntil: new Date(Date.now() + 7 * DAY_MS).toISOString() });
  assert.equal((await scheduler.ingestCrossMarketListings(quiet, [listing("406000000002")]))?.alertsSent, 0);

  const bought = track("B0BOUGHT01");
  db.patchItem(bought, { status: "purchased" });
  assert.equal((await scheduler.ingestCrossMarketListings(bought, [listing("406000000003")]))?.alertsSent, 0);

  const old = track("B0OLD00001");
  db.db.prepare("UPDATE tracked_items SET last_price_at = ? WHERE id = ?").run(new Date(Date.now() - 20 * DAY_MS).toISOString(), old);
  assert.equal((await scheduler.ingestCrossMarketListings(old, [listing("406000000004")]))?.alertsSent, 0);
});

test("one deal seen twice at the same time is announced once", async (t) => {
  const { db, scheduler, add } = setup(t);
  db.updateSettings({ discordWebhookUrl: WEBHOOK });
  const item = db.patchItem(add("amazon", "AMAZON0001", 40).id, { targetPrice: 50 })!;
  assert.deepEqual(await Promise.all([scheduler.evaluateAndNotifyItem(item), scheduler.evaluateAndNotifyItem(item)]), [true, false]);
  // The copy in hand still says "never alerted". What counts is what is stored.
  assert.equal(await scheduler.evaluateAndNotifyItem(item), false);
  assert.equal(db.listAlertLogs({ status: "sent" }).length, 1);
});

test("an item deleted during its check stays deleted", async (t) => {
  const { db, scheduler, add } = setup(t);
  const item = add("amazon", "AMAZON0001");
  const check = scheduler.refreshSingleItem(item.id);
  db.deleteItem(item.id);
  assert.equal((await check).status, "not_found");
  assert.equal(db.listItems({ status: "all" }).length, 0);
});

test("quiet hours hold every alert back and send it afterwards", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T12:00:00Z") });
  const { db, scheduler, state, add } = setup(t);
  const quiet = (on: boolean) => db.updateSettings({ quietHoursEnabled: on, quietHoursStart: "00:00", quietHoursEnd: "23:59" });
  db.updateSettings({ discordWebhookUrl: WEBHOOK });
  quiet(true);
  const sent = () => db.listAlertLogs({ status: "sent" }).length;

  db.createRadarRule({ name: "Widgets", keywords: ["widget"], sources: ["rfd"] });
  state.rss = "<rss><channel><item><title>Shop: Sample Widget $20</title><link>https://forums.redflagdeals.com/sample-widget-1/</link></item></channel></rss>";
  await scheduler.runRadarScan();
  await scheduler.runRadarScan();
  assert.equal(sent(), 0);
  assert.equal(db.listAlertLogs({ status: "suppressed" }).length, 1);

  const item = db.patchItem(add("amazon", "AMAZON0001", 40).id, { targetPrice: 50 })!;
  assert.equal(await scheduler.evaluateAndNotifyItem(item), false);

  quiet(false);
  assert.equal((await scheduler.runRadarScan()).alertsSent, 1);
  assert.equal((await scheduler.runRadarScan()).alertsSent, 0);
  // The shop refuses this check, but the price is recent and its alert was only waiting.
  state.amazon = "refuse";
  assert.equal((await scheduler.refreshSingleItem(item.id)).alertSent, true);
  assert.equal((await scheduler.refreshSingleItem(item.id)).alertSent, false);
  assert.equal(sent(), 2);
});

test("a price check stays with the item of its own eBay site", async (t) => {
  const { db, scheduler, state } = setup(t);
  const watch = (region: "CA" | "US", bucket: "ebay_watchlist" | "manual", listedPrice: number) =>
    db.upsertItem({
      marketplace: "ebay",
      region,
      externalId: "406000000001",
      bucket,
      url: `https://www.ebay.${region === "CA" ? "ca" : "com"}/itm/406000000001`,
      title: "Sample Rug",
      currency: region === "CA" ? "CAD" : "USD",
      listedPrice,
      freshnessStatus: "extension_sync",
      snapshotSource: "extension",
    }).item;
  const abroad = watch("US", "ebay_watchlist", 72);
  const home = watch("CA", "manual", 79);

  state.price = "40.00";
  assert.equal((await scheduler.refreshSingleItem(abroad.id)).status, "ok");
  assert.equal(db.getItemById(abroad.id)!.effectivePrice, 40);
  assert.deepEqual([db.getItemById(home.id)!.effectivePrice, db.getItemById(home.id)!.bucket], [79, "manual"]);
});

test("held alerts go out in one check, also for items it does not reach", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T12:00:00Z") });
  const { db, scheduler, state, add } = setup(t);
  db.updateSettings({ discordWebhookUrl: WEBHOOK, quietHoursEnabled: true, quietHoursStart: "00:00", quietHoursEnd: "23:59" });
  const items = [1, 2, 3, 4, 5, 6].map((n) => db.patchItem(add("amazon", `AMAZON000${n}`, 40).id, { targetPrice: 50 })!);
  for (const item of items) await scheduler.evaluateAndNotifyItem(item);
  // A line about an eBay deal for the same item does not hide what is still to be sent.
  db.recordAlertLog({
    itemId: items[5].id, radarDealId: null, channel: "discord", title: "On eBay", effectivePrice: 30, currency: "CAD",
    dealScore: 90, triggerReason: "Parallel eBay Canada Deal (Amazon Cart)", status: "suppressed", detail: "Within 168h cooldown",
  });
  db.updateSettings({ quietHoursEnabled: false });

  state.amazon = "refuse";
  assert.equal((await scheduler.startPriceRefresh("manual").finished).alertsSent, 6);
  assert.equal((await scheduler.startPriceRefresh("manual").finished).alertsSent, 0);
});

test("an alert Discord did not take is sent the next time", async (t) => {
  const { db, scheduler, state, add } = setup(t);
  db.updateSettings({ discordWebhookUrl: WEBHOOK });
  db.createRadarRule({ name: "Widgets", keywords: ["widget"], sources: ["rfd"] });
  state.rss = "<rss><channel><item><title>Shop: Sample Widget $20</title><link>https://forums.redflagdeals.com/sample-widget-1/</link></item></channel></rss>";
  const item = db.patchItem(add("amazon", "AMAZON0001", 40).id, { targetPrice: 50 })!;

  for (const status of [429, 0]) {
    state.discord = status;
    assert.equal((await scheduler.runRadarScan()).alertsSent, 0);
  }
  assert.equal(await scheduler.evaluateAndNotifyItem(item), false);
  state.discord = 204;
  state.amazon = "refuse";
  assert.equal((await scheduler.runRadarScan()).alertsSent, 1);
  assert.equal((await scheduler.runRadarScan()).alertsSent, 0);
  assert.equal((await scheduler.refreshSingleItem(item.id)).alertSent, true);
});

test("a radar run reports its feeds as a job", async (t) => {
  const { db, scheduler } = setup(t);
  db.createRadarRule({ name: "Widgets", keywords: ["widget"] });

  const started = scheduler.startRadarScan("manual");
  const second = scheduler.startRadarScan("manual");
  assert.equal(second.alreadyRunning, true);
  const job = await started.finished;
  // Whoever waits gets the counts, also the one who came second.
  assert.deepEqual(second.result, { candidatesScanned: 0, matchedDeals: 0, newDeals: 0, alertsSent: 0, deals: [] });
  assert.deepEqual([job.total, job.done, job.updated, job.blocked], [2, 2, 1, 1]);
  assert.equal(job.message, "0 new deals, 1 of 2 searches refused");
  assert.equal(db.listSyncEvents()[0].status, "partial");
  assert.deepEqual(scheduler.listJobs().map((j) => j.kind), ["radar_scan"]);
});

test("a comparison run without eBay keys ends at once", async (t) => {
  const { scheduler } = setup(t);
  const job = await scheduler.startComparisonScan("manual").finished;
  assert.equal(job.status, "done");
  assert.match(job.message, /browser extension/);
  assert.equal((await scheduler.scanAllCrossMarketItems(0)).mode, "extension_research");
});

test("a failed job ends as an error and does not take the process down", async (t) => {
  t.mock.method(console, "error", () => {});
  const board = new JobBoard();
  const started = board.start("radar_scan", "schedule", async () => {
    throw new Error("boom");
  });
  const job = await started.finished;
  assert.equal(job.status, "error");
  assert.ok(job.finishedAt);
  await assert.rejects(started.outcome, /boom/);
});

test("a price history site that refuses is left alone for a while", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-20T12:00:00Z") });
  const { scheduler, state, add } = setup(t);
  const items = ["AMAZON0001", "AMAZON0002", "AMAZON0003"].map((id) => add("amazon", id));
  const askAll = async () => {
    state.historyAsked = 0;
    for (const item of items) await scheduler.bootstrapBaseline(item);
    return state.historyAsked;
  };

  state.history = 403;
  assert.equal(await askAll(), 1);
  assert.equal(await askAll(), 0);
  t.mock.timers.setTime(Date.parse("2026-12-20T18:00:01Z"));
  // It answers again, but knows none of these products: each is asked about once a day.
  state.history = 404;
  assert.equal(await askAll(), 3);
  assert.equal(await askAll(), 0);
  t.mock.timers.setTime(Date.parse("2026-12-21T18:00:02Z"));
  assert.equal(await askAll(), 3);
});

test("timers check prices after 2 minutes, scan the radar only with a rule, and stop cleanly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.parse("2026-12-20T12:00:00Z") });
  const { scheduler, state, add, asked } = setup(t);
  add("amazon", "AMAZON0001");
  assert.equal(scheduler.nextPriceCheckAt(), null);
  const settle = async () => {
    for (let i = 0; i < 50; i += 1) await new Promise((resolve) => setImmediate(resolve));
  };

  scheduler.start();
  assert.equal(scheduler.isActive(), true);
  assert.equal(scheduler.nextPriceCheckAt(), "2026-12-20T12:02:00.000Z");

  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(state.feeds, 0);
  assert.equal(asked.length, 0);

  t.mock.timers.tick(60_000);
  await settle();
  assert.equal(asked.length, 1);
  assert.equal(scheduler.nextPriceCheckAt(), "2026-12-20T12:12:00.000Z");

  scheduler.stop();
  assert.equal(scheduler.isActive(), false);
  assert.equal(scheduler.nextPriceCheckAt(), null);
  t.mock.timers.tick(DAY_MS);
  await settle();
  assert.equal(asked.length, 1);
});
