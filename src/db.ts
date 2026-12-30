import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { EvaluatedCrossMarketResult } from "./collectors/cross-market.js";
import type { EvaluatedEbayHuntResult } from "./collectors/ebay-hunts.js";
import * as alerts from "./db/alerts.js";
import * as comparisons from "./db/comparisons.js";
import { DbContext } from "./db/context.js";
import * as hunts from "./db/hunts.js";
import * as reads from "./db/item-reads.js";
import * as items from "./db/items.js";
import { runMigrations } from "./db/migrations.js";
import { getOverview } from "./db/overview.js";
import * as radar from "./db/radar.js";
import * as scores from "./db/scores.js";
import * as settings from "./db/settings.js";
import { listSnapshots } from "./db/snapshots.js";
import * as status from "./db/status.js";
import type {
  AlertLog,
  AppSettings,
  CanadianProvinceCode,
  CatalogFreshness,
  CrossMarketComparisonDetail,
  CrossMarketComparisonSummary,
  CrossMarketLink,
  CrossMarketMatch,
  EbayHunt,
  EbayHuntListing,
  ExtensionStatus,
  FreshnessStatus,
  ItemBucket,
  ItemDetail,
  Marketplace,
  OverviewData,
  PriceSnapshot,
  RadarDeal,
  RadarRule,
  RegionCode,
  SyncEvent,
  TrackedItem,
  VantageConfig,
} from "./types.js";

export { hashApiToken, maskWebhookUrl } from "./db/settings.js";
export type { UpsertTrackedItemInput } from "./db/items.js";

/** Settings written once, on the first start that knows them. */
const JUNK_WATCHLIST_TITLES = "('view relisted item', 'view similar items', 'sell one like this')";

export class VantageDatabase {
  readonly db: DatabaseSync;
  readonly dbPath: string;
  private readonly ctx: DbContext;

