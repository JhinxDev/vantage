import { isPlaceholderImageUrl, sanitizeImageUrl, sanitizeProductTitle } from "../collectors/amazon.js";
import { computeEffectivePrice } from "../scoring.js";
import type {
  FreshnessStatus,
  ItemBucket,
  ItemStatus,
  Marketplace,
  PriceSnapshot,
  RegionCode,
  SensitivityPreset,
  TrackedItem,
} from "../types.js";
import { ensureCrossMarketLink, getCrossMarketLinkByAmazonId, recalculateCrossMarketLink } from "./comparisons.js";
import { nowIso, positivePrice, type DbContext } from "./context.js";
import { getItemByExternal, getItemById } from "./item-reads.js";
import { recalculateItemScore } from "./scores.js";
import { getSettings } from "./settings.js";
import { recordSnapshot } from "./snapshots.js";
import { recordShopAnswer } from "./status.js";

export interface UpsertTrackedItemInput {
  marketplace: Marketplace;
  region: RegionCode;
  externalId: string;
  bucket: ItemBucket;
  url: string;
  title: string;
  imageUrl?: string | null;
  currency: string;
  quantity?: number;
  /** Null, zero or less means no price was read: the last known price stays. */
  listedPrice: number | null;
  couponDiscount?: number;
  couponText?: string | null;
  shippingCost?: number;
  inStock?: boolean;
  isPrime?: boolean;
  sellerName?: string | null;
  listingType?: "fixed" | "auction" | "unknown";
  auctionEndsAt?: string | null;
  freshnessStatus: FreshnessStatus;
  snapshotSource: PriceSnapshot["source"];
  camelAtlPrice?: number | null;
  camelAvg90d?: number | null;
  /**
   * What this write may do to an archived or purchased item. By default a check
   * changes nothing and every other source brings back an archived item only,
   * unless the user archived it.
   */
  reactivate?: "never" | "archived" | "always";
}

const PLACEHOLDER_TITLE = /^(?:(?:Amazon|eBay) Item [A-Z0-9]+|Unknown Item)$/;

function isAmazonList(bucket: ItemBucket): boolean {
  return bucket === "amazon_cart" || bucket === "amazon_saved";
}

export function upsertItem(ctx: DbContext, input: UpsertTrackedItemInput): { item: TrackedItem; created: boolean } {
  return ctx.transaction(() => {
    // The eBay watchlist is one list on every eBay site. Opened abroad it confirms the item of
    // the home site, whose price is in another currency and is therefore left alone. A price
    // check is about one site only and stays with its own item.
    const isWatchlistRow = input.bucket === "ebay_watchlist" && input.snapshotSource === "extension";
    const home = isWatchlistRow ? getSettings(ctx).defaultRegion : input.region;
    const atHome = home === input.region ? null : getItemByExternal(ctx, input.marketplace, home, input.externalId);
    if (atHome) {
      const seen = { ...input, url: atHome.url, listedPrice: null };
      return { item: updateExisting(ctx, atHome, seen), created: false };
    }
    const existing = getItemByExternal(ctx, input.marketplace, input.region, input.externalId);
    return existing
      ? { item: updateExisting(ctx, existing, input), created: false }
      : { item: insertNew(ctx, input), created: true };
  });
}

