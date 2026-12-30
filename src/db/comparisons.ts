import {
  buildEbayCompareSearchUrl,
  DEFAULT_CROSS_MARKET_EXCLUDES,
  deriveEbayQueryFromAmazonTitle,
  evaluateCrossMarketMatches,
  extractProductIdentity,
  type EvaluatedCrossMarketResult,
} from "../collectors/cross-market.js";
import type { RawEbaySearchListing } from "../collectors/ebay-hunts.js";
import { computeAmazonAllIn, resolveTaxProfile } from "../tax.js";
import type {
  AppSettings,
  CrossMarketComparisonDetail,
  CrossMarketComparisonSummary,
  CrossMarketLink,
  CrossMarketMatch,
  CrossMarketMatchTier,
  CrossMarketWinner,
  EbayBuyingFormat,
  EbayConditionFilter,
  ItemBucket,
  TrackedItem,
} from "../types.js";
import { nowIso, parseJsonArray, type DbContext, type Row } from "./context.js";
import { getItemById, mapTrackedItem } from "./item-reads.js";
import { getSettings } from "./settings.js";

/** Best match first: the tier, then the price, then how sure we are it is the same product. */
const MATCH_ORDER = `CASE deal_tier WHEN 'steal' THEN 0 WHEN 'strong' THEN 1 WHEN 'cheaper' THEN 2 ELSE 3 END,
  all_in_price ASC, relevance_score DESC`;

export interface ComparisonFilters {
  bucket?: "all" | "amazon_cart" | "amazon_saved";
  winner?: "all" | CrossMarketWinner;
  dealsOnly?: boolean;
  search?: string;
}

export interface CrossMarketLinkPatch {
  query?: string;
  includeKeywords?: string[];
  excludeKeywords?: string[];
  canadaOnly?: boolean;
  conditionFilter?: EbayConditionFilter;
  buyingFormat?: EbayBuyingFormat;
  enabled?: boolean;
  notifyDiscord?: boolean;
  resetQuery?: boolean;
}

export interface SweepQueueEntry {
  amazonItemId: number;
  title: string;
  bucket: ItemBucket;
  query: string;
  searchUrl: string;
  soldCompsUrl: string;
  lastComparedAt: string | null;
}

function num(value: unknown): number | null {
  return value === null ? null : Number(value);
}

