import {
  fetchAmazonProduct,
  fetchCamelBaseline,
  parseAmazonUrl,
  sanitizeImageUrl,
  sanitizeProductTitle,
  type FetchLike,
} from "./collectors/amazon.js";
import {
  sendDiscordCrossMarketAlert,
  sendDiscordDealAlert,
  sendDiscordEbayHuntAlert,
  sendDiscordRadarAlert,
} from "./collectors/discord.js";
import {
  buildEbayCompareSearchUrl,
  evaluateCrossMarketMatches,
} from "./collectors/cross-market.js";
import { fetchEbayItem, parseEbayUrl } from "./collectors/ebay.js";
import {
  buildEbayCanadaSearchUrl,
  evaluateEbayHuntListings,
  searchEbayBrowseApi,
  type RawEbaySearchListing,
} from "./collectors/ebay-hunts.js";
import {
  fetchCamelTopDrops,
  fetchRedFlagDeals,
  matchRadarRules,
} from "./collectors/radar.js";
import { getRegionConfig, normalizeRegion } from "./config.js";
import type { UpsertTrackedItemInput, VantageDatabase } from "./db.js";
import {
  computeHistoricalStats,
  evaluateAlertDecision,
  isWithinQuietHours,
  parseCouponText,
  parsePriceText,
  scoreItemDeal,
} from "./scoring.js";
import type {
  CrossMarketLink,
  CrossMarketMatch,
  EbayHunt,
  EbayHuntListing,
  ItemBucket,
  RadarDeal,
  TrackedItem,
  VantageConfig,
} from "./types.js";

export class VantageScheduler {
  private readonly db: VantageDatabase;
  private readonly config: VantageConfig;
  private readonly fetchImpl: FetchLike;
  private priceTimer: NodeJS.Timeout | null = null;
  private radarTimer: NodeJS.Timeout | null = null;
  private priceRunning = false;
  private radarRunning = false;
  private stopped = false;

  constructor(db: VantageDatabase, config: VantageConfig, fetchImpl: FetchLike = fetch) {
    this.db = db;
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  isActive(): boolean {
    return !this.stopped && (this.priceTimer !== null || this.radarTimer !== null);
  }

  start(): void {
    this.stopped = false;
    const priceMs = this.config.checkIntervalMinutes * 60 * 1000;
    const radarMs = this.config.radarIntervalMinutes * 60 * 1000;

    this.priceTimer = setInterval(() => {
      void this.runPriceRefreshCycle();
    }, priceMs);
    this.priceTimer.unref?.();

    this.radarTimer = setInterval(() => {
      void this.runRadarScan();
    }, radarMs);
    this.radarTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.priceTimer) {
      clearInterval(this.priceTimer);
      this.priceTimer = null;
    }
    if (this.radarTimer) {
      clearInterval(this.radarTimer);
      this.radarTimer = null;
    }
  }

  async bootstrapBaseline(item: TrackedItem): Promise<TrackedItem> {
    if (item.marketplace !== "amazon") return item;
    if (item.camelAtlPrice !== null && item.camelAvg90d !== null) return item;
    const baseline = await fetchCamelBaseline(item.externalId, item.region, this.fetchImpl);
    if (baseline.ok) {
      return (
        this.db.updateItemBaselines(item.id, baseline.camelAtlPrice, baseline.camelAvg90d) ?? item
      );
    }
    return item;
  }

