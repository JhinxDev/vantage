import {
  fetchAmazonProduct,
  fetchCamelBaseline,
  type FetchLike,
} from "./collectors/amazon.js";
import {
  sendDiscordDealAlert,
  sendDiscordRadarAlert,
} from "./collectors/discord.js";
import { fetchEbayItem } from "./collectors/ebay.js";
import {
  fetchCamelTopDrops,
  fetchRedFlagDeals,
  matchRadarRules,
} from "./collectors/radar.js";
import type { VantageDatabase } from "./db.js";
import { computeHistoricalStats, evaluateAlertDecision, scoreItemDeal } from "./scoring.js";
import type { RadarDeal, TrackedItem, VantageConfig } from "./types.js";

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
      if (enabledRules.length === 0) {
        return { candidatesScanned: 0, matchedDeals: 0, newDeals: 0, alertsSent: 0, deals: [] };
      }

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
    } finally {
      this.radarRunning = false;
    }

    return { candidatesScanned, matchedDeals, newDeals, alertsSent, deals: savedDeals };
  }
}