function insertNew(ctx: DbContext, input: UpsertTrackedItemInput): TrackedItem {
  const now = nowIso();
  const coupon = input.couponDiscount ?? 0;
  const shipping = input.shippingCost ?? 0;
  const effective = computeEffectivePrice(input.listedPrice, coupon, shipping);
  const listed = effective === null ? null : input.listedPrice;
  const confirmed = effective !== null && input.snapshotSource !== "baseline";

  const res = ctx
    .prepare(
      `INSERT INTO tracked_items (
         marketplace, region, external_id, bucket, url, title, image_url, currency, quantity,
         listed_price, coupon_discount, coupon_text, shipping_cost, effective_price,
         in_stock, is_prime, seller_name, listing_type, auction_ends_at,
         camel_atl_price, camel_avg_90d, freshness_status,
         last_checked_at, last_synced_at, last_price_at, status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
    )
    .run(
      input.marketplace,
      input.region,
      input.externalId,
      input.bucket,
      input.url,
      sanitizeProductTitle(input.title) || input.title,
      sanitizeImageUrl(input.imageUrl),
      input.currency,
      Math.max(1, input.quantity ?? 1),
      listed,
      coupon,
      input.couponText ?? null,
      shipping,
      effective,
      input.inStock === false ? 0 : 1,
      input.isPrime ? 1 : 0,
      input.sellerName ?? null,
      input.listingType ?? "fixed",
      input.auctionEndsAt ?? null,
      positivePrice(input.camelAtlPrice),
      positivePrice(input.camelAvg90d),
      input.freshnessStatus,
      input.snapshotSource === "live_check" ? now : null,
      input.snapshotSource === "extension" ? now : null,
      confirmed ? now : null,
      now,
      now,
    );
  const itemId = Number(res.lastInsertRowid);

  if (effective !== null) {
    recordSnapshot(ctx, itemId, {
      listedPrice: listed,
      couponDiscount: coupon,
      shippingCost: shipping,
      effectivePrice: effective,
      inStock: input.inStock !== false,
      source: input.snapshotSource,
      recordedAt: now,
    });
    if (input.snapshotSource === "live_check") recordShopAnswer(ctx, input.marketplace, false);
  }

  const scored = recalculateItemScore(ctx, itemId)!;
  if (input.marketplace === "amazon" && isAmazonList(input.bucket)) {
    ensureCrossMarketLink(ctx, itemId);
  }
  return scored;
}

/** Archived by hand while it was in a shop list, and as far as known it still is. */
function isLeftInShopList(ctx: DbContext, item: TrackedItem): boolean {
  if (item.status !== "archived" || item.bucket === "manual") return false;
  const row = ctx.prepare("SELECT archived_by_user AS yes FROM tracked_items WHERE id = ?").get(item.id);
  return Number(row?.yes) === 1;
}

/**
 * The list of an item that is tracked by hand. One that had left its shop list becomes a
 * manual item, or the next sync would archive it again. A sync that sees it puts it back.
 */
function listWhenTracked(ctx: DbContext, item: TrackedItem): ItemBucket {
  return item.status === "active" || isLeftInShopList(ctx, item) ? item.bucket : "manual";
}

function updateExisting(ctx: DbContext, existing: TrackedItem, input: UpsertTrackedItemInput): TrackedItem {
  const now = nowIso();

  const offeredCoupon = input.couponDiscount ?? 0;
  const offeredShipping = input.shippingCost ?? existing.shippingCost;
  const offeredEffective = computeEffectivePrice(input.listedPrice, offeredCoupon, offeredShipping);
  const priced = offeredEffective !== null;

  // Without a price every part of the old one stays, so the parts still add up.
  const listed = priced ? input.listedPrice : existing.listedPrice;
  const coupon = priced ? offeredCoupon : existing.couponDiscount;
  const couponText = priced && input.couponText !== undefined ? input.couponText : existing.couponText;
  const shipping = priced ? offeredShipping : existing.shippingCost;
  const effective = priced ? offeredEffective : existing.effectivePrice;
  const confirmed = priced && input.snapshotSource !== "baseline";

  const cleanedTitle = sanitizeProductTitle(input.title) || input.title;
  const keepTitle =
    !cleanedTitle || (PLACEHOLDER_TITLE.test(cleanedTitle) && !PLACEHOLDER_TITLE.test(existing.title));
  const storedImage = existing.imageUrl && !isPlaceholderImageUrl(existing.imageUrl) ? existing.imageUrl : null;
  const bucket = input.bucket === "manual" ? listWhenTracked(ctx, existing) : input.bucket;
  const inStock = input.inStock ?? existing.inStock;
  const reactivate = input.reactivate ?? (input.snapshotSource === "live_check" ? "never" : "archived");
  const status: ItemStatus =
    reactivate === "always" ||
    (reactivate === "archived" && existing.status === "archived" && !isLeftInShopList(ctx, existing))
      ? "active"
      : existing.status;
  const listingType =
    input.listingType && input.listingType !== "unknown" ? input.listingType : existing.listingType;
  const freshness =
    priced || input.freshnessStatus === "throttled" ? input.freshnessStatus : existing.freshnessStatus;

  ctx
    .prepare(
      `UPDATE tracked_items SET
         bucket = ?, url = ?, title = ?, image_url = ?, quantity = ?,
         listed_price = ?, coupon_discount = ?, coupon_text = ?, shipping_cost = ?, effective_price = ?,
         in_stock = ?, is_prime = ?,
         seller_name = COALESCE(?, seller_name),
         listing_type = ?,
         auction_ends_at = COALESCE(?, auction_ends_at),
         camel_atl_price = COALESCE(?, camel_atl_price),
         camel_avg_90d = COALESCE(?, camel_avg_90d),
         freshness_status = ?,
         last_checked_at = COALESCE(?, last_checked_at),
         last_synced_at = COALESCE(?, last_synced_at),
         last_price_at = COALESCE(?, last_price_at),
         check_failures = CASE WHEN ? THEN 0 ELSE check_failures END,
         status = ?,
         archived_by_user = CASE WHEN ? = 'active' THEN 0 ELSE archived_by_user END,
         updated_at = ?
       WHERE id = ?`,
    )
    .run(
      bucket,
      input.url,
      keepTitle ? existing.title : cleanedTitle,
      sanitizeImageUrl(input.imageUrl) ?? storedImage,
      Math.max(1, input.quantity ?? existing.quantity),
      listed,
      coupon,
      couponText,
      shipping,
      effective,
      inStock ? 1 : 0,
      (input.isPrime ?? existing.isPrime) ? 1 : 0,
      input.sellerName ?? null,
      listingType,
      input.auctionEndsAt ?? null,
      positivePrice(input.camelAtlPrice),
      positivePrice(input.camelAvg90d),
      freshness,
      input.snapshotSource === "live_check" ? now : null,
      input.snapshotSource === "extension" ? now : null,
      confirmed ? now : null,
      confirmed ? 1 : 0,
      status,
      status,
      now,
      existing.id,
    );

  if (priced) {
    recordSnapshot(ctx, existing.id, {
      listedPrice: listed,
      couponDiscount: coupon,
      shippingCost: shipping,
      effectivePrice: offeredEffective,
      inStock,
      source: input.snapshotSource,
      recordedAt: now,
    });
    if (input.snapshotSource === "live_check") recordShopAnswer(ctx, existing.marketplace, false);
  }

  const updated = recalculateItemScore(ctx, existing.id)!;
  if (existing.marketplace === "amazon" && getCrossMarketLinkByAmazonId(ctx, existing.id)) {
    recalculateCrossMarketLink(ctx, existing.id);
  }
  return updated;
}

/** Rescores after a change and keeps the eBay comparison of an Amazon item in step. */
function refreshDerived(ctx: DbContext, itemId: number): TrackedItem | null {
  const updated = recalculateItemScore(ctx, itemId);
  if (updated && updated.marketplace === "amazon") {
    if (isAmazonList(updated.bucket)) ensureCrossMarketLink(ctx, itemId);
    if (getCrossMarketLinkByAmazonId(ctx, itemId)) recalculateCrossMarketLink(ctx, itemId);
  }
  return updated;
}

export function updateItemBaselines(
  ctx: DbContext,
  itemId: number,
  camelAtlPrice: number | null,
  camelAvg90d: number | null,
): TrackedItem | null {
  return ctx.transaction(() => {
    ctx
      .prepare(
        `UPDATE tracked_items SET
           camel_atl_price = COALESCE(?, camel_atl_price),
           camel_avg_90d = COALESCE(?, camel_avg_90d),
           updated_at = ?
         WHERE id = ?`,
      )
      .run(positivePrice(camelAtlPrice), positivePrice(camelAvg90d), nowIso(), itemId);
    return refreshDerived(ctx, itemId);
  });
}

export interface ItemPatch {
  targetPrice?: number | null;
  sensitivity?: SensitivityPreset | null;
  bucket?: ItemBucket;
  status?: ItemStatus;
  snoozedUntil?: string | null;
  dismissedDealAt?: string | null;
}

export function patchItem(ctx: DbContext, itemId: number, patch: ItemPatch): TrackedItem | null {
  return ctx.transaction(() => {
    const existing = getItemById(ctx, itemId);
    if (!existing) return null;

    const dismissedAt = patch.dismissedDealAt !== undefined ? patch.dismissedDealAt : existing.dismissedDealAt;
    // Hiding remembers the price it hid, so only a lower one brings the deal back.
    const dismissedPrice =
      patch.dismissedDealAt === undefined
        ? existing.dismissedDealPrice
        : patch.dismissedDealAt === null
          ? null
          : existing.effectivePrice;

    ctx
      .prepare(
        `UPDATE tracked_items SET
           target_price = ?, sensitivity = ?, bucket = ?, status = ?,
           archived_by_user = CASE ? WHEN 'archived' THEN 1 WHEN 'unchanged' THEN archived_by_user ELSE 0 END,
           snoozed_until = ?,
           dismissed_deal_at = ?, dismissed_deal_price = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.targetPrice !== undefined ? positivePrice(patch.targetPrice) : existing.targetPrice,
        patch.sensitivity !== undefined ? patch.sensitivity : existing.sensitivity,
        patch.bucket ?? (patch.status === "active" ? listWhenTracked(ctx, existing) : existing.bucket),
        patch.status ?? existing.status,
        patch.status ?? "unchanged",
        patch.snoozedUntil !== undefined ? patch.snoozedUntil : existing.snoozedUntil,
        dismissedAt,
        dismissedPrice,
        nowIso(),
        itemId,
      );
    return refreshDerived(ctx, itemId);
  });
}

