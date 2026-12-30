import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { sanitizeImageUrl, sanitizeProductTitle } from "../collectors/amazon.js";
import { nowIso, type DbContext, type Row } from "./context.js";
import { BASE_SCHEMA } from "./schema.js";
import { recalculateAllScores, SCORE_VERSION } from "./scores.js";
import { setSettingRaw } from "./settings.js";

/** Each step runs once, in its own transaction. `PRAGMA user_version` records the last one done. */
const STEPS: Array<{ version: number; up: (ctx: DbContext) => void }> = [
  { version: 1, up: (ctx) => ctx.db.exec(BASE_SCHEMA) },
  { version: 2, up: upgradeToPriceHistory },
];

export const SCHEMA_VERSION = STEPS[STEPS.length - 1].version;

export function runMigrations(ctx: DbContext, dbPath: string): void {
  const current = Number((ctx.db.prepare("PRAGMA user_version").get() as Row).user_version);
  if (current >= SCHEMA_VERSION) return;

  const tables = ctx.db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'tracked_items'");
  if (dbPath !== ":memory:" && Number((tables.get() as Row).n) > 0) backUp(ctx, dbPath);

  for (const step of STEPS) {
    if (step.version <= current) continue;
    ctx.transaction(() => {
      step.up(ctx);
      ctx.db.exec(`PRAGMA user_version = ${step.version}`);
    });
  }
}

