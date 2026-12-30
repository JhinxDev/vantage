import { roundMoney } from "../scoring.js";
import type { OverviewData, TrackedItem } from "../types.js";
import { VANTAGE_VERSION } from "../version.js";
import { listCrossMarketComparisons } from "./comparisons.js";
import type { DbContext, Row } from "./context.js";
import { listItems } from "./item-reads.js";
import { getSettings } from "./settings.js";
import { dailyPrices } from "./snapshots.js";
import { getExtensionStatus, getFreshness } from "./status.js";

const DAY_MS = 86_400_000;
const SERIES_DAYS = 30;

/** What the cart cost at the end of each day, using the last price known by then. */
function cartValueSeries(ctx: DbContext, cartItems: TrackedItem[], nowMs: number): OverviewData["cartValueSeries"] {
  if (cartItems.length === 0) return [];
  const days = Array.from({ length: SERIES_DAYS }, (_, i) =>
    new Date(nowMs - (SERIES_DAYS - 1 - i) * DAY_MS).toISOString().slice(0, 10),
  );
  const { carried, byDay } = dailyPrices(ctx, cartItems.map((item) => item.id), days[0]);
  const current = new Map(carried);
  const series: OverviewData["cartValueSeries"] = [];

  for (const day of days) {
    let total = 0;
    let itemCount = 0;
    for (const item of cartItems) {
      const read = byDay.get(item.id)?.get(day);
      if (read !== undefined) current.set(item.id, read);
      let price = current.get(item.id) ?? null;
      if (price === null && day === days[days.length - 1]) price = item.effectivePrice;
      if (price !== null) {
        total += price * item.quantity;
        itemCount += item.quantity;
      }
    }
    if (itemCount > 0) series.push({ date: day, total: roundMoney(total), itemCount });
  }
  return series;
}

export function getOverview(ctx: DbContext): OverviewData {
  const activeItems = listItems(ctx, { status: "active" });
  const nowMs = Date.now();

  const stealsRightNow = activeItems.filter((item) => item.dealTier === "steal" && !item.dealHidden);
  const notableDrops = activeItems.filter((item) => item.dealTier === "strong" && !item.dealHidden).slice(0, 8);

  const cartItems = activeItems.filter((item) => item.bucket === "amazon_cart");
  let currentTotal = 0;
  let baselineTotal = 0;
  for (const item of cartItems) {
    if (item.effectivePrice === null) continue;
    currentTotal += item.effectivePrice * item.quantity;
    baselineTotal += (item.median90d ?? item.camelAvg90d ?? item.effectivePrice) * item.quantity;
  }

  const lastSync = ctx
    .prepare(
      `SELECT created_at FROM sync_events WHERE items_added > 0 OR items_updated > 0 OR items_archived > 0
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get() as Row | undefined;
  const recentAlerts = ctx
    .prepare("SELECT COUNT(*) AS n FROM alert_logs WHERE status = 'sent' AND created_at >= ?")
    .get(new Date(nowMs - DAY_MS).toISOString()) as Row;
  const radarNew = ctx.prepare("SELECT COUNT(*) AS n FROM radar_deals WHERE status = 'new'").get() as Row;

  const comparisons = listCrossMarketComparisons(ctx);
  const ebayDeals = comparisons.filter(
    (c) => c.link.winner === "ebay" && (c.link.bestMatchTier === "steal" || c.link.bestMatchTier === "strong"),
  );
  const ebaySteals = ebayDeals.filter((c) => c.link.bestMatchTier === "steal");
  const inBucket = (bucket: TrackedItem["bucket"]) => activeItems.filter((item) => item.bucket === bucket).length;

  return {
    counts: {
      active: activeItems.length,
      amazonCart: cartItems.length,
      amazonSaved: inBucket("amazon_saved"),
      ebayWatchlist: inBucket("ebay_watchlist"),
      manual: inBucket("manual"),
      steals: stealsRightNow.length,
      strong: activeItems.filter((item) => item.dealTier === "strong").length,
      radarNew: Number(radarNew.n),
      crossMarketLinked: comparisons.length,
      crossMarketEbayDeals: ebayDeals.length,
      crossMarketEbaySteals: ebaySteals.length,
    },
    cartTotals: {
      currentEffectiveTotal: roundMoney(currentTotal),
      baselineMedianTotal: roundMoney(baselineTotal),
      potentialSavings: roundMoney(Math.max(0, baselineTotal - currentTotal)),
      currency: getSettings(ctx).defaultCurrency,
    },
    stealsRightNow,
    crossMarketSteals: ebaySteals.slice(0, 6),
    notableDrops,
    cartValueSeries: cartValueSeries(ctx, cartItems, nowMs),
    freshness: getFreshness(ctx),
    extension: getExtensionStatus(ctx, VANTAGE_VERSION),
    lastSyncAt: lastSync ? String(lastSync.created_at) : null,
    recentAlertsCount: Number(recentAlerts.n),
  };
}