  async trackUrl(input: {
    url: string;
    bucket?: ItemBucket;
    targetPrice?: number | string | null;
    title?: string | null;
    imageUrl?: string | null;
    listedPrice?: number | string | null;
    couponText?: string | null;
    couponDiscount?: number;
    quantity?: number;
    shippingCost?: number | string;
    inStock?: boolean;
    isPrime?: boolean;
    listingType?: "fixed" | "auction" | "unknown";
    auctionEndsAt?: string | null;
  }): Promise<{ created: boolean; item: TrackedItem }> {
    const rawUrl = String(input.url ?? "").trim();
    if (!rawUrl) {
      throw new Error("Product URL is required");
    }

    const settings = this.db.getSettings();
    const amazonParsed = parseAmazonUrl(rawUrl, settings.defaultRegion);
    const ebayParsed = amazonParsed ? null : parseEbayUrl(rawUrl, settings.defaultRegion);
    if (!amazonParsed && !ebayParsed) {
      throw new Error("Only supported Amazon or eBay product URLs can be tracked");
    }

    const targetPrice =
      input.targetPrice !== undefined && input.targetPrice !== null && input.targetPrice !== ""
        ? parsePriceText(input.targetPrice)
        : null;
    const bucket: ItemBucket = input.bucket ?? "manual";

    if (amazonParsed) {
      const regionCfg = getRegionConfig(amazonParsed.region);
      const cleanProvidedTitle =
        typeof input.title === "string" && sanitizeProductTitle(input.title)
          ? sanitizeProductTitle(input.title)
          : null;
      const providedPrice =
        input.listedPrice !== undefined && input.listedPrice !== null
          ? parsePriceText(input.listedPrice)
          : null;
      const providedCoupon =
        typeof input.couponText === "string"
          ? parseCouponText(input.couponText, providedPrice)
          : typeof input.couponDiscount === "number"
            ? input.couponDiscount
            : 0;

      let title = cleanProvidedTitle ?? `Amazon Item ${amazonParsed.asin}`;
      let imageUrl = sanitizeImageUrl(typeof input.imageUrl === "string" ? input.imageUrl : null);
      let listedPrice = providedPrice;
      let couponDiscount = providedCoupon;
      let couponText = typeof input.couponText === "string" ? input.couponText : null;
      let inStock = input.inStock !== false;
      let isPrime = Boolean(input.isPrime);
      let freshness: UpsertTrackedItemInput["freshnessStatus"] =
        providedPrice !== null ? "extension_sync" : "baseline_only";
      let snapshotSource: UpsertTrackedItemInput["snapshotSource"] =
        providedPrice !== null ? "extension" : "manual";

      if (providedPrice === null) {
        const check = await fetchAmazonProduct(amazonParsed.asin, amazonParsed.region, this.fetchImpl);
        if (check.status === "ok") {
          title = check.title ?? title;
          imageUrl = check.imageUrl ?? imageUrl;
          listedPrice = check.listedPrice;
          couponDiscount = check.couponDiscount;
          couponText = check.couponText;
          inStock = check.inStock;
          isPrime = check.isPrime;
          freshness = "live_check";
          snapshotSource = "live_check";
        } else if (check.status === "throttled") {
          freshness = "throttled";
        }
      }

      const baseline = await fetchCamelBaseline(amazonParsed.asin, amazonParsed.region, this.fetchImpl);
      if (baseline.title && title.startsWith("Amazon Item ")) {
        title = sanitizeProductTitle(baseline.title) || baseline.title;
      }

      const upsertRes = this.db.upsertItem({
        marketplace: "amazon",
        region: amazonParsed.region,
        externalId: amazonParsed.asin,
        bucket,
        url: amazonParsed.canonicalUrl,
        title,
        imageUrl,
        currency: regionCfg.currency,
        quantity: typeof input.quantity === "number" ? input.quantity : 1,
        listedPrice,
        couponDiscount,
        couponText,
        shippingCost:
          input.shippingCost !== undefined ? (parsePriceText(input.shippingCost) ?? 0) : 0,
        inStock,
        isPrime,
        freshnessStatus: freshness,
        snapshotSource,
        camelAtlPrice: baseline.camelAtlPrice,
        camelAvg90d: baseline.camelAvg90d,
      });

      const finalItem =
        targetPrice !== null
          ? (this.db.patchItem(upsertRes.item.id, { targetPrice }) ?? upsertRes.item)
          : upsertRes.item;

      await this.evaluateAndNotifyItem(finalItem);
      return {
        created: upsertRes.created,
        item: this.db.getItemById(finalItem.id) ?? finalItem,
      };
    }

    const parsed = ebayParsed!;
    const regionCfg = getRegionConfig(parsed.region);
    const cleanProvidedTitle =
      typeof input.title === "string" && sanitizeProductTitle(input.title)
        ? sanitizeProductTitle(input.title)
        : null;
    const providedPrice =
      input.listedPrice !== undefined && input.listedPrice !== null
        ? parsePriceText(input.listedPrice)
        : null;

    let title = cleanProvidedTitle ?? `eBay Item ${parsed.itemId}`;
    let imageUrl = sanitizeImageUrl(typeof input.imageUrl === "string" ? input.imageUrl : null);
    let listedPrice = providedPrice;
    let shippingCost =
      input.shippingCost !== undefined ? (parsePriceText(input.shippingCost) ?? 0) : 0;
    let inStock = input.inStock !== false;
    let listingType: "fixed" | "auction" | "unknown" = input.listingType ?? "unknown";
    let auctionEndsAt = typeof input.auctionEndsAt === "string" ? input.auctionEndsAt : null;
    let freshness: UpsertTrackedItemInput["freshnessStatus"] =
      providedPrice !== null ? "extension_sync" : "baseline_only";
    let snapshotSource: UpsertTrackedItemInput["snapshotSource"] =
      providedPrice !== null ? "extension" : "manual";

    if (providedPrice === null) {
      const check = await fetchEbayItem(parsed.itemId, parsed.region, this.fetchImpl);
      if (check.status === "ok") {
        title = check.title ?? title;
        imageUrl = check.imageUrl ?? imageUrl;
        listedPrice = check.listedPrice;
        shippingCost = check.shippingCost;
        inStock = check.inStock;
        listingType = check.listingType;
        auctionEndsAt = check.auctionEndsAt;
        freshness = "live_check";
        snapshotSource = "live_check";
      } else if (check.status === "throttled") {
        freshness = "throttled";
      }
    }

    const upsertRes = this.db.upsertItem({
      marketplace: "ebay",
      region: parsed.region,
      externalId: parsed.itemId,
      bucket,
      url: parsed.canonicalUrl,
      title,
      imageUrl,
      currency: regionCfg.currency,
      quantity: 1,
      listedPrice,
      couponDiscount: 0,
      shippingCost,
      inStock,
      listingType,
      auctionEndsAt,
      freshnessStatus: freshness,
      snapshotSource,
    });

    const finalItem =
      targetPrice !== null
        ? (this.db.patchItem(upsertRes.item.id, { targetPrice }) ?? upsertRes.item)
        : upsertRes.item;

    await this.evaluateAndNotifyItem(finalItem);
    return {
      created: upsertRes.created,
      item: this.db.getItemById(finalItem.id) ?? finalItem,
    };
  }

