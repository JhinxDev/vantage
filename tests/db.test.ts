import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { DbContext } from "../src/db/context.js";
import { VantageDatabase, type UpsertTrackedItemInput } from "../src/db.js";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const config = { dataDir: ".", defaultRegion: "CA" as const, defaultCurrency: "CAD" };

function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

/** A data folder of its own. Every database opened on it is closed before the folder goes. */
function tempDir(t: TestContext): { dir: string; open: () => VantageDatabase } {
  const dir = mkdtempSync(join(tmpdir(), "vantage-db-"));
  const opened: VantageDatabase[] = [];
  t.after(() => {
    for (const db of opened) if (db.db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const open = () => {
    const db = new VantageDatabase({ ...config, dataDir: dir });
    opened.push(db);
    return db;
  };
  return { dir, open };
}

function memoryDb(t: TestContext): VantageDatabase {
  const db = new VantageDatabase(config, ":memory:");
  t.after(() => db.close());
  return db;
}

function input(externalId: string, extra: Partial<UpsertTrackedItemInput> = {}): UpsertTrackedItemInput {
  return {
    marketplace: "amazon",
    region: "CA",
    externalId,
    bucket: "manual",
    url: `https://www.amazon.ca/dp/${externalId}`,
    title: `Sample Widget ${externalId}`,
    currency: "CAD",
    listedPrice: 100,
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
    ...extra,
  };
}

function addReading(db: VantageDatabase, itemId: number, price: number, at: string): void {
  db.db
    .prepare(
      `INSERT INTO price_snapshots (item_id, listed_price, coupon_discount, shipping_cost, effective_price, in_stock, source, recorded_at)
       VALUES (?, ?, 0, 0, ?, 1, 'extension', ?)`,
    )
    .run(itemId, price, price, at);
}

/** Moves everything known about an item into the past, so it has a history to judge. */
function backdate(db: VantageDatabase, itemId: number, days: number): void {
  const then = ago(days * DAY_MS);
  db.db.prepare("UPDATE price_snapshots SET recorded_at = ? WHERE item_id = ?").run(then, itemId);
  db.db.prepare("UPDATE tracked_items SET first_price_at = ?, last_price_at = ? WHERE id = ?").run(then, then, itemId);
}

/** The CREATE statements of 0.5.2, copied as released. */
const SCHEMA_052 = `
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tracked_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  marketplace TEXT NOT NULL,
  region TEXT NOT NULL,
  external_id TEXT NOT NULL,
  bucket TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  image_url TEXT,
  currency TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 1,
  listed_price REAL,
  coupon_discount REAL NOT NULL DEFAULT 0,
  coupon_text TEXT,
  shipping_cost REAL NOT NULL DEFAULT 0,
  effective_price REAL,
  target_price REAL,
  sensitivity TEXT,
  in_stock INTEGER NOT NULL DEFAULT 1,
  is_prime INTEGER NOT NULL DEFAULT 0,
  seller_name TEXT,
  listing_type TEXT NOT NULL DEFAULT 'fixed',
  auction_ends_at TEXT,
  camel_atl_price REAL,
  camel_avg_90d REAL,
  median_90d REAL,
  lowest_observed REAL,
  highest_observed REAL,
  deal_score INTEGER NOT NULL DEFAULT 0,
  deal_tier TEXT NOT NULL DEFAULT 'unknown',
  score_reasons_json TEXT NOT NULL DEFAULT '[]',
  freshness_status TEXT NOT NULL DEFAULT 'baseline_only',
  last_checked_at TEXT,
  last_synced_at TEXT,
  last_alerted_at TEXT,
  last_alerted_price REAL,
  snoozed_until TEXT,
  dismissed_deal_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(marketplace, region, external_id)
);

CREATE INDEX IF NOT EXISTS idx_tracked_items_bucket_status
  ON tracked_items(bucket, status);
CREATE INDEX IF NOT EXISTS idx_tracked_items_score
  ON tracked_items(deal_tier, deal_score DESC);

CREATE TABLE IF NOT EXISTS price_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER NOT NULL REFERENCES tracked_items(id) ON DELETE CASCADE,
  listed_price REAL,
  coupon_discount REAL NOT NULL DEFAULT 0,
  shipping_cost REAL NOT NULL DEFAULT 0,
  effective_price REAL,
  in_stock INTEGER NOT NULL DEFAULT 1,
  source TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_price_snapshots_item_time
  ON price_snapshots(item_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS radar_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  keywords_json TEXT NOT NULL,
  exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
  max_price REAL,
  min_rfd_score INTEGER,
  min_drop_pct REAL,
  sources_json TEXT NOT NULL DEFAULT '["rfd","camel","ebay"]',
  notify_discord INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS radar_deals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER REFERENCES radar_rules(id) ON DELETE SET NULL,
  source TEXT NOT NULL,
  external_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  merchant TEXT,
  image_url TEXT,
  price REAL,
  currency TEXT NOT NULL,
  community_score INTEGER,
  drop_pct REAL,
  deal_score INTEGER NOT NULL DEFAULT 0,
  reasons_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'new',
  alerted_at TEXT,
  discovered_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_radar_deals_status
  ON radar_deals(status, discovered_at DESC);

CREATE TABLE IF NOT EXISTS sync_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  bucket TEXT NOT NULL,
  items_seen INTEGER NOT NULL DEFAULT 0,
  items_added INTEGER NOT NULL DEFAULT 0,
  items_updated INTEGER NOT NULL DEFAULT 0,
  items_archived INTEGER NOT NULL DEFAULT 0,
  alerts_sent INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'ok',
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alert_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id INTEGER REFERENCES tracked_items(id) ON DELETE SET NULL,
  radar_deal_id INTEGER REFERENCES radar_deals(id) ON DELETE SET NULL,
  channel TEXT NOT NULL DEFAULT 'discord',
  title TEXT NOT NULL,
  effective_price REAL,
  currency TEXT NOT NULL,
  deal_score INTEGER,
  trigger_reason TEXT NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_alert_logs_created
  ON alert_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS ebay_hunts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  query TEXT NOT NULL,
  include_keywords_json TEXT NOT NULL DEFAULT '[]',
  exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
  canada_only INTEGER NOT NULL DEFAULT 1,
  condition_filter TEXT NOT NULL DEFAULT 'any',
  buying_format TEXT NOT NULL DEFAULT 'all',
  target_price REAL,
  notify_discord INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  market_median_cad REAL,
  lowest_landed_cad REAL,
  steal_count INTEGER NOT NULL DEFAULT 0,
  listing_count INTEGER NOT NULL DEFAULT 0,
  verdict TEXT,
  last_researched_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ebay_hunt_listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  hunt_id INTEGER NOT NULL REFERENCES ebay_hunts(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  image_url TEXT,
  condition_label TEXT,
  listing_type TEXT NOT NULL DEFAULT 'fixed',
  listed_price REAL NOT NULL,
  shipping_cost REAL NOT NULL DEFAULT 0,
  landed_price REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CAD',
  pct_below_median REAL,
  deal_score INTEGER NOT NULL DEFAULT 0,
  deal_tier TEXT NOT NULL DEFAULT 'fair',
  reasons_json TEXT NOT NULL DEFAULT '[]',
  is_sold_comp INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  alerted_at TEXT,
  discovered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(hunt_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_ebay_hunt_listings_hunt_status
  ON ebay_hunt_listings(hunt_id, status, deal_score DESC);

CREATE TABLE IF NOT EXISTS cross_market_links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  amazon_item_id INTEGER NOT NULL UNIQUE REFERENCES tracked_items(id) ON DELETE CASCADE,
  query TEXT NOT NULL,
  include_keywords_json TEXT NOT NULL DEFAULT '[]',
  exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
  canada_only INTEGER NOT NULL DEFAULT 1,
  condition_filter TEXT NOT NULL DEFAULT 'any',
  buying_format TEXT NOT NULL DEFAULT 'bin',
  enabled INTEGER NOT NULL DEFAULT 1,
  notify_discord INTEGER NOT NULL DEFAULT 1,
  amazon_all_in_cad REAL,
  best_ebay_all_in_cad REAL,
  ebay_median_all_in_cad REAL,
  normal_reference_all_in_cad REAL,
  winner TEXT NOT NULL DEFAULT 'pending',
  savings_cad REAL,
  savings_pct REAL,
  best_match_score INTEGER NOT NULL DEFAULT 0,
  best_match_tier TEXT,
  match_count INTEGER NOT NULL DEFAULT 0,
  verdict TEXT,
  last_compared_at TEXT,
  last_alerted_at TEXT,
  last_alerted_price REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cross_market_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL REFERENCES cross_market_links(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  image_url TEXT,
  condition_label TEXT,
  listing_type TEXT NOT NULL DEFAULT 'fixed',
  listed_price REAL NOT NULL,
  shipping_cost REAL NOT NULL DEFAULT 0,
  import_charges REAL NOT NULL DEFAULT 0,
  estimated_tax REAL NOT NULL DEFAULT 0,
  all_in_price REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'CAD',
  is_cross_border INTEGER NOT NULL DEFAULT 0,
  seller_location TEXT,
  relevance_score INTEGER NOT NULL DEFAULT 0,
  savings_vs_amazon_cad REAL,
  savings_vs_amazon_pct REAL,
  savings_vs_normal_cad REAL,
  savings_vs_normal_pct REAL,
  deal_score INTEGER NOT NULL DEFAULT 0,
  deal_tier TEXT NOT NULL DEFAULT 'amazon_wins',
  reasons_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  alerted_at TEXT,
  discovered_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(link_id, external_id)
);

CREATE INDEX IF NOT EXISTS idx_cross_market_matches_link_status
  ON cross_market_matches(link_id, status, deal_score DESC);
`;

const TABLES = [
  "settings",
  "tracked_items",
  "price_snapshots",
  "alert_logs",
  "sync_events",
  "radar_rules",
  "radar_deals",
  "ebay_hunts",
  "cross_market_links",
  "cross_market_matches",
];

function dump(db: DatabaseSync): Record<string, unknown[]> {
  return Object.fromEntries(
    TABLES.map((table) => [table, db.prepare(`SELECT * FROM ${table} ORDER BY ${table === "settings" ? "key" : "id"}`).all()]),
  );
}

/** A file as 0.5.2 left it, with the kinds of rows that version could write. */
function writeOldDatabase(path: string): void {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA_052);

  const setting = db.prepare("INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)");
  setting.run("cooldown_hours", "72", ago(DAY_MS));
  setting.run("cross_market_strict_v3_migrated", "1", ago(DAY_MS));

  const item = db.prepare(
    `INSERT INTO tracked_items (
       id, marketplace, region, external_id, bucket, url, title, currency, listed_price, effective_price,
       freshness_status, dismissed_deal_at, status, created_at, updated_at
     ) VALUES (?, 'amazon', 'CA', ?, 'manual', ?, ?, 'CAD', ?, ?, 'live_check', ?, ?, ?, ?)`,
  );
  const add = (id: number, price: number | null, dismissedAt: string | null = null, status = "active") =>
    item.run(
      id,
      `SAMPLE000${id}`,
      `https://www.amazon.ca/dp/SAMPLE000${id}`,
      `Sample Widget ${id}`,
      price,
      price,
      dismissedAt,
      status,
      ago(60 * DAY_MS),
      ago(DAY_MS),
    );
  add(1, 80);
  add(2, 0);
  add(3, 0);
  add(4, 40, ago(5 * DAY_MS));
  add(5, 15, null, "purchased");
  add(6, 12);

  const reading = db.prepare(
    `INSERT INTO price_snapshots (item_id, listed_price, effective_price, source, recorded_at)
     VALUES (?, ?, ?, 'live_check', ?)`,
  );
  // 1200 hourly readings: 100, then 90, then 80.
  db.exec("BEGIN");
  for (let i = 0; i < 1200; i += 1) {
    const price = i < 500 ? 100 : i < 900 ? 90 : 80;
    reading.run(1, price, price, ago((1200 - i) * HOUR_MS));
  }
  db.exec("COMMIT");
  reading.run(2, 25, 25, ago(60 * HOUR_MS));
  reading.run(2, 0, 0, ago(2 * DAY_MS));
  reading.run(3, 0, 0, ago(2 * DAY_MS));
  reading.run(4, 50, 50, ago(10 * DAY_MS));
  reading.run(4, 40, 40, ago(2 * DAY_MS));
  reading.run(5, 15, 15, ago(10 * DAY_MS));

  db.prepare(
    `INSERT INTO alert_logs (item_id, title, currency, trigger_reason, status, detail, created_at)
     VALUES (1, 'Sample Widget 1', 'CAD', 'Below target', 'suppressed', 'Cooldown', ?)`,
  ).run(ago(DAY_MS));
  db.prepare(
    `INSERT INTO sync_events (source, bucket, status, created_at) VALUES ('scheduler', 'all', 'ok', ?)`,
  ).run(ago(DAY_MS));
  db.prepare(
    `INSERT INTO radar_deals (source, external_key, title, url, price, currency, discovered_at)
     VALUES ('rfd', 'rfd:1', 'Sample offer', 'https://deals.example.com/1', 0, 'CAD', ?)`,
  ).run(ago(DAY_MS));
  db.close();
}

test("a 0.5.2 database is backed up, upgraded in place and keeps every row", (t) => {
  const { dir, open } = tempDir(t);
  const path = join(dir, "vantage.sqlite");
  writeOldDatabase(path);
  const raw = new DatabaseSync(path);
  const before = dump(raw);
  raw.close();

  const db = open();
  const after = dump(db.db);
  for (const table of TABLES) {
    assert.ok(after[table].length >= before[table].length, table);
  }
  for (const table of ["tracked_items", "price_snapshots", "alert_logs", "sync_events", "radar_deals"]) {
    assert.equal(after[table].length, before[table].length, table);
  }
  assert.equal((db.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 2);
  assert.equal(db.getSettings().cooldownHours, 72);

  const zeros = db.db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM price_snapshots WHERE effective_price <= 0 OR listed_price <= 0)
            + (SELECT COUNT(*) FROM tracked_items WHERE effective_price <= 0 OR listed_price <= 0)
            + (SELECT COUNT(*) FROM radar_deals WHERE price <= 0) AS n`,
    )
    .get() as { n: number };
  assert.equal(zeros.n, 0);

  const moved = db.getItemById(1)!;
  assert.equal(moved.effectivePrice, 80);
  assert.equal(moved.previousPrice, 90);
  assert.equal(moved.priceChangeCount, 2);
  assert.equal(moved.trackingDays, 50);
  assert.equal(moved.priceChangedAt, db.listSnapshots(1).find((s) => s.effectivePrice === 80)!.recordedAt);
  assert.equal(moved.priceStatus, "fresh");
  assert.equal(moved.checkFailures, 0);
  assert.ok(!moved.scoreReasons.some((reason) => /all-time/i.test(reason)));

  assert.equal(db.getItemById(2)!.effectivePrice, 25);
  assert.equal(db.getItemById(2)!.priceStatus, "aging");
  assert.equal(db.getItemById(3)!.effectivePrice, null);
  assert.equal(db.getItemById(3)!.priceStatus, "none");
  assert.equal(db.getItemById(4)!.dismissedDealPrice, 50);
  assert.equal(db.getItemById(4)!.dealHidden, false);
  assert.equal(db.getItemById(5)!.status, "purchased");
  // A price with no reading behind it counts from the day the item was added.
  assert.equal(db.getItemById(6)!.lastPriceAt, db.getItemById(6)!.createdAt);

  const [alert] = db.listAlertLogs({ itemId: 1 });
  assert.equal(alert.repeatCount, 1);
  assert.equal(alert.lastSeenAt, alert.createdAt);

  const backupPath = join(dir, "backups", "vantage-before-v2.sqlite");
  const backup = new DatabaseSync(backupPath, { readOnly: true });
  assert.equal((backup.prepare("SELECT COUNT(*) AS n FROM price_snapshots").get() as { n: number }).n, 1206);
  assert.equal((backup.prepare("SELECT COUNT(*) AS n FROM tracked_items WHERE effective_price = 0").get() as { n: number }).n, 2);
  backup.close();
  const backupWritten = statSync(backupPath).mtimeMs;

  const firstState = dump(db.db);
  db.close();
  const again = open();
  assert.deepEqual(dump(again.db), firstState);
  assert.equal(statSync(backupPath).mtimeMs, backupWritten);
  again.close();

  // Back to the old version, some use, and a second upgrade: the copy is the newer state.
  for (const end of ["", "-wal", "-shm"]) rmSync(join(dir, `vantage.sqlite${end}`), { force: true });
  copyFileSync(backupPath, join(dir, "vantage.sqlite"));
  const older = new DatabaseSync(join(dir, "vantage.sqlite"));
  older.exec("UPDATE tracked_items SET title = 'Changed since' WHERE id = 1");
  older.close();
  assert.equal(open().getItemById(1)!.title, "Changed since");
  const second = new DatabaseSync(backupPath, { readOnly: true });
  assert.equal((second.prepare("SELECT title FROM tracked_items WHERE id = 1").get() as { title: string }).title, "Changed since");
  second.close();
  assert.equal(readdirSync(join(dir, "backups")).length, 1);
});

test("a backup with more in it is never replaced by a smaller one", (t) => {
  const { dir, open } = tempDir(t);
  const file = join(dir, "vantage.sqlite");
  const older = (empty: boolean) => {
    for (const end of ["", "-wal", "-shm"]) rmSync(file + end, { force: true });
    writeOldDatabase(file);
    const db = new DatabaseSync(file);
    if (empty) db.exec("DELETE FROM price_snapshots");
    db.close();
  };
  older(false);
  open().close();
  older(true);
  open().close();
  older(true);
  open().close();

  const count = (name: string) => {
    const db = new DatabaseSync(join(dir, "backups", name), { readOnly: true });
    const { n } = db.prepare("SELECT COUNT(*) AS n FROM price_snapshots").get() as { n: number };
    db.close();
    return n;
  };
  assert.deepEqual(readdirSync(join(dir, "backups")).map(count).sort(), [0, 1206]);
});

test("nothing is changed when the backup cannot be written", (t) => {
  const { dir, open } = tempDir(t);
  const path = join(dir, "vantage.sqlite");
  writeOldDatabase(path);
  writeFileSync(join(dir, "backups"), "a file where the folder should be");

  assert.throws(open, /could not back up its database/);

  const raw = new DatabaseSync(path);
  assert.equal((raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 0);
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM tracked_items WHERE effective_price = 0").get() as { n: number }).n, 2);
  const columns = raw.prepare("PRAGMA table_info(tracked_items)").all().map((c) => (c as { name: string }).name);
  assert.ok(!columns.includes("last_price_at"));
  raw.close();
});

test("a new database needs no backup", (t) => {
  const { dir, open } = tempDir(t);
  const db = open();
  assert.equal((db.db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version, 2);
  assert.equal((db.db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 1);
  assert.equal(existsSync(join(dir, "backups")), false);
});

test("listSnapshots returns the newest readings, oldest first", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001"));
  db.db.prepare("DELETE FROM price_snapshots").run();
  for (let i = 1; i <= 30; i += 1) addReading(db, item.id, i, ago((31 - i) * DAY_MS));

  assert.deepEqual(
    db.listSnapshots(item.id, 5).map((s) => s.effectivePrice),
    [26, 27, 28, 29, 30],
  );
  assert.equal(db.listSnapshots(item.id).length, 30);
});

test("an unchanged reading is stored at most every 20 hours", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001"));
  backdate(db, item.id, 19 / 24);
  db.upsertItem(input("SAMPLE0001"));
  assert.equal(db.listSnapshots(item.id).length, 1);

  backdate(db, item.id, 21 / 24);
  db.upsertItem(input("SAMPLE0001"));
  assert.equal(db.listSnapshots(item.id).length, 2);

  db.upsertItem(input("SAMPLE0001", { listedPrice: 90 }));
  const changed = db.getItemById(item.id)!;
  assert.equal(db.listSnapshots(item.id).length, 3);
  assert.equal(changed.priceChangeCount, 1);
  assert.equal(changed.previousPrice, 100);
});

test("zero, a negative number or no price keep the last known price", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001"));
  backdate(db, item.id, 4);
  const lastPriceAt = db.getItemById(item.id)!.lastPriceAt;

  for (const listedPrice of [0, -3, Number.NaN, null]) {
    const after = db.upsertItem(input("SAMPLE0001", { listedPrice })).item;
    assert.equal(after.effectivePrice, 100, String(listedPrice));
    assert.equal(after.listedPrice, 100);
    assert.equal(after.lastPriceAt, lastPriceAt);
    assert.equal(after.priceStatus, "stale");
  }
  assert.equal(db.listSnapshots(item.id).length, 1);

  const fresh = db.upsertItem(input("SAMPLE0002", { listedPrice: 0 })).item;
  assert.equal(fresh.effectivePrice, null);
  assert.equal(fresh.listedPrice, null);
  assert.equal(fresh.priceStatus, "none");
  assert.equal(db.listSnapshots(fresh.id).length, 0);
});

test("a refused check moves the attempt time, never the price time", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001"));
  backdate(db, item.id, 4);
  const before = db.getItemById(item.id)!;

  db.markItemChecked(item.id, "throttled");
  db.markItemChecked(item.id, "throttled");
  db.markItemChecked(item.id, "throttled");
  const after = db.getItemById(item.id)!;
  assert.equal(after.lastPriceAt, before.lastPriceAt);
  assert.equal(after.updatedAt, before.updatedAt);
  assert.ok(after.lastCheckedAt);
  assert.equal(after.checkFailures, 3);
  assert.equal(after.freshnessStatus, "throttled");

  const freshness = db.getFreshness();
  assert.deepEqual(freshness.blockedMarketplaces, ["amazon"]);
  assert.equal(freshness.stale, 1);
  assert.equal(freshness.newestPriceAt, before.lastPriceAt);

  const read = db.upsertItem(input("SAMPLE0001", { snapshotSource: "live_check", freshnessStatus: "live_check" })).item;
  assert.equal(read.checkFailures, 0);
  assert.equal(read.priceStatus, "fresh");
  assert.deepEqual(db.getFreshness().blockedMarketplaces, []);
});

test("a check leaves an item archived or purchased, a sync revives only what a sync archived", (t) => {
  const db = memoryDb(t);
  db.syncBucketItems("amazon", "manual", [input("SAMPLE0001")], true);
  const purchased = db.upsertItem(input("SAMPLE0002", { bucket: "amazon_saved" })).item;
  db.syncBucketItems("amazon", "manual", [], true, { confirmedEmpty: true });
  db.patchItem(purchased.id, { status: "purchased" });
  const check = { snapshotSource: "live_check" as const, freshnessStatus: "live_check" as const };

  assert.equal(db.upsertItem(input("SAMPLE0001", check)).item.status, "archived");
  assert.equal(db.upsertItem(input("SAMPLE0002", check)).item.status, "purchased");
  assert.equal(db.upsertItem(input("SAMPLE0001")).item.status, "active");
  assert.equal(db.upsertItem(input("SAMPLE0002")).item.status, "purchased");
  assert.equal(db.upsertItem(input("SAMPLE0002", { reactivate: "always" })).item.status, "active");
});

test("an item you archive stays archived while it is still in the cart", (t) => {
  const db = memoryDb(t);
  const cart = ["SAMPLE0001", "SAMPLE0002"].map((id) => input(id, { bucket: "amazon_cart" }));
  const [first] = db.syncBucketItems("amazon", "amazon_cart", cart, true).syncedItems;
  const status = () => db.getItemById(first.id)!.status;

  db.patchItem(first.id, { status: "archived" });
  db.patchItem(first.id, { targetPrice: 20 });
  db.syncBucketItems("amazon", "amazon_cart", cart, true);
  assert.equal(status(), "archived");

  // Taken out of the cart and put back in: that is a new wish.
  db.syncBucketItems("amazon", "amazon_cart", cart.slice(1), true);
  assert.equal(status(), "archived");
  db.syncBucketItems("amazon", "amazon_cart", cart, true);
  assert.equal(status(), "active");

  db.patchItem(first.id, { status: "archived" });
  db.patchItem(first.id, { status: "active" });
  assert.equal(status(), "active");
});

test("the eBay watchlist is the same list on every eBay site", (t) => {
  const db = memoryDb(t);
  const watched = (region: "CA" | "US", listedPrice: number) =>
    input("406000000001", {
      marketplace: "ebay",
      bucket: "ebay_watchlist",
      region,
      currency: region === "CA" ? "CAD" : "USD",
      url: `https://www.ebay.${region === "CA" ? "ca" : "com"}/itm/406000000001`,
      listedPrice,
    });
  const [item] = db.syncBucketItems("ebay", "ebay_watchlist", [watched("CA", 100)], true).syncedItems;
  db.patchItem(item.id, { targetPrice: 80 });

  const abroad = db.syncBucketItems("ebay", "ebay_watchlist", [watched("US", 72)], true);
  assert.deepEqual([abroad.added, abroad.updated, abroad.archived], [0, 1, 0]);
  const kept = db.getItemById(item.id)!;
  assert.deepEqual(
    [kept.status, kept.region, kept.currency, kept.effectivePrice, kept.targetPrice, kept.url],
    ["active", "CA", "CAD", 100, 80, "https://www.ebay.ca/itm/406000000001"],
  );
});