/** A check that ended without a price. It never moves `last_price_at` or `updated_at`. */
export function markItemChecked(ctx: DbContext, itemId: number, outcome: "throttled" | "error" | "no_price"): void {
  ctx.transaction(() => {
    const item = getItemById(ctx, itemId);
    if (!item) return;
    const freshness: FreshnessStatus =
      outcome === "throttled"
        ? "throttled"
        : outcome === "no_price" && item.freshnessStatus === "throttled"
          ? "stale"
          : item.freshnessStatus;
    ctx
      .prepare(
        "UPDATE tracked_items SET last_checked_at = ?, check_failures = check_failures + 1, freshness_status = ? WHERE id = ?",
      )
      .run(nowIso(), freshness, itemId);
    // A network error says nothing about whether the shop refuses us.
    if (outcome !== "error") recordShopAnswer(ctx, item.marketplace, outcome === "throttled");
  });
}

export function markItemFreshness(
  ctx: DbContext,
  itemId: number,
  freshnessStatus: FreshnessStatus,
  checked: boolean,
): void {
  ctx
    .prepare(
      "UPDATE tracked_items SET freshness_status = ?, last_checked_at = CASE WHEN ? THEN ? ELSE last_checked_at END WHERE id = ?",
    )
    .run(freshnessStatus, checked ? 1 : 0, nowIso(), itemId);
}