function mapLink(row: Row): CrossMarketLink {
  return {
    id: Number(row.id),
    amazonItemId: Number(row.amazon_item_id),
    query: String(row.query),
    includeKeywords: parseJsonArray<string>(row.include_keywords_json, []),
    excludeKeywords: parseJsonArray<string>(row.exclude_keywords_json, []),
    canadaOnly: Number(row.canada_only ?? 1) === 1,
    conditionFilter: (row.condition_filter as EbayConditionFilter) || "any",
    buyingFormat: (row.buying_format as EbayBuyingFormat) || "bin",
    enabled: Number(row.enabled ?? 1) === 1,
    notifyDiscord: Number(row.notify_discord ?? 1) === 1,
    amazonAllInCad: num(row.amazon_all_in_cad),
    bestEbayAllInCad: num(row.best_ebay_all_in_cad),
    ebayMedianAllInCad: num(row.ebay_median_all_in_cad),
    normalReferenceAllInCad: num(row.normal_reference_all_in_cad),
    winner: (row.winner as CrossMarketWinner) || "pending",
    savingsCad: num(row.savings_cad),
    savingsPct: num(row.savings_pct),
    bestMatchScore: Number(row.best_match_score ?? 0),
    bestMatchTier: row.best_match_tier ? (String(row.best_match_tier) as CrossMarketMatchTier) : null,
    matchCount: Number(row.match_count ?? 0),
    verdict: row.verdict ? String(row.verdict) : null,
    lastComparedAt: row.last_compared_at ? String(row.last_compared_at) : null,
    lastAlertedAt: row.last_alerted_at ? String(row.last_alerted_at) : null,
    lastAlertedPrice: num(row.last_alerted_price),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMatch(row: Row): CrossMarketMatch {
  return {
    id: Number(row.id),
    linkId: Number(row.link_id),
    externalId: String(row.external_id),
    title: String(row.title),
    url: String(row.url),
    imageUrl: row.image_url ? String(row.image_url) : null,
    conditionLabel: row.condition_label ? String(row.condition_label) : null,
    listingType: row.listing_type === "auction" ? "auction" : "fixed",
    listedPrice: Number(row.listed_price),
    shippingCost: Number(row.shipping_cost ?? 0),
    importCharges: Number(row.import_charges ?? 0),
    estimatedTax: Number(row.estimated_tax ?? 0),
    allInPrice: Number(row.all_in_price),
    currency: String(row.currency || "CAD"),
    isCrossBorder: Number(row.is_cross_border ?? 0) === 1,
    sellerLocation: row.seller_location ? String(row.seller_location) : null,
    relevanceScore: Number(row.relevance_score ?? 0),
    savingsVsAmazonCad: num(row.savings_vs_amazon_cad),
    savingsVsAmazonPct: num(row.savings_vs_amazon_pct),
    savingsVsNormalCad: num(row.savings_vs_normal_cad),
    savingsVsNormalPct: num(row.savings_vs_normal_pct),
    dealScore: Number(row.deal_score ?? 0),
    dealTier: (row.deal_tier as CrossMarketMatchTier) || "amazon_wins",
    reasons: parseJsonArray<string>(row.reasons_json, []),
    status: (row.status as CrossMarketMatch["status"]) || "active",
    alertedAt: row.alerted_at ? String(row.alerted_at) : null,
    discoveredAt: String(row.discovered_at),
    updatedAt: String(row.updated_at),
  };
}

/** Stored matches in the shape the matcher reads, to judge them again with today's filters. */
function asRawListings(matches: CrossMarketMatch[]): RawEbaySearchListing[] {
  return matches.map((m) => ({
    itemId: m.externalId,
    title: m.title,
    url: m.url,
    imageUrl: m.imageUrl,
    conditionLabel: m.conditionLabel,
    listingType: m.listingType,
    listedPrice: m.listedPrice,
    shippingCost: m.shippingCost,
    importCharges: m.importCharges,
    isCrossBorder: m.isCrossBorder,
    sellerLocation: m.sellerLocation,
    currency: m.currency,
    isSoldComp: false,
  }));
}

export function getCrossMarketLinkByAmazonId(ctx: DbContext, amazonItemId: number): CrossMarketLink | null {
  const row = ctx.prepare("SELECT * FROM cross_market_links WHERE amazon_item_id = ?").get(amazonItemId) as
    | Row
    | undefined;
  return row ? mapLink(row) : null;
}

export function getCrossMarketMatchById(ctx: DbContext, matchId: number): CrossMarketMatch | null {
  const row = ctx.prepare("SELECT * FROM cross_market_matches WHERE id = ?").get(matchId) as Row | undefined;
  return row ? mapMatch(row) : null;
}

export function ensureCrossMarketLink(ctx: DbContext, amazonItemId: number): CrossMarketLink | null {
  const item = getItemById(ctx, amazonItemId);
  if (!item || item.marketplace !== "amazon") return null;
  const existing = getCrossMarketLinkByAmazonId(ctx, amazonItemId);
  if (existing) return existing;

  const derived = deriveEbayQueryFromAmazonTitle(item.title);
  const breakdown = computeAmazonAllIn(item, getSettings(ctx));
  const now = nowIso();
  ctx
    .prepare(
      `INSERT INTO cross_market_links (
         amazon_item_id, query, include_keywords_json, exclude_keywords_json,
         canada_only, condition_filter, buying_format, enabled, notify_discord,
         amazon_all_in_cad, normal_reference_all_in_cad, winner, created_at, updated_at
       ) VALUES (?, ?, '[]', ?, 1, 'any', 'bin', 1, 1, ?, ?, 'pending', ?, ?)`,
    )
    .run(
      amazonItemId,
      derived.query,
      JSON.stringify(derived.excludeKeywords.length > 0 ? derived.excludeKeywords : DEFAULT_CROSS_MARKET_EXCLUDES),
      breakdown.allInPrice,
      breakdown.normalReferenceAllIn,
      now,
      now,
    );
  return getCrossMarketLinkByAmazonId(ctx, amazonItemId);
}

export function ensureAllAmazonCrossMarketLinks(ctx: DbContext): number {
  const rows = ctx
    .prepare(
      `SELECT ti.id FROM tracked_items ti
       LEFT JOIN cross_market_links cml ON cml.amazon_item_id = ti.id
       WHERE ti.marketplace = 'amazon' AND ti.bucket IN ('amazon_cart', 'amazon_saved')
         AND ti.status = 'active' AND cml.id IS NULL`,
    )
    .all() as Array<{ id: number }>;
  if (rows.length === 0) return 0;
  return ctx.transaction(() => rows.filter((row) => ensureCrossMarketLink(ctx, Number(row.id))).length);
}

export function listCrossMarketMatches(
  ctx: DbContext,
  linkId: number,
  status: CrossMarketMatch["status"] | "all" = "active",
): CrossMarketMatch[] {
  const where = status === "all" ? "WHERE link_id = ?" : "WHERE link_id = ? AND status = ?";
  const params: Array<string | number> = status === "all" ? [linkId] : [linkId, status];
  const rows = ctx
    .prepare(`SELECT * FROM cross_market_matches ${where} ORDER BY ${MATCH_ORDER}`)
    .all(...params) as Row[];
  return rows.map(mapMatch);
}

function summarize(
  item: TrackedItem,
  link: CrossMarketLink,
  bestMatch: CrossMarketMatch | null,
  settings: AppSettings,
): CrossMarketComparisonSummary {
  const amazonBreakdown = computeAmazonAllIn(item, settings);
  return {
    amazonItem: item,
    link: {
      ...link,
      amazonAllInCad: amazonBreakdown.allInPrice,
      normalReferenceAllInCad: link.normalReferenceAllInCad ?? amazonBreakdown.normalReferenceAllIn,
    },
    amazonBreakdown,
    bestMatch,
    searchUrl: buildEbayCompareSearchUrl(item.id, link),
    soldCompsUrl: buildEbayCompareSearchUrl(item.id, link, { soldComps: true }),
  };
}

function tierRank(summary: CrossMarketComparisonSummary): number {
  const { winner, bestMatchTier } = summary.link;
  if (winner === "ebay") return bestMatchTier === "steal" ? 0 : bestMatchTier === "strong" ? 1 : 2;
  if (winner === "amazon") return 3;
  return winner === "tie" ? 4 : 5;
}

/** Three queries however many items there are: items, their links, the best match of each link. */
export function listCrossMarketComparisons(
  ctx: DbContext,
  filters: ComparisonFilters = {},
): CrossMarketComparisonSummary[] {
  ensureAllAmazonCrossMarketLinks(ctx);
  const single = filters.bucket && filters.bucket !== "all" ? filters.bucket : null;
  const itemRows = ctx
    .prepare(
      `SELECT * FROM tracked_items
       WHERE marketplace = 'amazon' AND status = 'active'
         AND ${single ? "bucket = ?" : "bucket IN ('amazon_cart', 'amazon_saved')"}
       ORDER BY updated_at DESC`,
    )
    .all(...(single ? [single] : [])) as Row[];
  const nowMs = Date.now();
  const items = itemRows.map((row) => mapTrackedItem(row, nowMs));

  const linkRows = ctx
    .prepare("SELECT * FROM cross_market_links WHERE amazon_item_id IN (SELECT value FROM json_each(?))")
    .all(JSON.stringify(items.map((item) => item.id))) as Row[];
  const links = new Map(linkRows.map((row) => [Number(row.amazon_item_id), mapLink(row)]));

  const search = (filters.search || "").trim().toLowerCase();
  const wanted = items.flatMap((item) => {
    const link = links.get(item.id);
    if (!link) return [];
    if (filters.winner && filters.winner !== "all" && link.winner !== filters.winner) return [];
    const isDeal = link.winner === "ebay" && (link.bestMatchTier === "steal" || link.bestMatchTier === "strong");
    if (filters.dealsOnly && !isDeal) return [];
    if (
      search &&
      !item.title.toLowerCase().includes(search) &&
      !link.query.toLowerCase().includes(search) &&
      !item.externalId.toLowerCase().includes(search)
    ) {
      return [];
    }
    return [{ item, link }];
  });

  const bestRows = ctx
    .prepare(
      `SELECT * FROM (
         SELECT *, ROW_NUMBER() OVER (PARTITION BY link_id ORDER BY ${MATCH_ORDER}) AS place
         FROM cross_market_matches
         WHERE status = 'active' AND link_id IN (SELECT value FROM json_each(?))
       ) WHERE place = 1`,
    )
    .all(JSON.stringify(wanted.map(({ link }) => link.id))) as Row[];
  const best = new Map(bestRows.map((row) => [Number(row.link_id), mapMatch(row)]));

  const settings = getSettings(ctx);
  return wanted
    .map(({ item, link }) => summarize(item, link, best.get(link.id) ?? null, settings))
    .sort(
      (a, b) =>
        tierRank(a) - tierRank(b) ||
        (b.link.savingsCad ?? 0) - (a.link.savingsCad ?? 0) ||
        b.amazonItem.updatedAt.localeCompare(a.amazonItem.updatedAt),
    );
}

/** The comparison of one item as it stands, without creating one. */
export function getCrossMarketSummary(ctx: DbContext, item: TrackedItem): CrossMarketComparisonSummary | null {
  if (item.marketplace !== "amazon") return null;
  const link = getCrossMarketLinkByAmazonId(ctx, item.id);
  if (!link) return null;
  return summarize(item, link, listCrossMarketMatches(ctx, link.id, "active")[0] ?? null, getSettings(ctx));
}

export function getCrossMarketComparison(
  ctx: DbContext,
  amazonItemId: number,
): (CrossMarketComparisonDetail & { matchIdentitySummary: string }) | null {
  const item = getItemById(ctx, amazonItemId);
  if (!item || item.marketplace !== "amazon") return null;
  const link = ensureCrossMarketLink(ctx, item.id);
  if (!link) return null;
  const settings = getSettings(ctx);
  const matches = listCrossMarketMatches(ctx, link.id, "active");
  const { bestMatch: _bestMatch, ...summary } = summarize(item, link, null, settings);
  return {
    ...summary,
    taxProfile: resolveTaxProfile(settings),
    matchIdentitySummary: extractProductIdentity(item.title).summaryLabel,
    matches,
  };
}

export function patchCrossMarketLink(
  ctx: DbContext,
  amazonItemId: number,
  patch: CrossMarketLinkPatch,
): CrossMarketLink | null {
  return ctx.transaction(() => {
    const item = getItemById(ctx, amazonItemId);
    if (!item || item.marketplace !== "amazon") return null;
    const existing = ensureCrossMarketLink(ctx, amazonItemId);
    if (!existing) return null;

    const derived = patch.resetQuery ? deriveEbayQueryFromAmazonTitle(item.title) : null;
    ctx
      .prepare(
        `UPDATE cross_market_links SET
           query = ?, include_keywords_json = ?, exclude_keywords_json = ?, canada_only = ?,
           condition_filter = ?, buying_format = ?, enabled = ?, notify_discord = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        derived ? derived.query : patch.query?.trim() || existing.query,
        JSON.stringify(patch.includeKeywords ?? existing.includeKeywords),
        JSON.stringify(derived ? derived.excludeKeywords : (patch.excludeKeywords ?? existing.excludeKeywords)),
        (patch.canadaOnly ?? existing.canadaOnly) ? 1 : 0,
        patch.conditionFilter ?? existing.conditionFilter,
        patch.buyingFormat ?? existing.buyingFormat,
        (patch.enabled ?? existing.enabled) ? 1 : 0,
        (patch.notifyDiscord ?? existing.notifyDiscord) ? 1 : 0,
        nowIso(),
        existing.id,
      );
    return recalculateCrossMarketLink(ctx, amazonItemId);
  });
}

export function upsertCrossMarketMatches(
  ctx: DbContext,
  amazonItemId: number,
  evaluated: EvaluatedCrossMarketResult,
): { link: CrossMarketLink; matches: CrossMarketMatch[]; newSteals: CrossMarketMatch[] } {
  return ctx.transaction(() => {
    const link = ensureCrossMarketLink(ctx, amazonItemId)!;
    const now = nowIso();
    const newSteals: CrossMarketMatch[] = [];

    // Active matches that the new scan no longer returns are gone.
    ctx
      .prepare(
        `DELETE FROM cross_market_matches
         WHERE link_id = ? AND status = 'active' AND external_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(link.id, JSON.stringify(evaluated.matches.map((m) => m.externalId)));

    for (const m of evaluated.matches) {
      const existing = ctx
        .prepare("SELECT id FROM cross_market_matches WHERE link_id = ? AND external_id = ?")
        .get(link.id, m.externalId) as Row | undefined;
      const values = [
        m.title,
        m.url,
        m.imageUrl,
        m.conditionLabel,
        m.listingType,
        m.listedPrice,
        m.shippingCost,
        m.importCharges,
        m.estimatedTax,
        m.allInPrice,
        m.currency,
        m.isCrossBorder ? 1 : 0,
        m.sellerLocation,
        m.relevanceScore,
        m.savingsVsAmazonCad,
        m.savingsVsAmazonPct,
        m.savingsVsNormalCad,
        m.savingsVsNormalPct,
        m.dealScore,
        m.dealTier,
        JSON.stringify(m.reasons),
      ];
      let matchId: number;
      if (existing) {
        matchId = Number(existing.id);
        ctx
          .prepare(
            `UPDATE cross_market_matches SET
               title = ?, url = ?, image_url = COALESCE(?, image_url),
               condition_label = COALESCE(?, condition_label), listing_type = ?, listed_price = ?,
               shipping_cost = ?, import_charges = ?, estimated_tax = ?, all_in_price = ?, currency = ?,
               is_cross_border = ?, seller_location = COALESCE(?, seller_location), relevance_score = ?,
               savings_vs_amazon_cad = ?, savings_vs_amazon_pct = ?, savings_vs_normal_cad = ?,
               savings_vs_normal_pct = ?, deal_score = ?, deal_tier = ?, reasons_json = ?, updated_at = ?
             WHERE id = ?`,
          )
          .run(...values, now, matchId);
      } else {
        const res = ctx
          .prepare(
            `INSERT INTO cross_market_matches (
               title, url, image_url, condition_label, listing_type, listed_price, shipping_cost,
               import_charges, estimated_tax, all_in_price, currency, is_cross_border, seller_location,
               relevance_score, savings_vs_amazon_cad, savings_vs_amazon_pct, savings_vs_normal_cad,
               savings_vs_normal_pct, deal_score, deal_tier, reasons_json,
               link_id, external_id, status, discovered_at, updated_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
          )
          .run(...values, link.id, m.externalId, now, now);
        matchId = Number(res.lastInsertRowid);
      }
      const stored = getCrossMarketMatchById(ctx, matchId)!;
      if (stored.status === "active" && stored.dealTier === "steal" && !stored.alertedAt) newSteals.push(stored);
    }

    // The summary is built strictly from what is still active.
    const summaryLink = recalculateCrossMarketLink(ctx, amazonItemId, now)!;
    return { link: summaryLink, matches: listCrossMarketMatches(ctx, link.id, "active"), newSteals };
  });
}

export function recalculateCrossMarketLink(
  ctx: DbContext,
  amazonItemId: number,
  comparedAtOverride?: string,
): CrossMarketLink | null {
  return ctx.transaction(() => {
    const item = getItemById(ctx, amazonItemId);
    const link = getCrossMarketLinkByAmazonId(ctx, amazonItemId);
    if (!item || !link) return null;

    const settings = getSettings(ctx);
    const activeRows = listCrossMarketMatches(ctx, link.id, "active");
    const lastComparedAt = comparedAtOverride ?? link.lastComparedAt;
    const now = nowIso();

    if (activeRows.length === 0) {
      const breakdown = computeAmazonAllIn(item, settings);
      const winner: CrossMarketWinner = lastComparedAt && breakdown.allInPrice !== null ? "amazon" : "pending";
      const verdict = lastComparedAt
        ? breakdown.allInPrice !== null
          ? `No exact eBay Canada match found for "${link.query}". Amazon.ca wins by default.`
          : `No exact eBay Canada match found for "${link.query}".`
        : null;
      ctx
        .prepare(
          `UPDATE cross_market_links SET
             amazon_all_in_cad = ?, best_ebay_all_in_cad = NULL, ebay_median_all_in_cad = NULL,
             normal_reference_all_in_cad = ?, winner = ?, savings_cad = NULL, savings_pct = NULL,
             best_match_score = 0, best_match_tier = NULL, match_count = 0, verdict = ?,
             last_compared_at = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(breakdown.allInPrice, breakdown.normalReferenceAllIn, winner, verdict, lastComparedAt, now, link.id);
      return getCrossMarketLinkByAmazonId(ctx, amazonItemId);
    }

    const evaluated = evaluateCrossMarketMatches(item, link, asRawListings(activeRows), settings);

    // Active rows that no longer pass the current filters are removed.
    ctx
      .prepare(
        `DELETE FROM cross_market_matches
         WHERE link_id = ? AND status = 'active' AND external_id NOT IN (SELECT value FROM json_each(?))`,
      )
      .run(link.id, JSON.stringify(evaluated.matches.map((m) => m.externalId)));

    for (const em of evaluated.matches) {
      ctx
        .prepare(
          `UPDATE cross_market_matches SET
             import_charges = ?, estimated_tax = ?, all_in_price = ?, relevance_score = ?,
             savings_vs_amazon_cad = ?, savings_vs_amazon_pct = ?, savings_vs_normal_cad = ?,
             savings_vs_normal_pct = ?, deal_score = ?, deal_tier = ?, reasons_json = ?, updated_at = ?
           WHERE link_id = ? AND external_id = ?`,
        )
        .run(
          em.importCharges,
          em.estimatedTax,
          em.allInPrice,
          em.relevanceScore,
          em.savingsVsAmazonCad,
          em.savingsVsAmazonPct,
          em.savingsVsNormalCad,
          em.savingsVsNormalPct,
          em.dealScore,
          em.dealTier,
          JSON.stringify(em.reasons),
          now,
          link.id,
          em.externalId,
        );
    }

    ctx
      .prepare(
        `UPDATE cross_market_links SET
           amazon_all_in_cad = ?, best_ebay_all_in_cad = ?, ebay_median_all_in_cad = ?,
           normal_reference_all_in_cad = ?, winner = ?, savings_cad = ?, savings_pct = ?,
           best_match_score = ?, best_match_tier = ?, match_count = ?, verdict = ?,
           last_compared_at = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        evaluated.amazonAllInCad,
        evaluated.bestEbayAllInCad,
        evaluated.ebayMedianAllInCad,
        evaluated.normalReferenceAllInCad,
        evaluated.winner,
        evaluated.savingsCad,
        evaluated.savingsPct,
        evaluated.bestMatchScore,
        evaluated.bestMatchTier,
        evaluated.matchCount,
        evaluated.verdict,
        lastComparedAt ?? now,
        now,
        link.id,
      );
    return getCrossMarketLinkByAmazonId(ctx, amazonItemId);
  });
}

export function recalculateAllCrossMarketLinks(ctx: DbContext): number {
  return ctx.transaction(() => {
    const rows = ctx.prepare("SELECT amazon_item_id FROM cross_market_links").all() as Row[];
    return rows.filter((row) => recalculateCrossMarketLink(ctx, Number(row.amazon_item_id))).length;
  });
}

export function patchCrossMarketMatchStatus(
  ctx: DbContext,
  matchId: number,
  status: CrossMarketMatch["status"],
): { match: CrossMarketMatch; link: CrossMarketLink | null } | null {
  return ctx.transaction(() => {
    const existing = getCrossMarketMatchById(ctx, matchId);
    if (!existing) return null;
    ctx
      .prepare("UPDATE cross_market_matches SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, nowIso(), matchId);
    const linkRow = ctx.prepare("SELECT amazon_item_id FROM cross_market_links WHERE id = ?").get(existing.linkId) as
      | Row
      | undefined;
    const link = linkRow ? recalculateCrossMarketLink(ctx, Number(linkRow.amazon_item_id)) : null;
    return { match: getCrossMarketMatchById(ctx, matchId)!, link };
  });
}

export function markCrossMarketLinkAlerted(ctx: DbContext, linkId: number, bestPrice: number | null): void {
  const now = nowIso();
  ctx
    .prepare("UPDATE cross_market_links SET last_alerted_at = ?, last_alerted_price = ?, updated_at = ? WHERE id = ?")
    .run(now, bestPrice, now, linkId);
}

export function markCrossMarketMatchAlerted(ctx: DbContext, matchId: number): void {
  const now = nowIso();
  ctx.prepare("UPDATE cross_market_matches SET alerted_at = ?, updated_at = ? WHERE id = ?").run(now, now, matchId);
}

export function getCrossMarketSweepQueue(ctx: DbContext, limit = 50, staleMinutes = 0): SweepQueueEntry[] {
  ensureAllAmazonCrossMarketLinks(ctx);
  const rows = ctx
    .prepare(
      `SELECT ti.id AS amazon_item_id, ti.title, ti.bucket,
              cml.query, cml.canada_only, cml.condition_filter, cml.buying_format, cml.last_compared_at
       FROM cross_market_links cml
       JOIN tracked_items ti ON ti.id = cml.amazon_item_id
       WHERE ti.marketplace = 'amazon'
         AND ti.bucket IN ('amazon_cart', 'amazon_saved')
         AND ti.status = 'active'
         AND cml.enabled = 1
       ORDER BY cml.last_compared_at IS NOT NULL ASC, cml.last_compared_at ASC, ti.updated_at DESC`,
    )
    .all() as Row[];

  const cutoffMs = staleMinutes > 0 ? Date.now() - staleMinutes * 60_000 : null;
  const out: SweepQueueEntry[] = [];
  for (const row of rows) {
    const lastComparedAt = row.last_compared_at ? String(row.last_compared_at) : null;
    if (cutoffMs !== null && lastComparedAt && Date.parse(lastComparedAt) > cutoffMs) continue;
    const amazonItemId = Number(row.amazon_item_id);
    const link = {
      query: String(row.query),
      canadaOnly: Number(row.canada_only ?? 1) === 1,
      conditionFilter: (row.condition_filter as EbayConditionFilter) || "any",
      buyingFormat: (row.buying_format as EbayBuyingFormat) || "bin",
    };
    out.push({
      amazonItemId,
      title: String(row.title),
      bucket: row.bucket as ItemBucket,
      query: link.query,
      searchUrl: buildEbayCompareSearchUrl(amazonItemId, link),
      soldCompsUrl: buildEbayCompareSearchUrl(amazonItemId, link, { soldComps: true }),
      lastComparedAt,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** One-time cleanup from 0.5.1: judge every stored match again with the strict identity gate. */
export function rejudgeStoredMatches(ctx: DbContext): void {
  const links = ctx.prepare("SELECT id, amazon_item_id FROM cross_market_links").all() as Row[];
  const settings = getSettings(ctx);
  const now = nowIso();

  for (const row of links) {
    const linkId = Number(row.id);
    const item = getItemById(ctx, Number(row.amazon_item_id));
    if (!item || item.marketplace !== "amazon") continue;

    const derived = deriveEbayQueryFromAmazonTitle(item.title);
    ctx
      .prepare("UPDATE cross_market_links SET query = ?, exclude_keywords_json = ?, updated_at = ? WHERE id = ?")
      .run(derived.query, JSON.stringify(derived.excludeKeywords), now, linkId);

    const stored = listCrossMarketMatches(ctx, linkId, "all");
    if (stored.length > 0) {
      const link = getCrossMarketLinkByAmazonId(ctx, item.id)!;
      const kept = new Set(
        evaluateCrossMarketMatches(item, link, asRawListings(stored), settings).matches.map((m) => m.externalId),
      );
      for (const match of stored) {
        if (!kept.has(match.externalId)) {
          ctx.prepare("DELETE FROM cross_market_matches WHERE id = ?").run(match.id);
        }
      }
      if (kept.size === 0) {
        ctx
          .prepare(
            "UPDATE cross_market_links SET last_alerted_at = NULL, last_alerted_price = NULL, last_compared_at = NULL, updated_at = ? WHERE id = ?",
          )
          .run(now, linkId);
      }
    }
    recalculateCrossMarketLink(ctx, item.id);
  }
}