test("an eBay item first seen abroad gets its own item once the home site shows it", (t) => {
  const db = memoryDb(t);
  const seen = (region: "CA" | "US", listedPrice: number, bucket: "ebay_watchlist" | "manual" = "ebay_watchlist") =>
    input("406000000001", {
      marketplace: "ebay",
      bucket,
      region,
      currency: region === "CA" ? "CAD" : "USD",
      url: `https://www.ebay.${region === "CA" ? "ca" : "com"}/itm/406000000001`,
      listedPrice,
    });
  const sync = (region: "CA" | "US", price: number) =>
    db.syncBucketItems("ebay", "ebay_watchlist", [seen(region, price)], true).syncedItems[0];

  const abroad = sync("US", 72);
  const home = sync("CA", 100);
  assert.notEqual(home.id, abroad.id);
  assert.equal(sync("CA", 90).effectivePrice, 90);
  assert.equal(db.getItemById(abroad.id)!.status, "archived");
  assert.equal(sync("US", 60).id, home.id);
  assert.deepEqual(db.listItems({ status: "active" }).map((i) => [i.id, i.effectivePrice]), [[home.id, 90]]);

  // A link pasted from another site is a wish for that site and its currency.
  assert.equal(db.upsertItem(seen("US", 60, "manual")).item.id, abroad.id);
});

