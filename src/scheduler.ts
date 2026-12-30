import {
  fetchAmazonProduct,
  fetchCamelBaseline,
  type CamelBaselineResult,
  parseAmazonUrl,
  sanitizeImageUrl,
  sanitizeProductTitle,
  type FetchLike,
} from "./collectors/amazon.js";
import {
  isDiscordBusy,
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
  matchRadarRules,
  readCamelTopDropsFeed,
  readRedFlagDealsFeed,
  type RadarCandidate,
} from "./collectors/radar.js";
import { getRegionConfig, normalizeRegion } from "./config.js";
import type { UpsertTrackedItemInput, VantageDatabase } from "./db.js";
import { JobBoard, type JobStart, type StartedJob } from "./scheduler/jobs.js";
import { runPriceCycle } from "./scheduler/price-cycle.js";
import {
  computeEffectivePrice,
  evaluateAlertDecision,
  isSnoozed,
  isWithinQuietHours,
  EBAY_DEAL_TRIGGER,
  HELD_BY_DISCORD,
  HELD_BY_QUIET_HOURS,
  parseCouponText,
  parsePriceText,
} from "./scoring.js";
import type {
  CrossMarketLink,
  CrossMarketMatch,
  EbayHunt,
  EbayHuntListing,
  ItemBucket,
  JobState,
  RadarDeal,
  RadarRule,
  TrackedItem,
  VantageConfig,
  RegionCode,
} from "./types.js";

export type { JobStart } from "./scheduler/jobs.js";

const FIRST_PRICE_CHECK_MS = 2 * 60_000;
const FIRST_RADAR_SCAN_MS = 60_000;
const DAY_MS = 86_400_000;
const BASELINE_PAUSE_MS = 6 * 3_600_000;

type TimerName = "price" | "radar" | "prune";

interface RadarScanResult {
  candidatesScanned: number;
  matchedDeals: number;
  newDeals: number;
  alertsSent: number;
  deals: RadarDeal[];
}

interface ComparisonScanResult {
  mode: "ebay_api" | "extension_research";
  scanned: number;
  alertsSent: number;
  queueLength: number;
}

/** A price of zero or less, or none at all, is no price. */
function realPrice(value: number | string | null | undefined): number | null {
  return parsePriceText(value) || null;
}

/** eBay API errors name the status. These three mean the request was refused. */
function wasRefused(error: string): boolean {
  return /HTTP (403|429|503)/.test(error);
}

export class VantageScheduler {
  private readonly jobs = new JobBoard();
  private readonly db: VantageDatabase;
  private readonly config: VantageConfig;
  private readonly fetchImpl: FetchLike;
  private readonly timers = new Map<TimerName, NodeJS.Timeout>();
  private nextPriceAt: string | null = null;
  private stopped = false;
  private readonly alerting = new Set<number>();
  private baselinePausedUntil = 0;
  private readonly baselineRetryAt = new Map<string, number>();

  constructor(db: VantageDatabase, config: VantageConfig, fetchImpl: FetchLike = fetch) {
    this.db = db;
    this.config = config;
    this.fetchImpl = fetchImpl;
  }

  startPriceRefresh(trigger: JobState["trigger"], delayMs = trigger === "manual" ? 250 : 850): JobStart {
    return this.priceRefreshJob(trigger, delayMs);
  }

  startComparisonScan(trigger: JobState["trigger"]): JobStart {
    return this.comparisonScanJob(trigger, 350).started;
  }

  startRadarScan(trigger: JobState["trigger"]): JobStart {
    return this.radarScanJob(trigger).started;
  }

  listJobs(): JobState[] {
    return this.jobs.list();
  }

  nextPriceCheckAt(): string | null {
    return this.nextPriceAt;
  }

  isActive(): boolean {
    return !this.stopped && this.timers.size > 0;
  }

