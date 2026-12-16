export type Marketplace = "amazon" | "ebay";
export type RegionCode = "CA" | "US" | "UK" | "DE" | "FR";
export type ItemBucket = "amazon_cart" | "amazon_saved" | "ebay_watchlist" | "manual";
export type SensitivityPreset = "strict" | "strong" | "target_only" | "muted";
export type FreshnessStatus = "extension_sync" | "live_check" | "baseline_only" | "throttled" | "stale";
export type DealTier = "steal" | "strong" | "watch" | "mediocre" | "unknown";
export type ItemStatus = "active" | "archived" | "purchased";

export interface TrackedItem {
  id: number;
  marketplace: Marketplace;
  region: RegionCode;
  externalId: string;
  bucket: ItemBucket;
  url: string;
  title: string;
  imageUrl: string | null;
  currency: string;
  quantity: number;
  listedPrice: number | null;
  couponDiscount: number;
  couponText: string | null;
  shippingCost: number;
  effectivePrice: number | null;
  targetPrice: number | null;
  sensitivity: SensitivityPreset | null;
  inStock: boolean;
  isPrime: boolean;
  sellerName: string | null;
  listingType: "fixed" | "auction" | "unknown";
  auctionEndsAt: string | null;
  camelAtlPrice: number | null;
  camelAvg90d: number | null;
  median90d: number | null;
  lowestObserved: number | null;
  highestObserved: number | null;
  dealScore: number;
  dealTier: DealTier;
  scoreReasons: string[];
  freshnessStatus: FreshnessStatus;
  lastCheckedAt: string | null;
  lastSyncedAt: string | null;
  lastAlertedAt: string | null;
  lastAlertedPrice: number | null;
  snoozedUntil: string | null;
  dismissedDealAt: string | null;
  status: ItemStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PriceSnapshot {
  id: number;
  itemId: number;
  listedPrice: number | null;
  couponDiscount: number;
  shippingCost: number;
  effectivePrice: number | null;
  inStock: boolean;
  source: "extension" | "live_check" | "baseline" | "manual";
  recordedAt: string;
}

export interface RadarRule {
  id: number;
  name: string;
  keywords: string[];
  excludeKeywords: string[];
  maxPrice: number | null;
  minRfdScore: number | null;
  minDropPct: number | null;
  sources: Array<"rfd" | "camel" | "ebay">;
  notifyDiscord: boolean;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface RadarDeal {
  id: number;
  ruleId: number | null;
  source: "rfd" | "camel" | "ebay";
  externalKey: string;
  title: string;
  url: string;
  merchant: string | null;
  imageUrl: string | null;
  price: number | null;
  currency: string;
  communityScore: number | null;
  dropPct: number | null;
  dealScore: number;
  reasons: string[];
  status: "new" | "tracked" | "dismissed";
  alertedAt: string | null;
  discoveredAt: string;
}

export interface SyncEvent {
  id: number;
  source: string;
  bucket: string;
  itemsSeen: number;
  itemsAdded: number;
  itemsUpdated: number;
  itemsArchived: number;
  alertsSent: number;
  status: "ok" | "partial" | "error";
  detail: string | null;
  createdAt: string;
}

export interface AlertLog {
  id: number;
  itemId: number | null;
  radarDealId: number | null;
  channel: "discord";
  title: string;
  effectivePrice: number | null;
  currency: string;
  dealScore: number | null;
  triggerReason: string;
  status: "sent" | "suppressed" | "failed";
  detail: string | null;
  createdAt: string;
}

export interface AppSettings {
  defaultRegion: RegionCode;
  defaultCurrency: string;
  defaultSensitivity: SensitivityPreset;
  cooldownHours: number;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  discordWebhookConfigured: boolean;
  discordWebhookMasked: string | null;
  apiTokenConfigured: boolean;
  apiTokenHint: string | null;
}

export interface OverviewData {
  counts: {
    active: number;
    amazonCart: number;
    amazonSaved: number;
    ebayWatchlist: number;
    manual: number;
    steals: number;
    strong: number;
    radarNew: number;
  };
  cartTotals: {
    currentEffectiveTotal: number;
    baselineMedianTotal: number;
    potentialSavings: number;
    currency: string;
  };
  stealsRightNow: TrackedItem[];
  notableDrops: TrackedItem[];
  cartValueSeries: Array<{ date: string; total: number; itemCount: number }>;
  lastSyncAt: string | null;
  recentAlertsCount: number;
}