test("an item tracked by hand is not archived because it left its shop list", (t) => {
  const db = memoryDb(t);
  const saved = (ids: string[]) =>
    db.syncBucketItems("amazon", "amazon_saved", ids.map((id) => input(id, { bucket: "amazon_saved" })), true).syncedItems;
  const [pasted, again] = saved(["SAMPLE0001", "SAMPLE0002", "SAMPLE0003"]);
  saved(["SAMPLE0003"]);

  assert.equal(db.upsertItem(input("SAMPLE0001", { bucket: "manual", reactivate: "always" })).item.bucket, "manual");
  assert.equal(db.patchItem(again.id, { status: "active" })!.bucket, "manual");
  saved(["SAMPLE0003"]);
  assert.deepEqual([pasted, again].map((i) => db.getItemById(i.id)!.status), ["active", "active"]);
  saved(["SAMPLE0001", "SAMPLE0003"]);
  assert.equal(db.getItemById(pasted.id)!.bucket, "amazon_saved");

  // Archived by hand while in no shop list, then put in the cart: a new wish.
  db.patchItem(again.id, { status: "archived" });
  db.syncBucketItems("amazon", "amazon_cart", [input("SAMPLE0002", { bucket: "amazon_cart" })], true);
  assert.equal(db.getItemById(again.id)!.status, "active");
});