  constructor(
    config: Pick<VantageConfig, "dataDir" | "defaultRegion" | "defaultCurrency"> & {
      defaultTaxProvince?: CanadianProvinceCode;
      ebayClientId?: string;
      ebayClientSecret?: string;
      logRetentionDays?: number;
    },
    overridePath?: string,
  ) {
    this.dbPath = overridePath ?? resolve(config.dataDir, "vantage.sqlite");
    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.ctx = new DbContext(this.db, {
      region: config.defaultRegion,
      currency: config.defaultCurrency,
      taxProvince: config.defaultTaxProvince ?? (config.defaultRegion === "CA" ? "ON" : "CUSTOM"),
      ebayClientId: config.ebayClientId,
      ebayClientSecret: config.ebayClientSecret,
      logRetentionDays: config.logRetentionDays ?? 365,
    });
    try {
      this.open();
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private open(): void {
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    runMigrations(this.ctx, this.dbPath);
    settings.ensureSettingDefaults(this.ctx);

    this.db.exec(
      `DELETE FROM tracked_items
       WHERE bucket = 'ebay_watchlist' AND listed_price IS NULL AND LOWER(title) IN ${JUNK_WATCHLIST_TITLES}`,
    );
    comparisons.ensureAllAmazonCrossMarketLinks(this.ctx);
    if (settings.getSettingRaw(this.ctx, "cross_market_strict_v3_migrated") !== "1") {
      this.ctx.transaction(() => {
        comparisons.rejudgeStoredMatches(this.ctx);
        settings.setSettingRaw(this.ctx, "cross_market_strict_v3_migrated", "1");
      });
    }
    // A later change of the scoring rules raises SCORE_VERSION and is applied once.
    if (settings.getSettingRaw(this.ctx, "score_version") !== scores.SCORE_VERSION) {
      this.ctx.transaction(() => {
        scores.recalculateAllScores(this.ctx);
        settings.setSettingRaw(this.ctx, "score_version", scores.SCORE_VERSION);
      });
    }
  }

  close(): void {
    this.db.close();
  }

  checkHealth(): boolean {
    return status.checkHealth(this.ctx);
  }

  // Settings and API token

  getSettingRaw(key: string): string | null {
    return settings.getSettingRaw(this.ctx, key);
  }

  setSettingRaw(key: string, value: string): void {
    settings.setSettingRaw(this.ctx, key, value);
  }

  deleteSettingRaw(key: string): void {
    settings.deleteSettingRaw(this.ctx, key);
  }

  getEbayCredentials(): { clientId: string; clientSecret: string } | null {
    return settings.getEbayCredentials(this.ctx);
  }

  getSettings(): AppSettings {
    return settings.getSettings(this.ctx);
  }

  updateSettings(patch: settings.SettingsPatch): AppSettings {
    return settings.updateSettings(this.ctx, patch);
  }

  getDiscordWebhookUrl(): string | null {
    return settings.getSettingRaw(this.ctx, "discord_webhook_url");
  }

  rotateApiToken(): { token: string; hint: string } {
    return settings.rotateApiToken(this.ctx);
  }

  verifyApiToken(candidate: string | null | undefined): boolean {
    return settings.verifyApiToken(this.ctx, candidate);
  }

  // Items and price history

  listItems(filters: reads.ItemFilters = {}): TrackedItem[] {
    return reads.listItems(this.ctx, filters);
  }

  getItemById(id: number): TrackedItem | null {
    return reads.getItemById(this.ctx, id);
  }

  getItemByExternal(marketplace: Marketplace, region: RegionCode, externalId: string): TrackedItem | null {
    return reads.getItemByExternal(this.ctx, marketplace, region, externalId);
  }

  /** The newest `limit` readings, oldest first. */
  listSnapshots(itemId: number, limit = 1000): PriceSnapshot[] {
    return listSnapshots(this.ctx, itemId, limit);
  }

  getItemDetail(itemId: number): ItemDetail | null {
    const item = this.getItemById(itemId);
    if (!item) return null;
    return {
      item,
      snapshots: this.listSnapshots(itemId),
      alerts: alerts.listAlertLogs(this.ctx, { itemId, limit: 100 }),
      comparison: comparisons.getCrossMarketSummary(this.ctx, item),
    };
  }

  upsertItem(input: items.UpsertTrackedItemInput): { item: TrackedItem; created: boolean } {
    return items.upsertItem(this.ctx, input);
  }

  /** Score of an item from its stored history, without writing anything. */
  scoreItem(item: TrackedItem): ReturnType<typeof scores.evaluateItemScore> {
    return scores.evaluateItemScore(this.ctx, item);
  }

  recalculateItemScore(itemId: number): TrackedItem | null {
    return scores.recalculateItemScore(this.ctx, itemId);
  }

  markItemChecked(itemId: number, outcome: "throttled" | "error" | "no_price"): void {
    items.markItemChecked(this.ctx, itemId, outcome);
  }

  markItemFreshness(itemId: number, freshnessStatus: FreshnessStatus, checked = true): void {
    items.markItemFreshness(this.ctx, itemId, freshnessStatus, checked);
  }

  updateItemBaselines(itemId: number, camelAtlPrice: number | null, camelAvg90d: number | null): TrackedItem | null {
    return items.updateItemBaselines(this.ctx, itemId, camelAtlPrice, camelAvg90d);
  }

  patchItem(itemId: number, patch: items.ItemPatch): TrackedItem | null {
    return items.patchItem(this.ctx, itemId, patch);
  }

  markItemAlerted(itemId: number, effectivePrice: number | null): void {
    items.markItemAlerted(this.ctx, itemId, effectivePrice);
  }

  deleteItem(itemId: number): boolean {
    return items.deleteItem(this.ctx, itemId);
  }

  syncBucketItems(
    marketplace: Marketplace,
    bucket: ItemBucket,
    inputs: items.UpsertTrackedItemInput[],
    archiveMissing = true,
    options: items.SyncOptions = {},
  ): { added: number; updated: number; archived: number; syncedItems: TrackedItem[] } {
    return items.syncBucketItems(this.ctx, marketplace, bucket, inputs, archiveMissing, options);
  }

  // Logs

  recordSyncEvent(event: alerts.NewSyncEvent): SyncEvent {
    return alerts.recordSyncEvent(this.ctx, event);
  }

  recordPriceCycle(event: alerts.NewSyncEvent): SyncEvent {
    return alerts.recordPriceCycle(this.ctx, event);
  }

  listSyncEvents(limit = 30): SyncEvent[] {
    return alerts.listSyncEvents(this.ctx, limit);
  }

  recordAlertLog(log: alerts.NewAlertLog): AlertLog {
    return alerts.recordAlertLog(this.ctx, log);
  }

  listAlertLogs(opts?: alerts.AlertLogFilters): AlertLog[];
  listAlertLogs(limit?: number, status?: AlertLog["status"] | "all"): AlertLog[];
  listAlertLogs(first?: number | alerts.AlertLogFilters, second?: AlertLog["status"] | "all"): AlertLog[] {
    const filters = typeof first === "object" ? first : { limit: first, status: second };
    return alerts.listAlertLogs(this.ctx, filters);
  }

  /** Applies the log retention setting. Price history is never deleted. */
  pruneLogs(): { syncEvents: number; alertLogs: number } {
    return alerts.pruneLogs(this.ctx, this.ctx.defaults.logRetentionDays);
  }

  // Freshness and extension

  getFreshness(): CatalogFreshness {
    return status.getFreshness(this.ctx);
  }

  shopRefusalStreak(marketplace: Marketplace): number {
    return status.shopRefusalStreak(this.ctx, marketplace);
  }

  getExtensionStatus(latestVersion: string): ExtensionStatus {
    return status.getExtensionStatus(this.ctx, latestVersion);
  }

  noteExtensionSeen(version: string | null): void {
    status.noteExtensionSeen(this.ctx, version);
  }

  getOverview(): OverviewData {
    return getOverview(this.ctx);
  }

  // Deal radar

  listRadarRules(): RadarRule[] {
    return radar.listRadarRules(this.ctx);
  }

  createRadarRule(input: radar.NewRadarRule): RadarRule {
    return radar.createRadarRule(this.ctx, input);
  }

  patchRadarRule(ruleId: number, patch: radar.RadarRulePatch): RadarRule | null {
    return radar.patchRadarRule(this.ctx, ruleId, patch);
  }

  deleteRadarRule(ruleId: number): boolean {
    return radar.deleteRadarRule(this.ctx, ruleId);
  }

  upsertRadarDeal(input: radar.RadarDealInput): { deal: RadarDeal; isNew: boolean } {
    return radar.upsertRadarDeal(this.ctx, input);
  }

  listRadarDeals(dealStatus: RadarDeal["status"] | "all" = "new", limit = 100): RadarDeal[] {
    return radar.listRadarDeals(this.ctx, dealStatus, limit);
  }

  patchRadarDealStatus(dealId: number, dealStatus: RadarDeal["status"]): RadarDeal | null {
    return radar.patchRadarDealStatus(this.ctx, dealId, dealStatus);
  }

  /** Whether the newest alert of this item or radar deal is still waiting for the end of quiet hours. */
  isAlertHeld(of: { itemId: number } | { radarDealId: number }): boolean {
    return alerts.isAlertHeld(this.ctx, of);
  }

  markRadarDealAlerted(dealId: number): void {
    radar.markRadarDealAlerted(this.ctx, dealId);
  }

  // eBay deal hunts

  listEbayHunts(): EbayHunt[] {
    return hunts.listEbayHunts(this.ctx);
  }

  getEbayHuntById(huntId: number): EbayHunt | null {
    return hunts.getEbayHuntById(this.ctx, huntId);
  }

  createEbayHunt(input: hunts.NewEbayHunt): EbayHunt {
    return hunts.createEbayHunt(this.ctx, input);
  }

  patchEbayHunt(huntId: number, patch: hunts.EbayHuntPatch): EbayHunt | null {
    return hunts.patchEbayHunt(this.ctx, huntId, patch);
  }

  deleteEbayHunt(huntId: number): boolean {
    return hunts.deleteEbayHunt(this.ctx, huntId);
  }

  listEbayHuntListings(huntId: number, listingStatus: EbayHuntListing["status"] | "all" = "active"): EbayHuntListing[] {
    return hunts.listEbayHuntListings(this.ctx, huntId, listingStatus);
  }

  getEbayHuntListingById(listingId: number): EbayHuntListing | null {
    return hunts.getEbayHuntListingById(this.ctx, listingId);
  }

  upsertEbayHuntResearch(
    huntId: number,
    evaluated: EvaluatedEbayHuntResult,
  ): { hunt: EbayHunt; listings: EbayHuntListing[]; newSteals: EbayHuntListing[] } {
    return hunts.upsertEbayHuntResearch(this.ctx, huntId, evaluated);
  }

  patchEbayHuntListingStatus(listingId: number, listingStatus: EbayHuntListing["status"]): EbayHuntListing | null {
    return hunts.patchEbayHuntListingStatus(this.ctx, listingId, listingStatus);
  }

  markEbayHuntListingAlerted(listingId: number): void {
    hunts.markEbayHuntListingAlerted(this.ctx, listingId);
  }

  // Amazon to eBay comparisons

  getCrossMarketLinkByAmazonId(amazonItemId: number): CrossMarketLink | null {
    return comparisons.getCrossMarketLinkByAmazonId(this.ctx, amazonItemId);
  }

  getCrossMarketMatchById(matchId: number): CrossMarketMatch | null {
    return comparisons.getCrossMarketMatchById(this.ctx, matchId);
  }

  ensureCrossMarketLink(amazonItemId: number): CrossMarketLink | null {
    return comparisons.ensureCrossMarketLink(this.ctx, amazonItemId);
  }

  ensureAllAmazonCrossMarketLinks(): number {
    return comparisons.ensureAllAmazonCrossMarketLinks(this.ctx);
  }

  listCrossMarketMatches(linkId: number, matchStatus: CrossMarketMatch["status"] | "all" = "active"): CrossMarketMatch[] {
    return comparisons.listCrossMarketMatches(this.ctx, linkId, matchStatus);
  }

  listCrossMarketComparisons(filters: comparisons.ComparisonFilters = {}): CrossMarketComparisonSummary[] {
    return comparisons.listCrossMarketComparisons(this.ctx, filters);
  }

  getCrossMarketComparison(
    amazonItemId: number,
  ): (CrossMarketComparisonDetail & { matchIdentitySummary: string }) | null {
    return comparisons.getCrossMarketComparison(this.ctx, amazonItemId);
  }

  patchCrossMarketLink(amazonItemId: number, patch: comparisons.CrossMarketLinkPatch): CrossMarketLink | null {
    return comparisons.patchCrossMarketLink(this.ctx, amazonItemId, patch);
  }

  upsertCrossMarketMatches(
    amazonItemId: number,
    evaluated: EvaluatedCrossMarketResult,
  ): { link: CrossMarketLink; matches: CrossMarketMatch[]; newSteals: CrossMarketMatch[] } {
    return comparisons.upsertCrossMarketMatches(this.ctx, amazonItemId, evaluated);
  }

  recalculateCrossMarketLink(amazonItemId: number, comparedAtOverride?: string): CrossMarketLink | null {
    return comparisons.recalculateCrossMarketLink(this.ctx, amazonItemId, comparedAtOverride);
  }

  recalculateAllCrossMarketLinks(): number {
    return comparisons.recalculateAllCrossMarketLinks(this.ctx);
  }

  patchCrossMarketMatchStatus(
    matchId: number,
    matchStatus: CrossMarketMatch["status"],
  ): { match: CrossMarketMatch; link: CrossMarketLink | null } | null {
    return comparisons.patchCrossMarketMatchStatus(this.ctx, matchId, matchStatus);
  }

  markCrossMarketLinkAlerted(linkId: number, bestPrice: number | null): void {
    comparisons.markCrossMarketLinkAlerted(this.ctx, linkId, bestPrice);
  }

  markCrossMarketMatchAlerted(matchId: number): void {
    comparisons.markCrossMarketMatchAlerted(this.ctx, matchId);
  }

  getCrossMarketSweepQueue(limit = 50, staleMinutes = 0): comparisons.SweepQueueEntry[] {
    return comparisons.getCrossMarketSweepQueue(this.ctx, limit, staleMinutes);
  }
}
