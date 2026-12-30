import type { EvaluatedEbayHuntResult } from "../collectors/ebay-hunts.js";
import type { EbayBuyingFormat, EbayConditionFilter, EbayHunt, EbayHuntListing, EbayListingTier } from "../types.js";
import { nowIso, parseJsonArray, type DbContext, type Row } from "./context.js";

export interface NewEbayHunt {
  name?: string;
  query: string;
  includeKeywords?: string[];
  excludeKeywords?: string[];
  canadaOnly?: boolean;
  conditionFilter?: EbayConditionFilter;
  buyingFormat?: EbayBuyingFormat;
  targetPrice?: number | null;
  notifyDiscord?: boolean;
  enabled?: boolean;
}

export type EbayHuntPatch = Partial<Required<NewEbayHunt>>;

function mapHunt(row: Row): EbayHunt {
  return {
    id: Number(row.id),
    name: String(row.name),
    query: String(row.query),
    includeKeywords: parseJsonArray<string>(row.include_keywords_json, []),
    excludeKeywords: parseJsonArray<string>(row.exclude_keywords_json, []),
    canadaOnly: Number(row.canada_only ?? 1) === 1,
    conditionFilter: (row.condition_filter as EbayConditionFilter) || "any",
    buyingFormat: (row.buying_format as EbayBuyingFormat) || "all",
    targetPrice: row.target_price === null ? null : Number(row.target_price),
    notifyDiscord: Number(row.notify_discord ?? 1) === 1,
    enabled: Number(row.enabled ?? 1) === 1,
    marketMedianCad: row.market_median_cad === null ? null : Number(row.market_median_cad),
    lowestLandedCad: row.lowest_landed_cad === null ? null : Number(row.lowest_landed_cad),
    stealCount: Number(row.steal_count ?? 0),
    listingCount: Number(row.listing_count ?? 0),
    verdict: row.verdict ? String(row.verdict) : null,
    lastResearchedAt: row.last_researched_at ? String(row.last_researched_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapListing(row: Row): EbayHuntListing {
  return {
    id: Number(row.id),
    huntId: Number(row.hunt_id),
    externalId: String(row.external_id),
    title: String(row.title),
    url: String(row.url),
    imageUrl: row.image_url ? String(row.image_url) : null,
    conditionLabel: row.condition_label ? String(row.condition_label) : null,
    listingType: row.listing_type === "auction" ? "auction" : "fixed",
    listedPrice: Number(row.listed_price),
    shippingCost: Number(row.shipping_cost ?? 0),
    landedPrice: Number(row.landed_price),
    currency: String(row.currency || "CAD"),
    pctBelowMedian: row.pct_below_median === null ? null : Number(row.pct_below_median),
    dealScore: Number(row.deal_score ?? 0),
    dealTier: (row.deal_tier as EbayListingTier) || "fair",
    reasons: parseJsonArray<string>(row.reasons_json, []),
    isSoldComp: Number(row.is_sold_comp ?? 0) === 1,
    status: (row.status as EbayHuntListing["status"]) || "active",
    alertedAt: row.alerted_at ? String(row.alerted_at) : null,
    discoveredAt: String(row.discovered_at),
    updatedAt: String(row.updated_at),
  };
}

export function listEbayHunts(ctx: DbContext): EbayHunt[] {
  return (ctx.prepare("SELECT * FROM ebay_hunts ORDER BY steal_count DESC, updated_at DESC").all() as Row[]).map(
    mapHunt,
  );
}

export function getEbayHuntById(ctx: DbContext, huntId: number): EbayHunt | null {
  const row = ctx.prepare("SELECT * FROM ebay_hunts WHERE id = ?").get(huntId) as Row | undefined;
  return row ? mapHunt(row) : null;
}

export function createEbayHunt(ctx: DbContext, input: NewEbayHunt): EbayHunt {
  const now = nowIso();
  const query = input.query.trim();
  const words = (list: string[] | undefined) => JSON.stringify((list ?? []).map((k) => k.trim()).filter(Boolean));
  const res = ctx
    .prepare(
      `INSERT INTO ebay_hunts (
         name, query, include_keywords_json, exclude_keywords_json,
         canada_only, condition_filter, buying_format, target_price,
         notify_discord, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      (input.name && input.name.trim()) || query,
      query,
      words(input.includeKeywords),
      words(input.excludeKeywords),
      input.canadaOnly === false ? 0 : 1,
      input.conditionFilter ?? "any",
      input.buyingFormat ?? "all",
      input.targetPrice ?? null,
      input.notifyDiscord === false ? 0 : 1,
      input.enabled === false ? 0 : 1,
      now,
      now,
    );
  return getEbayHuntById(ctx, Number(res.lastInsertRowid))!;
}

export function patchEbayHunt(ctx: DbContext, huntId: number, patch: EbayHuntPatch): EbayHunt | null {
  const existing = getEbayHuntById(ctx, huntId);
  if (!existing) return null;
  ctx
    .prepare(
      `UPDATE ebay_hunts SET
         name = ?, query = ?, include_keywords_json = ?, exclude_keywords_json = ?, canada_only = ?,
         condition_filter = ?, buying_format = ?, target_price = ?, notify_discord = ?, enabled = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.name?.trim() || existing.name,
      patch.query?.trim() || existing.query,
      JSON.stringify(patch.includeKeywords ?? existing.includeKeywords),
      JSON.stringify(patch.excludeKeywords ?? existing.excludeKeywords),
      (patch.canadaOnly ?? existing.canadaOnly) ? 1 : 0,
      patch.conditionFilter ?? existing.conditionFilter,
      patch.buyingFormat ?? existing.buyingFormat,
      patch.targetPrice !== undefined ? patch.targetPrice : existing.targetPrice,
      (patch.notifyDiscord ?? existing.notifyDiscord) ? 1 : 0,
      (patch.enabled ?? existing.enabled) ? 1 : 0,
      nowIso(),
      huntId,
    );
  return getEbayHuntById(ctx, huntId);
}

export function deleteEbayHunt(ctx: DbContext, huntId: number): boolean {
  return ctx.prepare("DELETE FROM ebay_hunts WHERE id = ?").run(huntId).changes > 0;
}

export function listEbayHuntListings(
  ctx: DbContext,
  huntId: number,
  status: EbayHuntListing["status"] | "all" = "active",
): EbayHuntListing[] {
  const where = status === "all" ? "WHERE hunt_id = ?" : "WHERE hunt_id = ? AND status = ?";
  const params: Array<string | number> = status === "all" ? [huntId] : [huntId, status];
  const rows = ctx
    .prepare(`SELECT * FROM ebay_hunt_listings ${where} ORDER BY deal_score DESC, landed_price ASC`)
    .all(...params) as Row[];
  return rows.map(mapListing);
}

export function getEbayHuntListingById(ctx: DbContext, listingId: number): EbayHuntListing | null {
  const row = ctx.prepare("SELECT * FROM ebay_hunt_listings WHERE id = ?").get(listingId) as Row | undefined;
  return row ? mapListing(row) : null;
}

export function upsertEbayHuntResearch(
  ctx: DbContext,
  huntId: number,
  evaluated: EvaluatedEbayHuntResult,
): { hunt: EbayHunt; listings: EbayHuntListing[]; newSteals: EbayHuntListing[] } {
  return ctx.transaction(() => {
    const now = nowIso();
    const newSteals: EbayHuntListing[] = [];

    for (const item of evaluated.listings) {
      const existing = ctx
        .prepare("SELECT id FROM ebay_hunt_listings WHERE hunt_id = ? AND external_id = ?")
        .get(huntId, item.externalId) as Row | undefined;
      let listingId: number;

      if (existing) {
        listingId = Number(existing.id);
        ctx
          .prepare(
            `UPDATE ebay_hunt_listings SET
               title = ?, url = ?, image_url = COALESCE(?, image_url),
               condition_label = COALESCE(?, condition_label), listing_type = ?, listed_price = ?,
               shipping_cost = ?, landed_price = ?, currency = ?, pct_below_median = ?, deal_score = ?,
               deal_tier = ?, reasons_json = ?, is_sold_comp = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(
            item.title,
            item.url,
            item.imageUrl,
            item.conditionLabel,
            item.listingType,
            item.listedPrice,
            item.shippingCost,
            item.landedPrice,
            item.currency,
            item.pctBelowMedian,
            item.dealScore,
            item.dealTier,
            JSON.stringify(item.reasons),
            item.isSoldComp ? 1 : 0,
            now,
            listingId,
          );
      } else {
        const res = ctx
          .prepare(
            `INSERT INTO ebay_hunt_listings (
               hunt_id, external_id, title, url, image_url, condition_label, listing_type,
               listed_price, shipping_cost, landed_price, currency, pct_below_median,
               deal_score, deal_tier, reasons_json, is_sold_comp, status, discovered_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
          )
          .run(
            huntId,
            item.externalId,
            item.title,
            item.url,
            item.imageUrl,
            item.conditionLabel,
            item.listingType,
            item.listedPrice,
            item.shippingCost,
            item.landedPrice,
            item.currency,
            item.pctBelowMedian,
            item.dealScore,
            item.dealTier,
            JSON.stringify(item.reasons),
            item.isSoldComp ? 1 : 0,
            now,
            now,
          );
        listingId = Number(res.lastInsertRowid);
      }

      const stored = getEbayHuntListingById(ctx, listingId)!;
      if (stored.status === "active" && stored.dealTier === "steal" && !stored.alertedAt && !stored.isSoldComp) {
        newSteals.push(stored);
      }
    }

    ctx
      .prepare(
        `UPDATE ebay_hunts SET
           market_median_cad = ?, lowest_landed_cad = ?, steal_count = ?, listing_count = ?,
           verdict = ?, last_researched_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        evaluated.marketMedianCad,
        evaluated.lowestLandedCad,
        evaluated.stealCount,
        evaluated.listingCount,
        evaluated.verdict,
        now,
        now,
        huntId,
      );

    return {
      hunt: getEbayHuntById(ctx, huntId)!,
      listings: listEbayHuntListings(ctx, huntId, "active"),
      newSteals,
    };
  });
}

export function patchEbayHuntListingStatus(
  ctx: DbContext,
  listingId: number,
  status: EbayHuntListing["status"],
): EbayHuntListing | null {
  const res = ctx
    .prepare("UPDATE ebay_hunt_listings SET status = ?, updated_at = ? WHERE id = ?")
    .run(status, nowIso(), listingId);
  return res.changes === 0 ? null : getEbayHuntListingById(ctx, listingId);
}

export function markEbayHuntListingAlerted(ctx: DbContext, listingId: number): void {
  const now = nowIso();
  ctx.prepare("UPDATE ebay_hunt_listings SET alerted_at = ?, updated_at = ? WHERE id = ?").run(now, now, listingId);
}