test("the Prime flag can be switched off, and is kept when nothing is said", (t) => {
  const db = memoryDb(t);
  db.upsertItem(input("SAMPLE0001", { isPrime: true }));
  assert.equal(db.upsertItem(input("SAMPLE0001")).item.isPrime, true);
  assert.equal(db.upsertItem(input("SAMPLE0001", { isPrime: false })).item.isPrime, false);
});

test("a hidden deal leaves the deal lists until the price drops", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001", { bucket: "manual" }));
  db.patchItem(item.id, { targetPrice: 120 });
  assert.equal(db.getOverview().counts.steals, 1);

  const hidden = db.patchItem(item.id, { dismissedDealAt: ago(0) })!;
  assert.equal(hidden.dismissedDealPrice, 100);
  assert.equal(hidden.dealHidden, true);
  assert.equal(db.getOverview().counts.steals, 0);
  assert.deepEqual(db.getOverview().stealsRightNow, []);

  assert.equal(db.upsertItem(input("SAMPLE0001")).item.dealHidden, true);
  assert.equal(db.upsertItem(input("SAMPLE0001", { listedPrice: 95 })).item.dealHidden, false);
  assert.equal(db.getOverview().counts.steals, 1);

  const shown = db.patchItem(item.id, { dismissedDealAt: null })!;
  assert.equal(shown.dismissedDealPrice, null);

  const snoozed = db.patchItem(item.id, { snoozedUntil: new Date(Date.now() + DAY_MS).toISOString() })!;
  assert.equal(snoozed.dealHidden, true);
  assert.equal(db.getOverview().counts.steals, 0);
});

