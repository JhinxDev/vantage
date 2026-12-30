import { isDealHidden } from "../scoring.js";
import type {
  FreshnessStatus,
  ItemBucket,
  ItemStatus,
  Marketplace,
  PriceStatus,
  RegionCode,
  SensitivityPreset,
  TrackedItem,
} from "../types.js";
import { parseJsonArray, type DbContext, type Row } from "./context.js";
import { trendsFor } from "./snapshots.js";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export function priceStatusFor(lastPriceAt: string | null, nowMs: number): PriceStatus {
  const at = lastPriceAt ? Date.parse(lastPriceAt) : Number.NaN;
  if (!Number.isFinite(at)) return "none";
  const age = nowMs - at;
  if (age <= DAY_MS) return "fresh";
  return age <= 3 * DAY_MS ? "aging" : "stale";
}

function daysSince(iso: string | null, nowMs: number): number {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? Math.max(0, Math.floor((nowMs - at) / DAY_MS)) : 0;
}

function text(value: unknown): string | null {
  return value ? String(value) : null;
}

function num(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

export function mapTrackedItem(row: Row, nowMs = Date.now()): TrackedItem {
  const effectivePrice = num(row.effective_price);
  const snoozedUntil = text(row.snoozed_until);
  const dismissedDealAt = text(row.dismissed_deal_at);
  const dismissedDealPrice = num(row.dismissed_deal_price);
  const lastPriceAt = text(row.last_price_at);
  return {
    id: Number(row.id),
    marketplace: row.marketplace as Marketplace,
    region: row.region as RegionCode,
    externalId: String(row.external_id),
    bucket: row.bucket as ItemBucket,
    url: String(row.url),
    title: String(row.title),
    imageUrl: text(row.image_url),
    currency: String(row.currency),
    quantity: Number(row.quantity ?? 1),
    listedPrice: num(row.listed_price),
    couponDiscount: Number(row.coupon_discount ?? 0),
    couponText: text(row.coupon_text),
    shippingCost: Number(row.shipping_cost ?? 0),
    effectivePrice,
    targetPrice: num(row.target_price),
    sensitivity: row.sensitivity ? (String(row.sensitivity) as SensitivityPreset) : null,
    inStock: Number(row.in_stock ?? 1) === 1,
    isPrime: Number(row.is_prime ?? 0) === 1,
    sellerName: text(row.seller_name),
    listingType: (row.listing_type as TrackedItem["listingType"]) || "fixed",
    auctionEndsAt: text(row.auction_ends_at),
    camelAtlPrice: num(row.camel_atl_price),
    camelAvg90d: num(row.camel_avg_90d),
    median90d: num(row.median_90d),
    lowestObserved: num(row.lowest_observed),
    highestObserved: num(row.highest_observed),
    dealScore: Number(row.deal_score ?? 0),
    dealTier: (row.deal_tier as TrackedItem["dealTier"]) || "unknown",
    scoreReasons: parseJsonArray<string>(row.score_reasons_json, []),
    freshnessStatus: (row.freshness_status as FreshnessStatus) || "baseline_only",
    lastCheckedAt: text(row.last_checked_at),
    lastSyncedAt: text(row.last_synced_at),
    lastAlertedAt: text(row.last_alerted_at),
    lastAlertedPrice: num(row.last_alerted_price),
    snoozedUntil,
    dismissedDealAt,
    dismissedDealPrice,
    dealHidden: isDealHidden({ snoozedUntil, dismissedDealAt, dismissedDealPrice, effectivePrice }, nowMs),
    lastPriceAt,
    priceStatus: priceStatusFor(lastPriceAt, nowMs),
    checkFailures: Number(row.check_failures ?? 0),
    trackingDays: daysSince(text(row.first_price_at), nowMs),
    priceChangeCount: Number(row.price_change_count ?? 0),
    previousPrice: num(row.previous_price),
    priceChangedAt: text(row.price_changed_at),
    status: (row.status as ItemStatus) || "active",
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export interface ItemFilters {
  bucket?: ItemBucket | "all";
  status?: ItemStatus | "all";
  tier?: TrackedItem["dealTier"] | "all";
  search?: string;
  includeTrend?: boolean;
}

export function listItems(ctx: DbContext, filters: ItemFilters = {}): TrackedItem[] {
  const clauses: string[] = [];
  const params: string[] = [];

  if (filters.bucket && filters.bucket !== "all") {
    clauses.push("bucket = ?");
    params.push(filters.bucket);
  }
  if (filters.status && filters.status !== "all") {
    clauses.push("status = ?");
    params.push(filters.status);
  }
  if (filters.tier && filters.tier !== "all") {
    clauses.push("deal_tier = ?");
    params.push(filters.tier);
  }
  if (filters.search && filters.search.trim()) {
    clauses.push("(LOWER(title) LIKE ? OR LOWER(external_id) LIKE ?)");
    const q = `%${filters.search.trim().toLowerCase()}%`;
    params.push(q, q);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = ctx
    .prepare(`SELECT * FROM tracked_items ${where} ORDER BY deal_score DESC, updated_at DESC`)
    .all(...params) as Row[];
  const nowMs = Date.now();
  const items = rows.map((row) => mapTrackedItem(row, nowMs));

  if (filters.includeTrend) {
    const trends = trendsFor(ctx, items.map((item) => item.id), nowMs);
    for (const item of items) item.trend = trends.get(item.id) ?? [];
  }
  return items;
}

export function getItemById(ctx: DbContext, id: number): TrackedItem | null {
  const row = ctx.prepare("SELECT * FROM tracked_items WHERE id = ?").get(id) as Row | undefined;
  return row ? mapTrackedItem(row) : null;
}

/** An eBay listing number is the same on every eBay site. */
export function getEbayItemOfAnyRegion(ctx: DbContext, externalId: string): TrackedItem | null {
  const row = ctx
    .prepare("SELECT * FROM tracked_items WHERE marketplace = 'ebay' AND external_id = ? ORDER BY id LIMIT 1")
    .get(externalId) as Row | undefined;
  return row ? mapTrackedItem(row) : null;
}

export function getItemByExternal(
  ctx: DbContext,
  marketplace: Marketplace,
  region: RegionCode,
  externalId: string,
): TrackedItem | null {
  const row = ctx
    .prepare("SELECT * FROM tracked_items WHERE marketplace = ? AND region = ? AND external_id = ?")
    .get(marketplace, region, externalId) as Row | undefined;
  return row ? mapTrackedItem(row) : null;
}