  triageRadarDeal(
    dealId: number,
    nextStatus: RadarDeal["status"],
  ): { deal: RadarDeal; trackedItem: TrackedItem | null } | null {
    const deal = this.db.patchRadarDealStatus(dealId, nextStatus);
    if (!deal) return null;

    let trackedItem: TrackedItem | null = null;
    if (nextStatus === "tracked") {
      const settings = this.db.getSettings();
      let amazonParsed = parseAmazonUrl(deal.url, settings.defaultRegion);
      if (!amazonParsed) {
        const camelAsin = deal.url.match(/camelcamelcamel\.com\/product\/([A-Z0-9]{10})/i);
        if (camelAsin) {
          const hostMatch = deal.url.match(/^https?:\/\/([a-z]{2})\.camelcamelcamel\.com/i);
          const region = normalizeRegion(hostMatch?.[1], settings.defaultRegion);
          const cfg = getRegionConfig(region);
          amazonParsed = {
            asin: camelAsin[1].toUpperCase(),
            region,
            canonicalUrl: `https://${cfg.amazonDomain}/dp/${camelAsin[1].toUpperCase()}`,
          };
        }
      }
      const ebayParsed = amazonParsed ? null : parseEbayUrl(deal.url, settings.defaultRegion);
      if (amazonParsed || ebayParsed) {
        const parsed = amazonParsed ?? ebayParsed!;
        const isAmazon = Boolean(amazonParsed);
        trackedItem = this.db.upsertItem({
          marketplace: isAmazon ? "amazon" : "ebay",
          region: parsed.region,
          externalId: amazonParsed ? amazonParsed.asin : ebayParsed!.itemId,
          bucket: "manual",
          url: parsed.canonicalUrl,
          title: deal.title,
          imageUrl: deal.imageUrl,
          currency: deal.currency,
          listedPrice: deal.price,
          freshnessStatus: "baseline_only",
          snapshotSource: "manual",
        }).item;
      }
    }

    return { deal, trackedItem };
  }

  async evaluateAndNotifyItem(item: TrackedItem): Promise<boolean> {
    const settings = this.db.getSettings();
    const webhookUrl = this.db.getDiscordWebhookUrl();
    const snapshots = this.db.listSnapshots(item.id, 500);
    const stats = computeHistoricalStats(snapshots);
    const scoreResult = scoreItemDeal({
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
      listingType: item.listingType,
      auctionEndsAt: item.auctionEndsAt,
    });

    const decision = evaluateAlertDecision(item, scoreResult, settings, this.config.timezone);

    if (!decision.shouldSend) {
      // Only log suppressed alerts when an item actually reached strong/steal territory
      if (scoreResult.tier === "steal" || scoreResult.tier === "strong") {
        this.db.recordAlertLog({
          itemId: item.id,
          radarDealId: null,
          channel: "discord",
          title: item.title,
          effectivePrice: item.effectivePrice,
          currency: item.currency,
          dealScore: scoreResult.score,
          triggerReason: decision.triggerSummary,
          status: "suppressed",
          detail: decision.reason,
        });
      }
      return false;
    }

    if (!webhookUrl) {
      this.db.recordAlertLog({
        itemId: item.id,
        radarDealId: null,
        channel: "discord",
        title: item.title,
        effectivePrice: item.effectivePrice,
        currency: item.currency,
        dealScore: scoreResult.score,
        triggerReason: decision.triggerSummary,
        status: "suppressed",
        detail: "No Discord webhook configured in Settings",
      });
      return false;
    }

    const res = await sendDiscordDealAlert(webhookUrl, item, decision.triggerSummary, this.fetchImpl);
    if (res.ok) {
      this.db.markItemAlerted(item.id, item.effectivePrice);
      this.db.recordAlertLog({
        itemId: item.id,
        radarDealId: null,
        channel: "discord",
        title: item.title,
        effectivePrice: item.effectivePrice,
        currency: item.currency,
        dealScore: scoreResult.score,
        triggerReason: decision.triggerSummary,
        status: "sent",
        detail: `Delivered (HTTP ${res.statusCode ?? 204})`,
      });
      return true;
    }

    this.db.recordAlertLog({
      itemId: item.id,
      radarDealId: null,
      channel: "discord",
      title: item.title,
      effectivePrice: item.effectivePrice,
      currency: item.currency,
      dealScore: scoreResult.score,
      triggerReason: decision.triggerSummary,
      status: "failed",
      detail: res.error ?? "Discord webhook failed",
    });
    return false;
  }