test("scores follow our own history without claiming an all-time low", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001"));
  backdate(db, item.id, 20);
  addReading(db, item.id, 100, ago(10 * DAY_MS));
  assert.deepEqual(db.recalculateItemScore(item.id)!.scoreReasons, ["Price has not moved in 20 days of tracking"]);
  assert.equal(db.getItemById(item.id)!.dealScore, 0);

  const dropped = db.upsertItem(input("SAMPLE0001", { listedPrice: 60 })).item;
  assert.equal(dropped.scoreReasons[0], "Lowest price in 20 days of tracking");
  assert.ok(!dropped.scoreReasons.some((reason) => /all-time/i.test(reason)));
  assert.equal(dropped.dealScore, 15 + 40);

  // One old reading is not a history, however long ago it was.
  const once = db.upsertItem(input("SAMPLE0002")).item;
  backdate(db, once.id, 20);
  assert.deepEqual(db.recalculateItemScore(once.id)!.scoreReasons, ["Building price history"]);
});

test("the alerts of one item are not crowded out by other items", (t) => {
  const db = memoryDb(t);
  const quiet = db.upsertItem(input("SAMPLE0001")).item;
  const loud = db.upsertItem(input("SAMPLE0002")).item;
  const log = (itemId: number, title: string) =>
    db.recordAlertLog({
      itemId,
      radarDealId: null,
      channel: "discord",
      title,
      effectivePrice: 10,
      currency: "CAD",
      dealScore: 90,
      triggerReason: "Below target",
      status: "sent",
      detail: null,
    });
  log(quiet.id, "Quiet one");
  for (let i = 0; i < 80; i += 1) log(loud.id, `Loud ${i}`);

  assert.equal(db.listAlertLogs({ itemId: quiet.id }).length, 1);
  assert.equal(db.getItemDetail(quiet.id)!.alerts.length, 1);
  assert.equal(db.listAlertLogs().length, 60);
  assert.equal(db.listAlertLogs(5, "all").length, 5);
});

