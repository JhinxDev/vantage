export type Marketplace = "amazon" | "ebay";
export type RegionCode = "CA" | "US" | "UK" | "DE" | "FR";
export type ItemBucket = "amazon_cart" | "amazon_saved" | "ebay_watchlist" | "manual";
export type SensitivityPreset = "strict" | "strong" | "target_only" | "muted";
export type FreshnessStatus =
  | "extension_sync"
  | "live_check"
  | "baseline_only"
  | "throttled"
  | "stale";
export type DealTier = "steal" | "strong" | "watch" | "mediocre" | "unknown";
export type ItemStatus = "active" | "archived" | "purchased";
export type EbayConditionFilter = "any" | "new" | "open_box" | "used" | "refurbished";
export type EbayBuyingFormat = "all" | "bin" | "auction";
export type EbayListingTier = "steal" | "strong" | "fair" | "overpriced";
export type CanadianProvinceCode =
  | "AB"
  | "BC"
  | "MB"
  | "NB"
  | "NL"
  | "NS"
  | "NT"
  | "NU"
  | "ON"
  | "PE"
  | "QC"
  | "SK"
  | "YT"
  | "CUSTOM";
export type CrossMarketWinner = "ebay" | "amazon" | "tie" | "pending";
export type CrossMarketMatchTier = "steal" | "strong" | "cheaper" | "amazon_wins";

export interface MarketplaceRegionConfig {
  region: RegionCode;
  currency: string;
  currencySymbol: string;
  amazonDomain: string;
  camelSubdomain: string;
  ebayDomain: string;
}

export interface VantageConfig {
  host: string;
  port: number;
  dataDir: string;
  defaultRegion: RegionCode;
  defaultCurrency: string;
  checkIntervalMinutes: number;
  radarIntervalMinutes: number;
  logLevel: "debug" | "info" | "warn" | "error";
  timezone: string;
  defaultTaxProvince?: CanadianProvinceCode;
  ebayClientId?: string;
  ebayClientSecret?: string;
}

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
  ebayApiConfigured: boolean;
  taxProvince: CanadianProvinceCode;
  customTaxRatePct: number | null;
  effectiveTaxRatePct: number;
  taxLabel: string;
  applyTaxOnEbay: boolean;
  ebayImportFeePct: number;
  amazonNonPrimeShipping: number;
}

export interface TaxProfile {
  province: CanadianProvinceCode;
  ratePct: number;
  label: string;
}

export interface AmazonAllInBreakdown {
  listedPrice: number | null;
  couponDiscount: number;
  subtotal: number | null;
  shipping: number;
  estimatedTax: number;
  taxRatePct: number;
  allInPrice: number | null;
  normalReferenceAllIn: number | null;
}

export interface EbayAllInBreakdown {
  listedPrice: number;
  shipping: number;
  importCharges: number;
  estimatedTax: number;
  taxRatePct: number;
  allInPrice: number;
}

export interface CrossMarketLink {
  id: number;
  amazonItemId: number;
  query: string;
  includeKeywords: string[];
  excludeKeywords: string[];
  canadaOnly: boolean;
  conditionFilter: EbayConditionFilter;
  buyingFormat: EbayBuyingFormat;
  enabled: boolean;
  notifyDiscord: boolean;
  amazonAllInCad: number | null;
  bestEbayAllInCad: number | null;
  ebayMedianAllInCad: number | null;
  normalReferenceAllInCad: number | null;
  winner: CrossMarketWinner;
  savingsCad: number | null;
  savingsPct: number | null;
  bestMatchScore: number;
  bestMatchTier: CrossMarketMatchTier | null;
  matchCount: number;
  verdict: string | null;
  lastComparedAt: string | null;
  lastAlertedAt: string | null;
  lastAlertedPrice: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CrossMarketMatch {
  id: number;
  linkId: number;
  externalId: string;
  title: string;
  url: string;
  imageUrl: string | null;
  conditionLabel: string | null;
  listingType: "fixed" | "auction";
  listedPrice: number;
  shippingCost: number;
  importCharges: number;
  estimatedTax: number;
  allInPrice: number;
  currency: string;
  isCrossBorder: boolean;
  sellerLocation: string | null;
  relevanceScore: number;
  savingsVsAmazonCad: number | null;
  savingsVsAmazonPct: number | null;
  savingsVsNormalCad: number | null;
  savingsVsNormalPct: number | null;
  dealScore: number;
  dealTier: CrossMarketMatchTier;
  reasons: string[];
  status: "active" | "tracked" | "dismissed";
  alertedAt: string | null;
  discoveredAt: string;
  updatedAt: string;
}

export interface CrossMarketComparisonSummary {
  amazonItem: TrackedItem;
  link: CrossMarketLink;
  amazonBreakdown: AmazonAllInBreakdown;
  bestMatch: CrossMarketMatch | null;
  searchUrl: string;
  soldCompsUrl: string;
}

export interface EbayHunt {
  id: number;
  name: string;
  query: string;
  includeKeywords: string[];
  excludeKeywords: string[];
  canadaOnly: boolean;
  conditionFilter: EbayConditionFilter;
  buyingFormat: EbayBuyingFormat;
  targetPrice: number | null;
  notifyDiscord: boolean;
  enabled: boolean;
  marketMedianCad: number | null;
  lowestLandedCad: number | null;
  stealCount: number;
  listingCount: number;
  verdict: string | null;
  lastResearchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface EbayHuntListing {
  id: number;
  huntId: number;
  externalId: string;
  title: string;
  url: string;
  imageUrl: string | null;
  conditionLabel: string | null;
  listingType: "fixed" | "auction";
  listedPrice: number;
  shippingCost: number;
  landedPrice: number;
  currency: string;
  pctBelowMedian: number | null;
  dealScore: number;
  dealTier: EbayListingTier;
  reasons: string[];
  isSoldComp: boolean;
  status: "active" | "tracked" | "dismissed";
  alertedAt: string | null;
  discoveredAt: string;
  updatedAt: string;
}

export interface DealScoreResult {
  score: number;
  tier: DealTier;
  reasons: string[];
  dropBelowMedianPct: number | null;
  atlDeltaPct: number | null;
  isNewAtl: boolean;
  within3PctAtl: boolean;
  targetHit: boolean;
  effectiveAtl: number | null;
  effectiveMedian90d: number | null;
}

export interface AlertDecision {
  shouldSend: boolean;
  status: "sent" | "suppressed";
  reason: string;
  triggerSummary: string;
}