  start(): void {
    this.stop();
    this.stopped = false;
    const priceMs = this.config.checkIntervalMinutes * 60_000;
    const radarMs = this.config.radarIntervalMinutes * 60_000;

    const priceTick = () => {
      this.nextPriceAt = new Date(Date.now() + priceMs).toISOString();
      this.guard("price check", () => this.runPriceRefreshCycle());
    };
    this.nextPriceAt = new Date(Date.now() + FIRST_PRICE_CHECK_MS).toISOString();
    this.after("price", FIRST_PRICE_CHECK_MS, () => {
      this.every("price", priceMs, priceTick);
      priceTick();
    });

    const radarTick = () => this.guard("radar scan", () => this.runRadarScan());
    this.after("radar", FIRST_RADAR_SCAN_MS, () => {
      this.every("radar", radarMs, radarTick);
      this.guard("radar scan", async () => {
        if (this.db.listRadarRules().some((rule) => rule.enabled)) await this.runRadarScan();
      });
    });

    const prune = () => this.guard("log cleanup", async () => this.db.pruneLogs());
    this.every("prune", DAY_MS, prune);
    prune();
  }

  stop(): void {
    this.stopped = true;
    // clearTimeout stops intervals too.
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.nextPriceAt = null;
  }

  private after(name: TimerName, ms: number, run: () => void): void {
    this.timers.set(name, setTimeout(run, ms).unref());
  }

  private every(name: TimerName, ms: number, run: () => void): void {
    this.timers.set(name, setInterval(run, ms).unref());
  }

  /** Nothing that runs on a timer may take the process down. */
  private guard(what: string, work: () => Promise<unknown>): void {
    work().catch((error) => console.error(`[vantage] scheduled ${what} failed`, error));
  }

  /**
   * The price history site often refuses servers, and a sync waits for the answer. So after a
   * refusal nobody asks for a while, and a product it has nothing on is asked about once a day.
   */
  private async askBaseline(asin: string, region: RegionCode): Promise<CamelBaselineResult> {
    const key = `${region}:${asin}`;
    const now = Date.now();
    if (now < this.baselinePausedUntil || now < (this.baselineRetryAt.get(key) ?? 0)) {
      return { ok: false, camelAtlPrice: null, camelAvg90d: null, title: null, detail: "Not asked again yet" };
    }
    const baseline = await fetchCamelBaseline(asin, region, this.fetchImpl);
    const answered = baseline.detail === undefined || baseline.detail === "HTTP 404";
    if (!answered) this.baselinePausedUntil = Date.now() + BASELINE_PAUSE_MS;
    else if (!baseline.ok) this.baselineRetryAt.set(key, Date.now() + DAY_MS);
    return baseline;
  }