  async refreshSingleItem(itemId: number): Promise<{
    item: TrackedItem | null;
    status: "ok" | "throttled" | "error" | "not_found";
    alertSent: boolean;
    detail?: string;
  }> {
    const existing = this.db.getItemById(itemId);
    if (!existing) {
      return { item: null, status: "not_found", alertSent: false };
    }

    if (existing.marketplace === "amazon") {
      const check = await fetchAmazonProduct(existing.externalId, existing.region, this.fetchImpl);
      if (check.status === "throttled") {
        this.db.markItemFreshness(existing.id, "throttled", true);
        return {
          item: this.db.getItemById(existing.id),
          status: "throttled",
          alertSent: false,
          detail: check.detail,
        };
      }
      if (check.status === "error") {
        return {
          item: this.db.getItemById(existing.id),
          status: "error",
          alertSent: false,
          detail: check.detail,
        };
      }

      let updated = this.db.upsertItem({
        marketplace: "amazon",
        region: existing.region,
        externalId: existing.externalId,
        bucket: existing.bucket,
        url: existing.url,
        title: check.title ?? existing.title,
        imageUrl: check.imageUrl ?? existing.imageUrl,
        currency: existing.currency,
        quantity: existing.quantity,
        listedPrice: check.listedPrice ?? existing.listedPrice,
        couponDiscount: check.couponDiscount,
        couponText: check.couponText,
        shippingCost: existing.shippingCost,
        inStock: check.inStock,
        isPrime: check.isPrime,
        freshnessStatus: "live_check",
        snapshotSource: "live_check",
      }).item;

      updated = await this.bootstrapBaseline(updated);
      const alertSent = await this.evaluateAndNotifyItem(updated);
      return { item: this.db.getItemById(updated.id), status: "ok", alertSent };
    }

    const check = await fetchEbayItem(existing.externalId, existing.region, this.fetchImpl);
    if (check.status === "throttled") {
      this.db.markItemFreshness(existing.id, "throttled", true);
      return {
        item: this.db.getItemById(existing.id),
        status: "throttled",
        alertSent: false,
        detail: check.detail,
      };
    }
    if (check.status === "error") {
      return {
        item: this.db.getItemById(existing.id),
        status: "error",
        alertSent: false,
        detail: check.detail,
      };
    }

    const updated = this.db.upsertItem({
      marketplace: "ebay",
      region: existing.region,
      externalId: existing.externalId,
      bucket: existing.bucket,
      url: existing.url,
      title: check.title ?? existing.title,
      imageUrl: check.imageUrl ?? existing.imageUrl,
      currency: existing.currency,
      quantity: existing.quantity,
      listedPrice: check.listedPrice ?? existing.listedPrice,
      couponDiscount: 0,
      shippingCost: check.shippingCost,
      inStock: check.inStock,
      listingType: check.listingType,
      auctionEndsAt: check.auctionEndsAt,
      sellerName: check.sellerName,
      freshnessStatus: "live_check",
      snapshotSource: "live_check",
    }).item;

    const alertSent = await this.evaluateAndNotifyItem(updated);
    return { item: this.db.getItemById(updated.id), status: "ok", alertSent };
  }

  async runPriceRefreshCycle(delayMs = 850): Promise<{
    checked: number;
    throttled: number;
    alertsSent: number;
  }> {
    if (this.priceRunning) {
      return { checked: 0, throttled: 0, alertsSent: 0 };
    }
    this.priceRunning = true;
    let checked = 0;
    let throttled = 0;
    let alertsSent = 0;

    try {
      const items = this.db.listItems({ status: "active" });
      for (const item of items) {
        if (this.stopped) break;
        const res = await this.refreshSingleItem(item.id);
        checked += 1;
        if (res.status === "throttled") {
          throttled += 1;
          // Back off early if marketplace starts throttling
          if (throttled >= 3) break;
        }
        if (res.alertSent) alertsSent += 1;

        if (delayMs > 0 && checked < items.length) {
          const jitter = Math.round(delayMs * (0.7 + Math.random() * 0.6));
          await new Promise((r) => setTimeout(r, jitter));
        }
      }

      this.db.recordSyncEvent({
        source: "scheduler",
        bucket: "all",
        itemsSeen: checked,
        itemsAdded: 0,
        itemsUpdated: checked - throttled,
        itemsArchived: 0,
        alertsSent,
        status: throttled > 0 ? "partial" : "ok",
        detail: throttled > 0 ? `${throttled} item(s) throttled during background check` : null,
      });
    } finally {
      this.priceRunning = false;
    }

    return { checked, throttled, alertsSent };
  }