export function markItemAlerted(ctx: DbContext, itemId: number, effectivePrice: number | null): void {
  const now = nowIso();
  ctx
    .prepare("UPDATE tracked_items SET last_alerted_at = ?, last_alerted_price = ?, updated_at = ? WHERE id = ?")
    .run(now, effectivePrice, now, itemId);
}

export function deleteItem(ctx: DbContext, itemId: number): boolean {
  return ctx.prepare("DELETE FROM tracked_items WHERE id = ?").run(itemId).changes > 0;
}

export interface SyncOptions {
  /** The shop itself says the list is empty, so an empty `inputs` may archive what was in it. */
  confirmedEmpty?: boolean;
  /** The list belongs to this country's shop, so items of other countries cannot be missing from it. */
  region?: RegionCode;
}

export function syncBucketItems(
  ctx: DbContext,
  marketplace: Marketplace,
  bucket: ItemBucket,
  inputs: UpsertTrackedItemInput[],
  archiveMissing: boolean,
  options: SyncOptions = {},
): { added: number; updated: number; archived: number; syncedItems: TrackedItem[] } {
  return ctx.transaction(() => {
    let added = 0;
    let updated = 0;
    const syncedItems: TrackedItem[] = [];
    for (const input of inputs) {
      const res = upsertItem(ctx, input);
      if (res.created) added += 1;
      else updated += 1;
      syncedItems.push(res.item);
    }

    // An empty list is far more often a page that did not load than an emptied cart.
    let archived = 0;
    if (archiveMissing && (inputs.length > 0 || options.confirmedEmpty === true)) {
      const seen = JSON.stringify(syncedItems.map((item) => item.id));
      const missing = `marketplace = ? AND bucket = ? AND region = COALESCE(?, region)
        AND id NOT IN (SELECT value FROM json_each(?))`;
      // It has left the shop's list too, so adding it there again brings it back here.
      ctx
        .prepare(`UPDATE tracked_items SET archived_by_user = 0 WHERE archived_by_user = 1 AND ${missing}`)
        .run(marketplace, bucket, options.region ?? null, seen);
      archived = Number(
        ctx
          .prepare(`UPDATE tracked_items SET status = 'archived', updated_at = ? WHERE status = 'active' AND ${missing}`)
          .run(nowIso(), marketplace, bucket, options.region ?? null, seen).changes,
      );
    }
    return { added, updated, archived, syncedItems };
  });
}
