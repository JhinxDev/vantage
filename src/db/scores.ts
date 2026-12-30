import { computeHistoricalStats, scoreItemDeal, type HistoricalStats } from "../scoring.js";
import type { DealScoreResult, TrackedItem } from "../types.js";
import type { DbContext } from "./context.js";
import { getItemById } from "./item-reads.js";
import { priceReadings } from "./snapshots.js";

/** Bump when a scoring rule changes: stored scores are then recalculated once on the next start. */
export const SCORE_VERSION = "2";

/** The one place that turns an item and its readings into a score, for storage and for alerts. */
export function evaluateItemScore(
  ctx: DbContext,
  item: TrackedItem,
): { result: DealScoreResult; stats: HistoricalStats } {
  const stats = computeHistoricalStats(priceReadings(ctx, item.id));
  const result = scoreItemDeal({
    effectivePrice: item.effectivePrice,
    listedPrice: item.listedPrice,
    couponDiscount: item.couponDiscount,
    targetPrice: item.targetPrice,
    inStock: item.inStock,
    camelAtlPrice: item.camelAtlPrice,
    camelAvg90d: item.camelAvg90d,
    median90d: stats.median90d,
    lowestObserved: stats.priorLowestObserved,
    observedDays: stats.observedDays,
    knownDays: stats.knownDays,
    trackingDays: item.trackingDays,
    priceChangeCount: item.priceChangeCount,
    listingType: item.listingType,
    auctionEndsAt: item.auctionEndsAt,
  });
  return { result, stats };
}

/** Writes the score columns. It does not move `updated_at`: recalculating is not a change to the item. */
export function recalculateItemScore(ctx: DbContext, itemId: number): TrackedItem | null {
  const item = getItemById(ctx, itemId);
  if (!item) return null;
  const { result, stats } = evaluateItemScore(ctx, item);
  ctx
    .prepare(
      `UPDATE tracked_items SET
         median_90d = ?, lowest_observed = ?, highest_observed = ?,
         deal_score = ?, deal_tier = ?, score_reasons_json = ?
       WHERE id = ?`,
    )
    .run(
      result.effectiveMedian90d,
      stats.lowestObserved,
      stats.highestObserved,
      result.score,
      result.tier,
      JSON.stringify(result.reasons),
      itemId,
    );
  return getItemById(ctx, itemId);
}

export function recalculateAllScores(ctx: DbContext): void {
  ctx.transaction(() => {
    const rows = ctx.prepare("SELECT id FROM tracked_items").all() as Array<{ id: number }>;
    for (const row of rows) recalculateItemScore(ctx, Number(row.id));
  });
}