test("the same held back alert is counted, not written again", (t) => {
  const db = memoryDb(t);
  const item = db.upsertItem(input("SAMPLE0001")).item;
  const held = {
    itemId: item.id,
    radarDealId: null,
    channel: "discord" as const,
    title: item.title,
    effectivePrice: 100,
    currency: "CAD",
    dealScore: 80,
    triggerReason: "Lowest price in 20 days of tracking",
    status: "suppressed" as const,
    detail: "Quiet hours",
  };
  const first = db.recordAlertLog(held);
  const second = db.recordAlertLog({ ...held, triggerReason: "Lowest price in 21 days of tracking" });
  assert.equal(second.id, first.id);
  assert.equal(second.repeatCount, 2);
  assert.equal(db.listAlertLogs().length, 1);

  db.recordAlertLog({ ...held, status: "sent" });
  db.recordAlertLog({ ...held, status: "sent" });
  db.recordAlertLog({ ...held, status: "failed" });
  assert.equal(db.listAlertLogs().length, 4);
  // After a sent or failed entry the next held back one starts a new line.
  assert.notEqual(db.recordAlertLog(held).id, first.id);
});

test("an empty sync never archives unless the shop says the list is empty", (t) => {
  const db = memoryDb(t);
  const rows = ["SAMPLE0001", "SAMPLE0002"].map((id) => input(id, { bucket: "amazon_cart" }));
  db.syncBucketItems("amazon", "amazon_cart", rows, true);

  assert.equal(db.syncBucketItems("amazon", "amazon_cart", [], true).archived, 0);
  assert.equal(db.listItems({ status: "active" }).length, 2);
  assert.equal(db.syncBucketItems("amazon", "amazon_cart", rows.slice(0, 1), true).archived, 1);
  assert.equal(db.syncBucketItems("amazon", "amazon_cart", [], true, { confirmedEmpty: true }).archived, 1);
});