  async runRadarScan(): Promise<{
    candidatesScanned: number;
    matchedDeals: number;
    newDeals: number;
    alertsSent: number;
    deals: RadarDeal[];
  }> {
    if (this.radarRunning) {
      return { candidatesScanned: 0, matchedDeals: 0, newDeals: 0, alertsSent: 0, deals: [] };
    }
    this.radarRunning = true;
    let candidatesScanned = 0;
    let matchedDeals = 0;
    let newDeals = 0;
    let alertsSent = 0;
    const savedDeals: RadarDeal[] = [];

    try {
      const settings = this.db.getSettings();
      const rules = this.db.listRadarRules();
      const enabledRules = rules.filter((r) => r.enabled);
      const enabledHunts = this.db.getEbayCredentials()
        ? this.db.listEbayHunts().filter((h) => h.enabled)
        : [];
      const enabledCompareQueue = this.db.getEbayCredentials()
        ? this.db.getCrossMarketSweepQueue(25, 0)
        : [];

      if (enabledRules.length === 0 && enabledHunts.length === 0 && enabledCompareQueue.length === 0) {
        return { candidatesScanned: 0, matchedDeals: 0, newDeals: 0, alertsSent: 0, deals: [] };
      }

      if (enabledRules.length > 0) {
        const [rfdCandidates, camelCandidates] = await Promise.all([
          fetchRedFlagDeals(settings.defaultCurrency, this.fetchImpl),
          fetchCamelTopDrops(settings.defaultRegion, this.fetchImpl),
        ]);

        const allCandidates = [...rfdCandidates, ...camelCandidates];
        candidatesScanned = allCandidates.length;

        const matched = matchRadarRules(allCandidates, enabledRules);
        matchedDeals = matched.length;
        const webhookUrl = this.db.getDiscordWebhookUrl();

        for (const m of matched) {
          const res = this.db.upsertRadarDeal({
            ruleId: m.rule.id,
            source: m.candidate.source,
            externalKey: m.candidate.externalKey,
            title: m.candidate.title,
            url: m.candidate.url,
            merchant: m.candidate.merchant,
            imageUrl: m.candidate.imageUrl,
            price: m.candidate.price,
            currency: m.candidate.currency,
            communityScore: m.candidate.communityScore,
            dropPct: m.candidate.dropPct,
            dealScore: m.dealScore,
            reasons: m.reasons,
          });
          savedDeals.push(res.deal);

          if (res.isNew) {
            newDeals += 1;
            if (m.rule.notifyDiscord && webhookUrl) {
              const sendRes = await sendDiscordRadarAlert(
                webhookUrl,
                res.deal,
                m.rule.name,
                this.fetchImpl,
              );
              if (sendRes.ok) {
                this.db.markRadarDealAlerted(res.deal.id);
                alertsSent += 1;
                this.db.recordAlertLog({
                  itemId: null,
                  radarDealId: res.deal.id,
                  channel: "discord",
                  title: res.deal.title,
                  effectivePrice: res.deal.price,
                  currency: res.deal.currency,
                  dealScore: res.deal.dealScore,
                  triggerReason: `Radar Rule: ${m.rule.name}`,
                  status: "sent",
                  detail: `Delivered (HTTP ${sendRes.statusCode ?? 204})`,
                });
              } else {
                this.db.recordAlertLog({
                  itemId: null,
                  radarDealId: res.deal.id,
                  channel: "discord",
                  title: res.deal.title,
                  effectivePrice: res.deal.price,
                  currency: res.deal.currency,
                  dealScore: res.deal.dealScore,
                  triggerReason: `Radar Rule: ${m.rule.name}`,
                  status: "failed",
                  detail: sendRes.error ?? "Discord webhook failed",
                });
              }
            }
          }
        }

        this.db.recordSyncEvent({
          source: "radar",
          bucket: "deal_radar",
          itemsSeen: candidatesScanned,
          itemsAdded: newDeals,
          itemsUpdated: matchedDeals - newDeals,
          itemsArchived: 0,
          alertsSent,
          status: "ok",
          detail: `Scanned ${candidatesScanned} feed items against ${enabledRules.length} active rule(s)`,
        });
      }

      for (const hunt of enabledHunts) {
        try {
          await this.researchEbayHunt(hunt.id);
        } catch {
          // Non-fatal: continue other scheduled hunts
        }
      }

      if (enabledCompareQueue.length > 0) {
        for (const entry of enabledCompareQueue) {
          try {
            await this.scanCrossMarketItem(entry.amazonItemId);
          } catch {
            // Non-fatal: continue remaining parallel comparisons
          }
        }
      }
    } finally {
      this.radarRunning = false;
    }

    return { candidatesScanned, matchedDeals, newDeals, alertsSent, deals: savedDeals };
  }