/** How much history a database holds, or null when it cannot be read. */
function countReadings(path: string): number | null {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      return Number(db.prepare("SELECT COUNT(*) AS n FROM price_snapshots").get()?.n);
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/**
 * Keeps the file as it was before the upgrade. Without that copy nothing is changed. An earlier
 * copy is replaced when this one holds at least as much. Otherwise it stays, under a dated name.
 */
function backUp(ctx: DbContext, dbPath: string): void {
  const target = join(dirname(dbPath), "backups", `vantage-before-v${SCHEMA_VERSION}.sqlite`);
  // Written under another name first, so a half written copy never passes for a backup.
  const partial = `${target}.partial`;
  try {
    mkdirSync(dirname(target), { recursive: true });
    rmSync(partial, { force: true });
    ctx.db.prepare("VACUUM INTO ?").run(partial);
    if (existsSync(target)) {
      const kept = countReadings(target);
      if (kept === null || kept > (countReadings(partial) ?? 0)) {
        renameSync(target, target.replace(".sqlite", `-kept-${nowIso().replace(/[:.]/g, "-")}.sqlite`));
      }
    }
    renameSync(partial, target);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Vantage could not back up its database to ${target} before upgrading it, so nothing was changed. ` +
        `Check the free space and the folder permissions. (${reason})`,
    );
  }
}

function upgradeToPriceHistory(ctx: DbContext): void {
  ctx.db.exec(`
    ALTER TABLE tracked_items ADD COLUMN dismissed_deal_price REAL;
    ALTER TABLE tracked_items ADD COLUMN last_price_at TEXT;
    ALTER TABLE tracked_items ADD COLUMN first_price_at TEXT;
    ALTER TABLE tracked_items ADD COLUMN check_failures INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tracked_items ADD COLUMN previous_price REAL;
    ALTER TABLE tracked_items ADD COLUMN price_changed_at TEXT;
    ALTER TABLE tracked_items ADD COLUMN price_change_count INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE tracked_items ADD COLUMN archived_by_user INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE alert_logs ADD COLUMN repeat_count INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE alert_logs ADD COLUMN last_seen_at TEXT;
    UPDATE alert_logs SET last_seen_at = created_at;

    -- Holds the price too, so trends and daily values are read from the index alone.
    DROP INDEX IF EXISTS idx_price_snapshots_item_time;
    CREATE INDEX IF NOT EXISTS idx_price_snapshots_item_price
      ON price_snapshots(item_id, recorded_at, id, effective_price);
    CREATE INDEX IF NOT EXISTS idx_alert_logs_item_time ON alert_logs(item_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sync_events_time ON sync_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sync_events_source_time ON sync_events(source, created_at DESC);
  `);

  repairPrices(ctx);
  fillPriceHistory(ctx);
  cleanTitlesAndImages(ctx);
  // The scoring rules changed with this version.
  recalculateAllScores(ctx);
  setSettingRaw(ctx, "score_version", SCORE_VERSION);
}

/** Up to 0.5.2 a price of 0 was stored as a real price. No row is deleted. */
function repairPrices(ctx: DbContext): void {
  const newest = (column: string) =>
    `(SELECT s.${column} FROM price_snapshots s WHERE s.item_id = tracked_items.id AND s.effective_price > 0
      ORDER BY s.recorded_at DESC, s.id DESC LIMIT 1)`;
  ctx.db.exec(`
    UPDATE price_snapshots
    SET effective_price = NULL, listed_price = CASE WHEN listed_price <= 0 THEN NULL ELSE listed_price END
    WHERE effective_price <= 0 OR listed_price <= 0;

    UPDATE tracked_items SET
      listed_price = ${newest("listed_price")},
      coupon_discount = COALESCE(${newest("coupon_discount")}, 0),
      shipping_cost = COALESCE(${newest("shipping_cost")}, 0),
      effective_price = ${newest("effective_price")}
    WHERE effective_price <= 0 OR listed_price <= 0;

    UPDATE tracked_items SET camel_atl_price = NULL WHERE camel_atl_price <= 0;
    UPDATE tracked_items SET camel_avg_90d = NULL WHERE camel_avg_90d <= 0;
    UPDATE radar_deals SET price = NULL WHERE price <= 0;
  `);
}

function fillPriceHistory(ctx: DbContext): void {
  interface History {
    first: string;
    last: string;
    price: number;
    previous: number | null;
    changedAt: string | null;
    changes: number;
  }
  const histories = new Map<number, History>();
  const readings = ctx.db.prepare(
    "SELECT item_id, effective_price, recorded_at FROM price_snapshots WHERE effective_price > 0 ORDER BY item_id, recorded_at, id",
  );
  for (const row of readings.iterate() as Iterable<Row>) {
    const id = Number(row.item_id);
    const price = Number(row.effective_price);
    const at = String(row.recorded_at);
    const history = histories.get(id);
    if (!history) {
      histories.set(id, { first: at, last: at, price, previous: null, changedAt: null, changes: 0 });
      continue;
    }
    if (Math.abs(price - history.price) > 0.005) {
      history.previous = history.price;
      history.changedAt = at;
      history.changes += 1;
      history.price = price;
    }
    history.last = at;
  }

  const update = ctx.db.prepare(
    `UPDATE tracked_items SET first_price_at = ?, last_price_at = ?, previous_price = ?,
       price_changed_at = ?, price_change_count = ? WHERE id = ?`,
  );
  for (const [id, h] of histories) update.run(h.first, h.last, h.previous, h.changedAt, h.changes, id);

  // A price with no reading behind it counts from the day the item was added.
  ctx.db.exec(`
    UPDATE tracked_items SET first_price_at = created_at, last_price_at = created_at
    WHERE last_price_at IS NULL AND effective_price > 0;

    UPDATE tracked_items SET dismissed_deal_price = COALESCE(
      (SELECT s.effective_price FROM price_snapshots s
       WHERE s.item_id = tracked_items.id AND s.effective_price > 0 AND s.recorded_at <= tracked_items.dismissed_deal_at
       ORDER BY s.recorded_at DESC, s.id DESC LIMIT 1),
      effective_price)
    WHERE dismissed_deal_at IS NOT NULL;
  `);
}

function cleanTitlesAndImages(ctx: DbContext): void {
  const rows = ctx.db.prepare("SELECT id, title, image_url FROM tracked_items").all() as Row[];
  const update = ctx.db.prepare("UPDATE tracked_items SET title = ?, image_url = ? WHERE id = ?");
  for (const row of rows) {
    const title = String(row.title);
    const image = row.image_url === null ? null : String(row.image_url);
    const cleanedTitle = sanitizeProductTitle(title) || title;
    const cleanedImage = sanitizeImageUrl(image);
    if (cleanedTitle !== title || cleanedImage !== image) update.run(cleanedTitle, cleanedImage, Number(row.id));
  }
}
