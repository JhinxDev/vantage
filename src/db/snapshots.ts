import type { PriceSnapshot, TrendPoint } from "../types.js";
import type { DbContext, Row } from "./context.js";

const DAY_MS = 86_400_000;
/** An unchanged price is stored again only once the newest reading is this old. */
const UNCHANGED_ROW_GAP_MS = 20 * 3_600_000;

export interface SnapshotInput {
  listedPrice: number | null;
  couponDiscount: number;
  shippingCost: number;
  effectivePrice: number;
  inStock: boolean;
  source: PriceSnapshot["source"];
  recordedAt: string;
}

/** The newest `limit` readings, returned oldest first. */
export function listSnapshots(ctx: DbContext, itemId: number, limit = 1000): PriceSnapshot[] {
  const rows = ctx
    .prepare("SELECT * FROM price_snapshots WHERE item_id = ? ORDER BY recorded_at DESC, id DESC LIMIT ?")
    .all(itemId, limit) as Row[];
  return rows.reverse().map((row) => ({
    id: Number(row.id),
    itemId: Number(row.item_id),
    listedPrice: row.listed_price === null ? null : Number(row.listed_price),
    couponDiscount: Number(row.coupon_discount ?? 0),
    shippingCost: Number(row.shipping_cost ?? 0),
    effectivePrice: row.effective_price === null ? null : Number(row.effective_price),
    inStock: Number(row.in_stock ?? 1) === 1,
    source: row.source as PriceSnapshot["source"],
    recordedAt: String(row.recorded_at),
  }));
}

/** Every priced reading, oldest first. Scoring needs all of them for the true low and high. */
export function priceReadings(ctx: DbContext, itemId: number): Array<{ effectivePrice: number; recordedAt: string }> {
  return ctx
    .prepare(
      `SELECT effective_price AS effectivePrice, recorded_at AS recordedAt FROM price_snapshots
       WHERE item_id = ? AND effective_price > 0 ORDER BY recorded_at, id`,
    )
    .all(itemId) as unknown as Array<{ effectivePrice: number; recordedAt: string }>;
}

/** Stores a priced reading and keeps the item's price history columns current. */
export function recordSnapshot(ctx: DbContext, itemId: number, snap: SnapshotInput): void {
  const latest = ctx
    .prepare(
      `SELECT effective_price, in_stock, recorded_at FROM price_snapshots
       WHERE item_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    )
    .get(itemId) as Row | undefined;

  if (latest && latest.effective_price === snap.effectivePrice && Number(latest.in_stock) === (snap.inStock ? 1 : 0)) {
    const age = Date.parse(snap.recordedAt) - Date.parse(String(latest.recorded_at));
    if (age < UNCHANGED_ROW_GAP_MS) return;
  }

  const lastPriced = ctx
    .prepare(
      `SELECT effective_price FROM price_snapshots
       WHERE item_id = ? AND effective_price > 0 ORDER BY recorded_at DESC, id DESC LIMIT 1`,
    )
    .get(itemId) as Row | undefined;
  const previous = lastPriced ? Number(lastPriced.effective_price) : null;
  const changed = previous !== null && Math.abs(previous - snap.effectivePrice) > 0.005;

  ctx
    .prepare(
      `INSERT INTO price_snapshots (
         item_id, listed_price, coupon_discount, shipping_cost, effective_price, in_stock, source, recorded_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      itemId,
      snap.listedPrice,
      snap.couponDiscount,
      snap.shippingCost,
      snap.effectivePrice,
      snap.inStock ? 1 : 0,
      snap.source,
      snap.recordedAt,
    );

  ctx
    .prepare("UPDATE tracked_items SET first_price_at = COALESCE(first_price_at, ?) WHERE id = ?")
    .run(snap.recordedAt, itemId);
  if (changed) {
    ctx
      .prepare(
        `UPDATE tracked_items SET previous_price = ?, price_changed_at = ?,
           price_change_count = price_change_count + 1 WHERE id = ?`,
      )
      .run(previous, snap.recordedAt, itemId);
  }
}

/** Last 90 days per item: the first reading, every change and the newest reading. One query for all items. */
export function trendsFor(ctx: DbContext, itemIds: number[], nowMs = Date.now()): Map<number, TrendPoint[]> {
  const statement = ctx.prepare(
    `SELECT item_id, recorded_at, effective_price FROM price_snapshots
     WHERE item_id IN (SELECT value FROM json_each(?)) AND recorded_at >= ? AND effective_price > 0
     ORDER BY item_id, recorded_at, id`,
  );
  // Tens of thousands of rows: arrays are several times cheaper to build than objects.
  statement.setReturnArrays(true);
  const rows = statement.all(
    JSON.stringify(itemIds),
    new Date(nowMs - 90 * DAY_MS).toISOString(),
  ) as unknown as Array<[number, string, number]>;

  const trends = new Map<number, TrendPoint[]>();
  for (let i = 0; i < rows.length; i += 1) {
    const [itemId, t, p] = rows[i];
    let points = trends.get(itemId);
    if (!points) trends.set(itemId, (points = []));
    const newest = i + 1 === rows.length || rows[i + 1][0] !== itemId;
    if (newest || points.length === 0 || points[points.length - 1].p !== p) points.push({ t, p });
  }
  return trends;
}

/**
 * The last price of each item on each calendar day since `sinceDay` (YYYY-MM-DD),
 * plus the price it carried into that window.
 */
export function dailyPrices(
  ctx: DbContext,
  itemIds: number[],
  sinceDay: string,
): { carried: Map<number, number>; byDay: Map<number, Map<string, number>> } {
  const ids = JSON.stringify(itemIds);
  const since = `${sinceDay}T00:00:00.000Z`;
  // SQLite takes the other columns from the row that holds MAX(recorded_at).
  const carriedRows = ctx
    .prepare(
      `SELECT item_id, effective_price, MAX(recorded_at) FROM price_snapshots
       WHERE item_id IN (SELECT value FROM json_each(?)) AND recorded_at < ? AND effective_price > 0
       GROUP BY item_id`,
    )
    .all(ids, since) as Row[];
  const dayRows = ctx
    .prepare(
      `SELECT item_id, substr(recorded_at, 1, 10) AS day, effective_price, MAX(recorded_at) FROM price_snapshots
       WHERE item_id IN (SELECT value FROM json_each(?)) AND recorded_at >= ? AND effective_price > 0
       GROUP BY item_id, day`,
    )
    .all(ids, since) as Row[];

  const carried = new Map(carriedRows.map((row) => [Number(row.item_id), Number(row.effective_price)]));
  const byDay = new Map<number, Map<string, number>>();
  for (const row of dayRows) {
    const id = Number(row.item_id);
    let days = byDay.get(id);
    if (!days) byDay.set(id, (days = new Map()));
    days.set(String(row.day), Number(row.effective_price));
  }
  return { carried, byDay };
}