  async ingestEbayHuntListings(
    huntId: number,
    rawListings: RawEbaySearchListing[],
    source: "extension" | "ebay_api" = "extension",
  ): Promise<{
    mode: "extension_sync" | "ebay_api";
    hunt: EbayHunt;
    listings: EbayHuntListing[];
    alertsSent: number;
    searchUrl: string;
    soldCompsUrl: string;
  } | null> {
    const existing = this.db.getEbayHuntById(huntId);
    if (!existing) return null;

    const evaluated = evaluateEbayHuntListings(existing, rawListings);
    const saved = this.db.upsertEbayHuntResearch(huntId, evaluated);
    const webhookUrl = this.db.getDiscordWebhookUrl();
    let alertsSent = 0;

    if (saved.hunt.notifyDiscord && webhookUrl) {
      for (const steal of saved.newSteals.slice(0, 3)) {
        const res = await sendDiscordEbayHuntAlert(webhookUrl, saved.hunt, steal, this.fetchImpl);
        if (res.ok) {
          this.db.markEbayHuntListingAlerted(steal.id);
          alertsSent += 1;
          this.db.recordAlertLog({
            itemId: null,
            radarDealId: null,
            channel: "discord",
            title: steal.title,
            effectivePrice: steal.landedPrice,
            currency: steal.currency,
            dealScore: steal.dealScore,
            triggerReason: `eBay Canada Hunt: ${saved.hunt.name}`,
            status: "sent",
            detail: `Delivered (HTTP ${res.statusCode ?? 204})`,
          });
        } else {
          this.db.recordAlertLog({
            itemId: null,
            radarDealId: null,
            channel: "discord",
            title: steal.title,
            effectivePrice: steal.landedPrice,
            currency: steal.currency,
            dealScore: steal.dealScore,
            triggerReason: `eBay Canada Hunt: ${saved.hunt.name}`,
            status: "failed",
            detail: res.error ?? "Discord webhook failed",
          });
        }
      }
    }

    this.db.recordSyncEvent({
      source,
      bucket: "ebay_hunt",
      itemsSeen: rawListings.length,
      itemsAdded: evaluated.listingCount,
      itemsUpdated: 0,
      itemsArchived: 0,
      alertsSent,
      status: "ok",
      detail: `${saved.hunt.name}: ${evaluated.verdict}`,
    });

    return {
      mode: source === "ebay_api" ? "ebay_api" : "extension_sync",
      hunt: saved.hunt,
      listings: saved.listings,
      alertsSent,
      searchUrl: buildEbayCanadaSearchUrl(saved.hunt),
      soldCompsUrl: buildEbayCanadaSearchUrl(saved.hunt, { soldComps: true }),
    };
  }