test("one country's cart never archives another country's", (t) => {
  const db = memoryDb(t);
  db.syncBucketItems("amazon", "amazon_cart", [input("SAMPLE0001", { bucket: "amazon_cart" })], true, { region: "CA" });

  const american = [input("SAMPLE0002", { bucket: "amazon_cart", region: "US" })];
  assert.equal(db.syncBucketItems("amazon", "amazon_cart", american, true, { region: "US" }).archived, 0);
  const empty = { confirmedEmpty: true, region: "US" as const };
  assert.equal(db.syncBucketItems("amazon", "amazon_cart", [], true, empty).archived, 1);
  assert.deepEqual(db.listItems({ status: "active" }).map((i) => i.externalId), ["SAMPLE0001"]);
});

test("a sync that fails half way changes nothing", (t) => {
  const db = memoryDb(t);
  db.syncBucketItems("amazon", "amazon_cart", [input("SAMPLE0001", { bucket: "amazon_cart" })], true);
  const broken = [
    input("SAMPLE0002", { bucket: "amazon_cart" }),
    input("SAMPLE0003", { bucket: "amazon_cart", url: null as unknown as string }),
  ];
  assert.throws(() => db.syncBucketItems("amazon", "amazon_cart", broken, true));
  assert.deepEqual(
    db.listItems({ status: "all" }).map((i) => [i.externalId, i.status]),
    [["SAMPLE0001", "active"]],
  );
  assert.equal(db.getSettings().cooldownHours, 168);
});

test("statements are reused and nested transactions roll back on their own", () => {
  const raw = new DatabaseSync(":memory:");
  const ctx = new DbContext(raw, { region: "CA", currency: "CAD", taxProvince: "ON", logRetentionDays: 0 });
  raw.exec("CREATE TABLE t (v INTEGER)");
  assert.equal(ctx.prepare("SELECT v FROM t"), ctx.prepare("SELECT v FROM t"));

  ctx.transaction(() => {
    ctx.prepare("INSERT INTO t VALUES (1)").run();
    assert.throws(() =>
      ctx.transaction(() => {
        ctx.prepare("INSERT INTO t VALUES (2)").run();
        throw new Error("inner");
      }),
    );
  });
  assert.deepEqual(ctx.prepare("SELECT v FROM t").all().map((r) => (r as { v: number }).v), [1]);
  raw.close();
});