  async bootstrapBaseline(item: TrackedItem): Promise<TrackedItem> {
    if (item.marketplace !== "amazon") return item;
    if (item.camelAtlPrice !== null && item.camelAvg90d !== null) return item;
    const baseline = await this.askBaseline(item.externalId, item.region);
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
      const providedPrice = realPrice(input.listedPrice);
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
      let inStock = input.inStock;
      let isPrime = input.isPrime;
      let failedCheck: "throttled" | "error" | "no_price" | null = null;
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
          if (check.listedPrice === null) failedCheck = "no_price";
        } else {
          failedCheck = check.status;
          if (check.status === "throttled") freshness = "throttled";
        }
      }

      const baseline = await this.askBaseline(amazonParsed.asin, amazonParsed.region);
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
        quantity: input.quantity,
        listedPrice,
        couponDiscount,
        couponText,
        shippingCost:
          input.shippingCost !== undefined ? (parsePriceText(input.shippingCost) ?? 0) : undefined,
        inStock,
        isPrime,
        freshnessStatus: freshness,
        snapshotSource,
        reactivate: "always",
        camelAtlPrice: baseline.camelAtlPrice,
        camelAvg90d: baseline.camelAvg90d,
      });
      if (failedCheck) this.db.markItemChecked(upsertRes.item.id, failedCheck);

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
    const providedPrice = realPrice(input.listedPrice);

    let title = cleanProvidedTitle ?? `eBay Item ${parsed.itemId}`;
    let imageUrl = sanitizeImageUrl(typeof input.imageUrl === "string" ? input.imageUrl : null);
    let listedPrice = providedPrice;
    let shippingCost =
      input.shippingCost !== undefined ? (parsePriceText(input.shippingCost) ?? 0) : undefined;
    let inStock = input.inStock;
    let failedCheck: "throttled" | "error" | "no_price" | null = null;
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
        if (check.listedPrice === null) failedCheck = "no_price";
      } else {
        failedCheck = check.status;
        if (check.status === "throttled") freshness = "throttled";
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
      listedPrice,
      couponDiscount: 0,
      shippingCost,
      inStock,
      listingType,
      auctionEndsAt,
      freshnessStatus: freshness,
      snapshotSource,
      reactivate: "always",
    });
    if (failedCheck) this.db.markItemChecked(upsertRes.item.id, failedCheck);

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
        const marketplace = amazonParsed ? "amazon" : "ebay";
        const externalId = amazonParsed ? amazonParsed.asin : ebayParsed!.itemId;
        const known = this.db.getItemByExternal(marketplace, parsed.region, externalId);
        trackedItem = this.db.upsertItem({
          marketplace,
          region: parsed.region,
          externalId,
          bucket: "manual",
          url: parsed.canonicalUrl,
          title: deal.title,
          imageUrl: deal.imageUrl,
          currency: deal.currency,
          // A price quoted in a feed must not replace one we read from the shop.
          listedPrice: known?.effectivePrice ? null : deal.price,
          freshnessStatus: "baseline_only",
          snapshotSource: "manual",
          reactivate: "always",
        }).item;
      }
    }

    return { deal, trackedItem };
  }

  async evaluateAndNotifyItem(item: TrackedItem): Promise<boolean> {
    // The same item can come from two lists or two syncs at once. One of them speaks for both.
    if (this.alerting.has(item.id)) return false;
    this.alerting.add(item.id);
    try {
      const current = this.db.getItemById(item.id);
      return current?.status === "active" ? await this.notifyItem(current) : false;
    } finally {
      this.alerting.delete(item.id);
    }
  }

  /** A shop that refuses must not swallow an alert that was only waiting to be sent. */
  private async sendHeldAlert(item: TrackedItem): Promise<boolean> {
    return this.db.isAlertHeld({ itemId: item.id }) && (await this.evaluateAndNotifyItem(item));
  }

  private async notifyItem(item: TrackedItem): Promise<boolean> {
    const settings = this.db.getSettings();
    const webhookUrl = this.db.getDiscordWebhookUrl();
    const scoreResult = this.db.scoreItem(item).result;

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
      status: isDiscordBusy(res) ? "suppressed" : "failed",
      detail: isDiscordBusy(res) ? HELD_BY_DISCORD : (res.error ?? "Discord webhook failed"),
    });
    return false;
  }

  async refreshSingleItem(itemId: number): Promise<{
    item: TrackedItem | null;
    status: "ok" | "no_price" | "throttled" | "error" | "not_found";
    alertSent: boolean;
    detail?: string;
  }> {
    const existing = this.db.getItemById(itemId);
    if (!existing) {
      return { item: null, status: "not_found", alertSent: false };
    }
    const failed = async (status: "throttled" | "error", detail?: string) => {
      this.db.markItemChecked(existing.id, status);
      const alertSent = await this.sendHeldAlert(existing);
      return { item: this.db.getItemById(existing.id), status, alertSent, detail };
    };
    // A check never changes whether an item is active, archived or purchased.
    const unchanged = {
      marketplace: existing.marketplace,
      region: existing.region,
      externalId: existing.externalId,
      bucket: existing.bucket,
      url: existing.url,
      currency: existing.currency,
      freshnessStatus: "live_check" as const,
      snapshotSource: "live_check" as const,
      reactivate: "never" as const,
    };

    let read: UpsertTrackedItemInput;
    if (existing.marketplace === "amazon") {
      const check = await fetchAmazonProduct(existing.externalId, existing.region, this.fetchImpl);
      if (check.status !== "ok") return failed(check.status, check.detail);
      read = {
        ...unchanged,
        title: check.title ?? existing.title,
        imageUrl: check.imageUrl ?? existing.imageUrl,
        listedPrice: check.listedPrice,
        couponDiscount: check.couponDiscount,
        couponText: check.couponText,
        inStock: check.inStock,
        isPrime: check.isPrime,
      };
    } else {
      const check = await fetchEbayItem(existing.externalId, existing.region, this.fetchImpl);
      if (check.status !== "ok") return failed(check.status, check.detail);
      read = {
        ...unchanged,
        title: check.title ?? existing.title,
        imageUrl: check.imageUrl ?? existing.imageUrl,
        listedPrice: check.listedPrice,
        shippingCost: check.shippingCost,
        inStock: check.inStock,
        listingType: check.listingType,
        auctionEndsAt: check.auctionEndsAt,
        sellerName: check.sellerName,
      };
    }

    // Deleted while the shop was answering.
    if (!this.db.getItemById(existing.id)) return { item: null, status: "not_found", alertSent: false };

    const priced =
      computeEffectivePrice(read.listedPrice, read.couponDiscount, read.shippingCost ?? existing.shippingCost) !== null;
    let updated = this.db.upsertItem(read).item;
    if (!priced) {
      this.db.markItemChecked(existing.id, "no_price");
      return {
        item: this.db.getItemById(existing.id),
        status: "no_price",
        alertSent: false,
        detail: "The page loaded but showed no price. The last known price is kept.",
      };
    }

    updated = await this.bootstrapBaseline(updated);
    const alertSent = await this.evaluateAndNotifyItem(updated);
    return { item: this.db.getItemById(updated.id), status: "ok", alertSent };
  }

  private priceRefreshJob(trigger: JobState["trigger"], delayMs: number): StartedJob {
    return this.jobs.start("price_refresh", trigger, (job) =>
      runPriceCycle(
        {
          db: this.db,
          check: (id) => this.refreshSingleItem(id),
          sendHeldAlert: (item) => this.sendHeldAlert(item),
          stopped: () => this.stopped,
        },
        job,
        delayMs,
      ),
    );
  }

  async runPriceRefreshCycle(delayMs = 850): Promise<{
    checked: number;
    throttled: number;
    alertsSent: number;
  }> {
    const started = this.priceRefreshJob("schedule", delayMs);
    if (started.alreadyRunning) {
      return { checked: 0, throttled: 0, alertsSent: 0 };
    }
    await started.outcome;
    const { done, blocked, alertsSent } = started.job;
    return { checked: done, throttled: blocked, alertsSent };
  }

  private radarScanJob(trigger: JobState["trigger"]): { started: StartedJob; result: RadarScanResult } {
    const result: RadarScanResult = {
      candidatesScanned: 0,
      matchedDeals: 0,
      newDeals: 0,
      alertsSent: 0,
      deals: [],
    };
    const started = this.jobs.start("radar_scan", trigger, (job) => this.scanRadar(job, result), result);
    return { started, result };
  }

  async runRadarScan(): Promise<RadarScanResult> {
    const { started, result } = this.radarScanJob("schedule");
    if (!started.alreadyRunning) await started.outcome;
    return result;
  }

  private async scanRadar(job: JobState, result: RadarScanResult): Promise<void> {
    const settings = this.db.getSettings();
    const enabledRules = this.db.listRadarRules().filter((r) => r.enabled);
    const creds = this.db.getEbayCredentials();
    const enabledHunts = creds ? this.db.listEbayHunts().filter((h) => h.enabled) : [];
    const enabledCompareQueue = creds ? this.db.getCrossMarketSweepQueue(25, 0) : [];
    const feeds = enabledRules.length > 0 ? 2 : 0;

    job.total = feeds + enabledHunts.length + enabledCompareQueue.length;
    if (job.total === 0) {
      job.message = "No radar rules are enabled";
      return;
    }
    const count = (outcome: "ok" | "blocked" | "failed") => {
      job.done += 1;
      if (outcome === "ok") job.updated += 1;
      else if (outcome === "blocked") job.blocked += 1;
      else job.failed += 1;
    };

    if (enabledRules.length > 0) {
      const [rfd, camel] = await Promise.all([
        readRedFlagDealsFeed(settings.defaultCurrency, this.fetchImpl),
        readCamelTopDropsFeed(settings.defaultRegion, this.fetchImpl),
      ]);
      count(rfd.outcome);
      count(camel.outcome);
      await this.matchAndSaveRadarDeals([...rfd.candidates, ...camel.candidates], enabledRules, result);
      job.alertsSent += result.alertsSent;

      const unread = [
        ["RedFlagDeals", rfd.outcome],
        ["CamelCamelCamel", camel.outcome],
      ].filter(([, outcome]) => outcome !== "ok");
      const notes = unread.map(([name, outcome]) =>
        outcome === "blocked" ? `${name} refused the feed` : `${name} could not be read`,
      );
      this.db.recordSyncEvent({
        source: "radar",
        bucket: "deal_radar",
        itemsSeen: result.candidatesScanned,
        itemsAdded: result.newDeals,
        itemsUpdated: result.matchedDeals - result.newDeals,
        itemsArchived: 0,
        alertsSent: result.alertsSent,
        status: unread.length === 0 ? "ok" : unread.length === 2 ? "error" : "partial",
        detail: [
          `Scanned ${result.candidatesScanned} feed items against ${enabledRules.length} active rule(s)`,
          ...notes,
        ].join(". "),
      });
    }

    for (const hunt of enabledHunts) {
      if (this.stopped) break;
      try {
        const research = await this.researchEbayHunt(hunt.id);
        job.alertsSent += research?.alertsSent ?? 0;
        count(research?.error ? (wasRefused(research.error) ? "blocked" : "failed") : "ok");
      } catch (error) {
        console.error(`[vantage] eBay hunt ${hunt.id} failed`, error);
        count("failed");
      }
    }

    for (const entry of enabledCompareQueue) {
      if (this.stopped) break;
      try {
        const scan = await this.scanCrossMarketItem(entry.amazonItemId);
        job.alertsSent += scan?.alertsSent ?? 0;
        count(scan?.error ? (wasRefused(scan.error) ? "blocked" : "failed") : "ok");
      } catch (error) {
        console.error(`[vantage] comparison of item ${entry.amazonItemId} failed`, error);
        count("failed");
      }
    }

    const parts = [`${result.newDeals} new deal${result.newDeals === 1 ? "" : "s"}`];
    if (job.blocked > 0) parts.push(`${job.blocked} of ${job.total} searches refused`);
    if (job.failed > 0) parts.push(`${job.failed} of ${job.total} searches failed`);
    job.message = parts.join(", ");
  }

  private async matchAndSaveRadarDeals(
    candidates: RadarCandidate[],
    rules: RadarRule[],
    result: RadarScanResult,
  ): Promise<void> {
    result.candidatesScanned = candidates.length;
    const matched = matchRadarRules(candidates, rules);
    result.matchedDeals = matched.length;
    const webhookUrl = this.db.getDiscordWebhookUrl();
    const quiet = isWithinQuietHours(this.db.getSettings(), new Date(), this.config.timezone);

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
      result.deals.push(res.deal);
      if (res.isNew) result.newDeals += 1;
      if (!m.rule.notifyDiscord || !webhookUrl) continue;
      const held = !res.isNew && res.deal.status === "new" && this.db.isAlertHeld({ radarDealId: res.deal.id });
      if (!res.isNew && !held) continue;
      if (quiet) {
        if (!held) {
          this.db.recordAlertLog({
            itemId: null,
            radarDealId: res.deal.id,
            channel: "discord",
            title: res.deal.title,
            effectivePrice: res.deal.price,
            currency: res.deal.currency,
            dealScore: res.deal.dealScore,
            triggerReason: `Radar Rule: ${m.rule.name}`,
            status: "suppressed",
            detail: HELD_BY_QUIET_HOURS,
          });
        }
        continue;
      }

      const sendRes = await sendDiscordRadarAlert(webhookUrl, res.deal, m.rule.name, this.fetchImpl);
      if (sendRes.ok) {
        this.db.markRadarDealAlerted(res.deal.id);
        result.alertsSent += 1;
      }
      this.db.recordAlertLog({
        itemId: null,
        radarDealId: res.deal.id,
        channel: "discord",
        title: res.deal.title,
        effectivePrice: res.deal.price,
        currency: res.deal.currency,
        dealScore: res.deal.dealScore,
        triggerReason: `Radar Rule: ${m.rule.name}`,
        status: sendRes.ok ? "sent" : isDiscordBusy(sendRes) ? "suppressed" : "failed",
        detail: sendRes.ok
          ? `Delivered (HTTP ${sendRes.statusCode ?? 204})`
          : isDiscordBusy(sendRes)
            ? HELD_BY_DISCORD
            : (sendRes.error ?? "Discord webhook failed"),
      });
    }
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

    // A steal that was not announced stays unannounced, so the next search after quiet hours sends it.
    const quiet = isWithinQuietHours(this.db.getSettings(), new Date(), this.config.timezone);
    if (saved.hunt.notifyDiscord && webhookUrl && !quiet) {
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
        reactivate: "always",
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
      amazonItem.status === "active" &&
      // The comparison is only as good as the Amazon price in it.
      amazonItem.priceStatus !== "stale" &&
      !isSnoozed(amazonItem) &&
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

      const triggerReason = `${EBAY_DEAL_TRIGGER} (${amazonItem.bucket === "amazon_cart" ? "Amazon Cart" : "Saved for Later"})`;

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

  private comparisonScanJob(
    trigger: JobState["trigger"],
    delayMs: number,
  ): { started: StartedJob; result: ComparisonScanResult } {
    const result: ComparisonScanResult = { mode: "ebay_api", scanned: 0, alertsSent: 0, queueLength: 0 };
    const started = this.jobs.start("comparison_scan", trigger, (job) => this.scanComparisons(job, result, delayMs));
    return { started, result };
  }

  async scanAllCrossMarketItems(delayMs = 350): Promise<ComparisonScanResult> {
    if (!this.db.getEbayCredentials()) {
      const queueLength = this.db.getCrossMarketSweepQueue(100, 0).length;
      return { mode: "extension_research", scanned: 0, alertsSent: 0, queueLength };
    }
    const { started, result } = this.comparisonScanJob("manual", delayMs);
    if (!started.alreadyRunning) await started.outcome;
    return result;
  }

  private async scanComparisons(job: JobState, result: ComparisonScanResult, delayMs: number): Promise<void> {
    const queue = this.db.getCrossMarketSweepQueue(100, 0);
    result.queueLength = queue.length;
    if (!this.db.getEbayCredentials()) {
      result.mode = "extension_research";
      job.message = "No eBay API keys. Compare these items with the browser extension.";
      return;
    }
    job.total = queue.length;
    for (const entry of queue) {
      if (this.stopped) break;
      const res = await this.scanCrossMarketItem(entry.amazonItemId);
      if (res) {
        result.scanned += 1;
        result.alertsSent += res.alertsSent;
      }
      job.done += 1;
      job.alertsSent = result.alertsSent;
      if (res?.error && wasRefused(res.error)) job.blocked += 1;
      else if (!res || res.error) job.failed += 1;
      else job.updated += 1;
      job.message = `${job.updated} of ${job.done} items compared`;
      if (delayMs > 0 && job.done < queue.length) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    job.message = queue.length === 0 ? "No items to compare" : `${job.updated} of ${job.done} items compared`;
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
        reactivate: "always",
      }).item;
    }

    return {
      match: res.match,
      link: res.link,
      trackedItem,
    };
  }
}