  async researchEbayHunt(huntId: number): Promise<{
    mode: "ebay_api" | "extension_research";
    hunt: EbayHunt;
    listings: EbayHuntListing[];
    alertsSent: number;
    searchUrl: string;
    soldCompsUrl: string;
    error?: string;
  } | null> {
    const hunt = this.db.getEbayHuntById(huntId);
    if (!hunt) return null;

    const searchUrl = buildEbayCanadaSearchUrl(hunt);
    const soldCompsUrl = buildEbayCanadaSearchUrl(hunt, { soldComps: true });
    const creds = this.db.getEbayCredentials();

    if (!creds) {
      return {
        mode: "extension_research",
        hunt,
        listings: this.db.listEbayHuntListings(huntId, "active"),
        alertsSent: 0,
        searchUrl,
        soldCompsUrl,
      };
    }

    try {
      const rawListings = await searchEbayBrowseApi(hunt, creds, this.fetchImpl);
      const ingested = await this.ingestEbayHuntListings(huntId, rawListings, "ebay_api");
      if (!ingested) return null;
      return {
        mode: "ebay_api",
        hunt: ingested.hunt,
        listings: ingested.listings,
        alertsSent: ingested.alertsSent,
        searchUrl,
        soldCompsUrl,
      };
    } catch (error) {
      return {
        mode: "extension_research",
        hunt,
        listings: this.db.listEbayHuntListings(huntId, "active"),
        alertsSent: 0,
        searchUrl,
        soldCompsUrl,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  triageEbayHuntListing(
    listingId: number,
    nextStatus: EbayHuntListing["status"],
  ): { listing: EbayHuntListing; trackedItem: TrackedItem | null } | null {
    const listing = this.db.patchEbayHuntListingStatus(listingId, nextStatus);
    if (!listing) return null;

    let trackedItem: TrackedItem | null = null;
    if (nextStatus === "tracked") {
      const hunt = this.db.getEbayHuntById(listing.huntId);
      trackedItem = this.db.upsertItem({
        marketplace: "ebay",
        region: "CA",
        externalId: listing.externalId,
        bucket: "manual",
        url: listing.url,
        title: listing.title,
        imageUrl: listing.imageUrl,
        currency: listing.currency,
        listedPrice: listing.listedPrice,
        shippingCost: listing.shippingCost,
        listingType: listing.listingType,
        freshnessStatus: "extension_sync",
        snapshotSource: "extension",
      }).item;

      if (hunt?.targetPrice !== null && hunt?.targetPrice !== undefined) {
        trackedItem =
          this.db.patchItem(trackedItem.id, { targetPrice: hunt.targetPrice }) ?? trackedItem;
      }
    }

    return { listing, trackedItem };
  }

  async ingestCrossMarketListings(
    amazonItemId: number,
    rawListings: RawEbaySearchListing[],
    source: "extension" | "ebay_api" = "extension",
  ): Promise<{
    mode: "extension_sync" | "ebay_api";
    amazonItem: TrackedItem;
    link: CrossMarketLink;
    matches: CrossMarketMatch[];
    alertsSent: number;
    searchUrl: string;
    soldCompsUrl: string;
  } | null> {
    const amazonItem = this.db.getItemById(amazonItemId);
    if (!amazonItem || amazonItem.marketplace !== "amazon") return null;

    const existingLink = this.db.ensureCrossMarketLink(amazonItemId);
    if (!existingLink) return null;

    const settings = this.db.getSettings();
    const evaluated = evaluateCrossMarketMatches(amazonItem, existingLink, rawListings, settings);
    const saved = this.db.upsertCrossMarketMatches(amazonItemId, evaluated);
    const webhookUrl = this.db.getDiscordWebhookUrl();
    const preset = amazonItem.sensitivity ?? settings.defaultSensitivity;
    let alertsSent = 0;

    if (
      saved.link.notifyDiscord &&
      preset !== "muted" &&
      !isWithinQuietHours(settings, new Date(), this.config.timezone) &&
      saved.newSteals.length > 0
    ) {
      const topSteal = saved.newSteals[0];
      const nowMs = Date.now();
      const cooldownMs = settings.cooldownHours * 60 * 60 * 1000;
      const lastAlertMs = saved.link.lastAlertedAt ? Date.parse(saved.link.lastAlertedAt) : Number.NaN;
      const inCooldown = Number.isFinite(lastAlertMs) && nowMs - lastAlertMs < cooldownMs;
      const prevPrice = saved.link.lastAlertedPrice;
      const droppedEnough =
        prevPrice !== null &&
        prevPrice > 0 &&
        (prevPrice - topSteal.allInPrice >= 5 ||
          (prevPrice - topSteal.allInPrice) / prevPrice >= 0.05);

      const triggerReason = `Parallel eBay Canada Deal (${amazonItem.bucket === "amazon_cart" ? "Amazon Cart" : "Saved for Later"})`;

      if (inCooldown && !droppedEnough) {
        this.db.recordAlertLog({
          itemId: amazonItem.id,
          radarDealId: null,
          channel: "discord",
          title: topSteal.title,
          effectivePrice: topSteal.allInPrice,
          currency: topSteal.currency,
          dealScore: topSteal.dealScore,
          triggerReason,
          status: "suppressed",
          detail: `Within ${settings.cooldownHours}h cooldown without additional 5% or $5 drop`,
        });
      } else if (!webhookUrl) {
        this.db.recordAlertLog({
          itemId: amazonItem.id,
          radarDealId: null,
          channel: "discord",
          title: topSteal.title,
          effectivePrice: topSteal.allInPrice,
          currency: topSteal.currency,
          dealScore: topSteal.dealScore,
          triggerReason,
          status: "suppressed",
          detail: "No Discord webhook configured in Settings",
        });
      } else {
        const res = await sendDiscordCrossMarketAlert(
          webhookUrl,
          amazonItem,
          saved.link,
          topSteal,
          evaluated.amazonBreakdown,
          settings.taxLabel,
          this.fetchImpl,
        );
        if (res.ok) {
          this.db.markCrossMarketLinkAlerted(saved.link.id, topSteal.allInPrice);
          this.db.markCrossMarketMatchAlerted(topSteal.id);
          alertsSent += 1;
          this.db.recordAlertLog({
            itemId: amazonItem.id,
            radarDealId: null,
            channel: "discord",
            title: topSteal.title,
            effectivePrice: topSteal.allInPrice,
            currency: topSteal.currency,
            dealScore: topSteal.dealScore,
            triggerReason,
            status: "sent",
            detail: `Delivered (HTTP ${res.statusCode ?? 204}) · ${topSteal.reasons.slice(0, 2).join(" · ")}`,
          });
        } else {
          this.db.recordAlertLog({
            itemId: amazonItem.id,
            radarDealId: null,
            channel: "discord",
            title: topSteal.title,
            effectivePrice: topSteal.allInPrice,
            currency: topSteal.currency,
            dealScore: topSteal.dealScore,
            triggerReason,
            status: "failed",
            detail: res.error ?? "Discord webhook failed",
          });
        }
      }
    }

    this.db.recordSyncEvent({
      source,
      bucket: "cross_market",
      itemsSeen: rawListings.length,
      itemsAdded: saved.matches.length,
      itemsUpdated: 0,
      itemsArchived: 0,
      alertsSent,
      status: "ok",
      detail: `${saved.link.query}: ${saved.link.verdict ?? "Compared"}`,
    });

    return {
      mode: source === "ebay_api" ? "ebay_api" : "extension_sync",
      amazonItem,
      link: saved.link,
      matches: saved.matches,
      alertsSent,
      searchUrl: buildEbayCompareSearchUrl(amazonItemId, saved.link),
      soldCompsUrl: buildEbayCompareSearchUrl(amazonItemId, saved.link, { soldComps: true }),
    };
  }

  async scanCrossMarketItem(amazonItemId: number): Promise<{
    mode: "ebay_api" | "extension_research";
    amazonItem: TrackedItem;
    link: CrossMarketLink;
    matches: CrossMarketMatch[];
    alertsSent: number;
    searchUrl: string;
    soldCompsUrl: string;
    error?: string;
  } | null> {
    const amazonItem = this.db.getItemById(amazonItemId);
    if (!amazonItem || amazonItem.marketplace !== "amazon") return null;
    const link = this.db.ensureCrossMarketLink(amazonItemId);
    if (!link) return null;

    const searchUrl = buildEbayCompareSearchUrl(amazonItemId, link);
    const soldCompsUrl = buildEbayCompareSearchUrl(amazonItemId, link, { soldComps: true });
    const creds = this.db.getEbayCredentials();

    if (!creds) {
      return {
        mode: "extension_research",
        amazonItem,
        link,
        matches: this.db.listCrossMarketMatches(link.id, "active"),
        alertsSent: 0,
        searchUrl,
        soldCompsUrl,
      };
    }

    try {
      const rawListings = await searchEbayBrowseApi(
        {
          query: link.query,
          includeKeywords: link.includeKeywords,
          excludeKeywords: link.excludeKeywords,
          canadaOnly: link.canadaOnly,
          conditionFilter: link.conditionFilter,
          buyingFormat: link.buyingFormat,
          targetPrice: amazonItem.targetPrice,
        },
        creds,
        this.fetchImpl,
      );
      const ingested = await this.ingestCrossMarketListings(amazonItemId, rawListings, "ebay_api");
      if (!ingested) return null;
      return {
        mode: "ebay_api",
        amazonItem: ingested.amazonItem,
        link: ingested.link,
        matches: ingested.matches,
        alertsSent: ingested.alertsSent,
        searchUrl,
        soldCompsUrl,
      };
    } catch (error) {
      return {
        mode: "extension_research",
        amazonItem,
        link,
        matches: this.db.listCrossMarketMatches(link.id, "active"),
        alertsSent: 0,
        searchUrl,
        soldCompsUrl,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async scanAllCrossMarketItems(delayMs = 350): Promise<{
    mode: "ebay_api" | "extension_research";
    scanned: number;
    alertsSent: number;
    queueLength: number;
  }> {
    const queue = this.db.getCrossMarketSweepQueue(100, 0);
    const creds = this.db.getEbayCredentials();
    if (!creds) {
      return {
        mode: "extension_research",
        scanned: 0,
        alertsSent: 0,
        queueLength: queue.length,
      };
    }

    let scanned = 0;
    let alertsSent = 0;
    for (const entry of queue) {
      if (this.stopped) break;
      const res = await this.scanCrossMarketItem(entry.amazonItemId);
      if (res) {
        scanned += 1;
        alertsSent += res.alertsSent;
      }
      if (delayMs > 0 && scanned < queue.length) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    return {
      mode: "ebay_api",
      scanned,
      alertsSent,
      queueLength: queue.length,
    };
  }

  triageCrossMarketMatch(
    matchId: number,
    nextStatus: CrossMarketMatch["status"],
  ): { match: CrossMarketMatch; link: CrossMarketLink | null; trackedItem: TrackedItem | null } | null {
    const res = this.db.patchCrossMarketMatchStatus(matchId, nextStatus);
    if (!res) return null;

    let trackedItem: TrackedItem | null = null;
    if (nextStatus === "tracked") {
      trackedItem = this.db.upsertItem({
        marketplace: "ebay",
        region: "CA",
        externalId: res.match.externalId,
        bucket: "manual",
        url: res.match.url,
        title: res.match.title,
        imageUrl: res.match.imageUrl,
        currency: res.match.currency,
        listedPrice: res.match.listedPrice,
        shippingCost: res.match.shippingCost,
        listingType: res.match.listingType,
        freshnessStatus: "extension_sync",
        snapshotSource: "extension",
      }).item;
    }

    return {
      match: res.match,
      link: res.link,
      trackedItem,
    };
  }
}