test("settings are fresh after a write, from here or from another process", (t) => {
  const { open } = tempDir(t);
  const db = open();
  const other = open();
  assert.equal(db.getSettings().cooldownHours, 168);
  db.updateSettings({ cooldownHours: 24 });
  assert.equal(db.getSettings().cooldownHours, 24);
  other.updateSettings({ cooldownHours: 48 });
  assert.equal(db.getSettings().cooldownHours, 48);
});

test("a second start does not recalculate scores unless the rules changed", (t) => {
  const { open } = tempDir(t);
  const db = open();
  const { item } = db.upsertItem(input("SAMPLE0001"));
  db.db.prepare("UPDATE tracked_items SET deal_score = 77 WHERE id = ?").run(item.id);
  db.close();

  const same = open();
  assert.equal(same.getItemById(item.id)!.dealScore, 77);
  same.setSettingRaw("score_version", "1");
  same.close();

  const changed = open();
  assert.equal(changed.getItemById(item.id)!.dealScore, 0);
});

test("old log rows are pruned and prices are kept", (t) => {
  const db = memoryDb(t);
  const item = db.upsertItem(input("SAMPLE0001")).item;
  backdate(db, item.id, 900);
  for (const source of ["old", "new"]) {
    db.recordSyncEvent({
      source,
      bucket: "all",
      itemsSeen: 0,
      itemsAdded: 0,
      itemsUpdated: 0,
      itemsArchived: 0,
      alertsSent: 0,
      status: "ok",
      detail: null,
    });
  }
  db.db.prepare("UPDATE sync_events SET created_at = ? WHERE source = 'old'").run(ago(400 * DAY_MS));

  assert.deepEqual(db.pruneLogs(), { syncEvents: 1, alertLogs: 0 });
  assert.deepEqual(db.listSyncEvents().map((e) => e.source), ["new"]);
  assert.equal(db.listSnapshots(item.id).length, 1);

  const keeper = new VantageDatabase({ ...config, logRetentionDays: 0 }, ":memory:");
  t.after(() => keeper.close());
  keeper.recordSyncEvent({ ...db.listSyncEvents()[0], source: "old" });
  keeper.db.prepare("UPDATE sync_events SET created_at = ?").run(ago(4000 * DAY_MS));
  assert.deepEqual(keeper.pruneLogs(), { syncEvents: 0, alertLogs: 0 });
});

test("the trend holds the first reading, every change and the newest one", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001"));
  db.db.prepare("DELETE FROM price_snapshots").run();
  [100, 100, 100, 90, 90, 95, 95, 95].forEach((price, i) => addReading(db, item.id, price, ago((10 - i) * DAY_MS)));

  const [listed] = db.listItems({ includeTrend: true });
  assert.deepEqual(
    listed.trend!.map((point) => point.p),
    [100, 90, 95, 95],
  );
  assert.equal(db.listItems()[0].trend, undefined);
});

test("the cart value series covers 30 days and carries prices forward", (t) => {
  const db = memoryDb(t);
  const { item } = db.upsertItem(input("SAMPLE0001", { bucket: "amazon_cart", quantity: 2 }));
  backdate(db, item.id, 45);
  const series = db.getOverview().cartValueSeries;
  assert.equal(series.length, 30);
  assert.ok(series.every((point) => point.total === 200 && point.itemCount === 2));
});

test("the last sync is the newest event that changed something", (t) => {
  const db = memoryDb(t);
  const event = {
    source: "scheduler",
    bucket: "all",
    itemsSeen: 3,
    itemsAdded: 0,
    itemsUpdated: 3,
    itemsArchived: 0,
    alertsSent: 0,
    status: "ok" as const,
    detail: null,
  };
  const good = db.recordPriceCycle(event);
  const empty = { ...event, itemsUpdated: 0, status: "error" as const, detail: "Amazon refused all 3 price checks" };
  const first = db.recordPriceCycle(empty);
  const second = db.recordPriceCycle(empty);
  assert.equal(second.id, first.id);
  assert.equal(db.listSyncEvents().length, 2);
  assert.equal(db.getOverview().lastSyncAt, good.createdAt);
  assert.equal(db.getFreshness().lastAttemptStatus, "blocked");
});

test("the extension is out of date when it reports an older version or none", (t) => {
  const db = memoryDb(t);
  assert.equal(db.getExtensionStatus("0.6.0").updateAvailable, false);
  db.noteExtensionSeen(null);
  assert.equal(db.getExtensionStatus("0.6.0").updateAvailable, true);
  db.noteExtensionSeen("0.5.9");
  assert.equal(db.getExtensionStatus("0.6.0").updateAvailable, true);
  db.noteExtensionSeen("0.6.0");
  assert.equal(db.getExtensionStatus("0.6.0").updateAvailable, false);
  assert.equal(db.checkHealth(), true);
});
