import { createHash, randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  isPlaceholderImageUrl,
  sanitizeImageUrl,
  sanitizeProductTitle,
} from "./collectors/amazon.js";
import type { EvaluatedEbayHuntResult } from "./collectors/ebay-hunts.js";
import {
  computeEffectivePrice,
  computeHistoricalStats,
  roundMoney,
  scoreItemDeal,
} from "./scoring.js";
import type {
  AlertLog,
  AppSettings,
  EbayBuyingFormat,
  EbayConditionFilter,
  EbayHunt,
  EbayHuntListing,
  EbayListingTier,
  FreshnessStatus,
  ItemBucket,
  ItemStatus,
  Marketplace,
  PriceSnapshot,
  RadarDeal,
  RadarRule,
  RegionCode,
  SensitivityPreset,
  SyncEvent,
  TrackedItem,
  VantageConfig,
} from "./types.js";

function nowIso(): string {
  return new Date().toISOString();
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function maskWebhookUrl(url: string | null | undefined): string | null {
  const raw = String(url ?? "").trim();
  if (!raw) return null;
  const match = raw.match(/^(https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/)([A-Za-z0-9_-]+)$/);
  if (!match) {
    return "https://discord.com/api/webhooks/••••••••";
  }
  const token = match[2];
  const suffix = token.length >= 6 ? token.slice(-6) : token;
  return `${match[1]}••••••${suffix}`;
}

function parseJsonArray<T>(raw: unknown, fallback: T[] = []): T[] {
  if (typeof raw !== "string" || !raw) return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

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
}

export class VantageDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;
  private readonly defaultRegion: RegionCode;
  private readonly defaultCurrency: string;
  private readonly envEbayClientId?: string;
  private readonly envEbayClientSecret?: string;

  constructor(
    config: Pick<VantageConfig, "dataDir" | "defaultRegion" | "defaultCurrency"> & {
      ebayClientId?: string;
      ebayClientSecret?: string;
    },
    overridePath?: string,
  ) {
    this.defaultRegion = config.defaultRegion;
    this.defaultCurrency = config.defaultCurrency;
    this.envEbayClientId = config.ebayClientId;
    this.envEbayClientSecret = config.ebayClientSecret;
    this.dbPath = overridePath ?? resolve(config.dataDir, "vantage.sqlite");
    if (this.dbPath !== ":memory:") {
      mkdirSync(dirname(this.dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  close(): void {
    this.db.close();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tracked_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        marketplace TEXT NOT NULL,
        region TEXT NOT NULL,
        external_id TEXT NOT NULL,
        bucket TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        image_url TEXT,
        currency TEXT NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        listed_price REAL,
        coupon_discount REAL NOT NULL DEFAULT 0,
        coupon_text TEXT,
        shipping_cost REAL NOT NULL DEFAULT 0,
        effective_price REAL,
        target_price REAL,
        sensitivity TEXT,
        in_stock INTEGER NOT NULL DEFAULT 1,
        is_prime INTEGER NOT NULL DEFAULT 0,
        seller_name TEXT,
        listing_type TEXT NOT NULL DEFAULT 'fixed',
        auction_ends_at TEXT,
        camel_atl_price REAL,
        camel_avg_90d REAL,
        median_90d REAL,
        lowest_observed REAL,
        highest_observed REAL,
        deal_score INTEGER NOT NULL DEFAULT 0,
        deal_tier TEXT NOT NULL DEFAULT 'unknown',
        score_reasons_json TEXT NOT NULL DEFAULT '[]',
        freshness_status TEXT NOT NULL DEFAULT 'baseline_only',
        last_checked_at TEXT,
        last_synced_at TEXT,
        last_alerted_at TEXT,
        last_alerted_price REAL,
        snoozed_until TEXT,
        dismissed_deal_at TEXT,
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(marketplace, region, external_id)
      );

      CREATE INDEX IF NOT EXISTS idx_tracked_items_bucket_status
        ON tracked_items(bucket, status);
      CREATE INDEX IF NOT EXISTS idx_tracked_items_score
        ON tracked_items(deal_tier, deal_score DESC);

      CREATE TABLE IF NOT EXISTS price_snapshots (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER NOT NULL REFERENCES tracked_items(id) ON DELETE CASCADE,
        listed_price REAL,
        coupon_discount REAL NOT NULL DEFAULT 0,
        shipping_cost REAL NOT NULL DEFAULT 0,
        effective_price REAL,
        in_stock INTEGER NOT NULL DEFAULT 1,
        source TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_price_snapshots_item_time
        ON price_snapshots(item_id, recorded_at DESC);

      CREATE TABLE IF NOT EXISTS radar_rules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        keywords_json TEXT NOT NULL,
        exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
        max_price REAL,
        min_rfd_score INTEGER,
        min_drop_pct REAL,
        sources_json TEXT NOT NULL DEFAULT '["rfd","camel","ebay"]',
        notify_discord INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS radar_deals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        rule_id INTEGER REFERENCES radar_rules(id) ON DELETE SET NULL,
        source TEXT NOT NULL,
        external_key TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        merchant TEXT,
        image_url TEXT,
        price REAL,
        currency TEXT NOT NULL,
        community_score INTEGER,
        drop_pct REAL,
        deal_score INTEGER NOT NULL DEFAULT 0,
        reasons_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'new',
        alerted_at TEXT,
        discovered_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_radar_deals_status
        ON radar_deals(status, discovered_at DESC);

      CREATE TABLE IF NOT EXISTS sync_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        bucket TEXT NOT NULL,
        items_seen INTEGER NOT NULL DEFAULT 0,
        items_added INTEGER NOT NULL DEFAULT 0,
        items_updated INTEGER NOT NULL DEFAULT 0,
        items_archived INTEGER NOT NULL DEFAULT 0,
        alerts_sent INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'ok',
        detail TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS alert_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_id INTEGER REFERENCES tracked_items(id) ON DELETE SET NULL,
        radar_deal_id INTEGER REFERENCES radar_deals(id) ON DELETE SET NULL,
        channel TEXT NOT NULL DEFAULT 'discord',
        title TEXT NOT NULL,
        effective_price REAL,
        currency TEXT NOT NULL,
        deal_score INTEGER,
        trigger_reason TEXT NOT NULL,
        status TEXT NOT NULL,
        detail TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_alert_logs_created
        ON alert_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS ebay_hunts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        query TEXT NOT NULL,
        include_keywords_json TEXT NOT NULL DEFAULT '[]',
        exclude_keywords_json TEXT NOT NULL DEFAULT '[]',
        canada_only INTEGER NOT NULL DEFAULT 1,
        condition_filter TEXT NOT NULL DEFAULT 'any',
        buying_format TEXT NOT NULL DEFAULT 'all',
        target_price REAL,
        notify_discord INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        market_median_cad REAL,
        lowest_landed_cad REAL,
        steal_count INTEGER NOT NULL DEFAULT 0,
        listing_count INTEGER NOT NULL DEFAULT 0,
        verdict TEXT,
        last_researched_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS ebay_hunt_listings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hunt_id INTEGER NOT NULL REFERENCES ebay_hunts(id) ON DELETE CASCADE,
        external_id TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        image_url TEXT,
        condition_label TEXT,
        listing_type TEXT NOT NULL DEFAULT 'fixed',
        listed_price REAL NOT NULL,
        shipping_cost REAL NOT NULL DEFAULT 0,
        landed_price REAL NOT NULL,
        currency TEXT NOT NULL DEFAULT 'CAD',
        pct_below_median REAL,
        deal_score INTEGER NOT NULL DEFAULT 0,
        deal_tier TEXT NOT NULL DEFAULT 'fair',
        reasons_json TEXT NOT NULL DEFAULT '[]',
        is_sold_comp INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        alerted_at TEXT,
        discovered_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(hunt_id, external_id)
      );

      CREATE INDEX IF NOT EXISTS idx_ebay_hunt_listings_hunt_status
        ON ebay_hunt_listings(hunt_id, status, deal_score DESC);
    `);

    this.ensureSettingDefault("default_region", this.defaultRegion);
    this.ensureSettingDefault("default_currency", this.defaultCurrency);
    this.ensureSettingDefault("default_sensitivity", "strict");
    this.ensureSettingDefault("cooldown_hours", "168");
    this.ensureSettingDefault("quiet_hours_enabled", "0");
    this.ensureSettingDefault("quiet_hours_start", "23:00");
    this.ensureSettingDefault("quiet_hours_end", "07:30");

    this.sanitizeExistingTrackedItems();
  }

  private sanitizeExistingTrackedItems(): void {
    // Purge accidental non-product eBay Watchlist action-link captures ("View relisted item" with null price)
    this.db
      .prepare(
        "DELETE FROM tracked_items WHERE bucket = 'ebay_watchlist' AND listed_price IS NULL AND LOWER(title) IN ('view relisted item', 'view similar items', 'sell one like this')",
      )
      .run();

    const rows = this.db
      .prepare("SELECT id, title, image_url, status FROM tracked_items")
      .all() as Array<{ id: number; title: string; image_url: string | null; status: string }>;

    for (const row of rows) {
      const cleanedTitle = sanitizeProductTitle(row.title) || row.title;
      const cleanedImg = sanitizeImageUrl(row.image_url);
      const titleChanged = cleanedTitle !== row.title;
      const imgChanged = cleanedImg !== (row.image_url ?? null);

      if (titleChanged || imgChanged) {
        this.db
          .prepare("UPDATE tracked_items SET title = ?, image_url = ?, updated_at = ? WHERE id = ?")
          .run(cleanedTitle, cleanedImg, nowIso(), row.id);
      }

      if (row.status === "active") {
        this.recalculateItemScore(row.id);
      }
    }
  }

  private ensureSettingDefault(key: string, value: string): void {
    const existing = this.getSettingRaw(key);
    if (existing === null) {
      this.setSettingRaw(key, value);
    }
  }

  getSettingRaw(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? row.value : null;
  }

  setSettingRaw(key: string, value: string): void {
    this.db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, nowIso());
  }

  deleteSettingRaw(key: string): void {
    this.db.prepare("DELETE FROM settings WHERE key = ?").run(key);
  }

  getEbayCredentials(): { clientId: string; clientSecret: string } | null {
    const dbId = this.getSettingRaw("ebay_client_id")?.trim();
    const dbSecret = this.getSettingRaw("ebay_client_secret")?.trim();
    const clientId = dbId || this.envEbayClientId?.trim() || "";
    const clientSecret = dbSecret || this.envEbayClientSecret?.trim() || "";
    if (!clientId || !clientSecret) return null;
    return { clientId, clientSecret };
  }

  getSettings(): AppSettings {
    const region = (this.getSettingRaw("default_region") || this.defaultRegion) as RegionCode;
    const currency = this.getSettingRaw("default_currency") || this.defaultCurrency;
    const sensitivity = (this.getSettingRaw("default_sensitivity") || "strict") as SensitivityPreset;
    const cooldownHours = Number.parseInt(this.getSettingRaw("cooldown_hours") || "168", 10) || 168;
    const quietEnabled = this.getSettingRaw("quiet_hours_enabled") === "1";
    const quietStart = this.getSettingRaw("quiet_hours_start") || "23:00";
    const quietEnd = this.getSettingRaw("quiet_hours_end") || "07:30";
    const webhookUrl = this.getSettingRaw("discord_webhook_url");
    const tokenHash = this.getSettingRaw("api_token_hash");
    const tokenHint = this.getSettingRaw("api_token_hint");

    return {
      defaultRegion: region,
      defaultCurrency: currency,
      defaultSensitivity: sensitivity,
      cooldownHours,
      quietHoursEnabled: quietEnabled,
      quietHoursStart: quietStart,
      quietHoursEnd: quietEnd,
      discordWebhookConfigured: Boolean(webhookUrl),
      discordWebhookMasked: maskWebhookUrl(webhookUrl),
      apiTokenConfigured: Boolean(tokenHash),
      apiTokenHint: tokenHint,
      ebayApiConfigured: Boolean(this.getEbayCredentials()),
    };
  }

  updateSettings(patch: {
    defaultRegion?: RegionCode;
    defaultCurrency?: string;
    defaultSensitivity?: SensitivityPreset;
    cooldownHours?: number;
    quietHoursEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    discordWebhookUrl?: string | null;
    ebayClientId?: string | null;
    ebayClientSecret?: string | null;
  }): AppSettings {
    if (patch.defaultRegion) this.setSettingRaw("default_region", patch.defaultRegion);
    if (patch.defaultCurrency) this.setSettingRaw("default_currency", patch.defaultCurrency.toUpperCase());
    if (patch.defaultSensitivity) this.setSettingRaw("default_sensitivity", patch.defaultSensitivity);
    if (patch.cooldownHours !== undefined && Number.isFinite(patch.cooldownHours)) {
      this.setSettingRaw("cooldown_hours", String(Math.max(1, Math.min(720, Math.round(patch.cooldownHours)))));
    }
    if (patch.quietHoursEnabled !== undefined) {
      this.setSettingRaw("quiet_hours_enabled", patch.quietHoursEnabled ? "1" : "0");
    }
    if (patch.quietHoursStart) this.setSettingRaw("quiet_hours_start", patch.quietHoursStart);
    if (patch.quietHoursEnd) this.setSettingRaw("quiet_hours_end", patch.quietHoursEnd);
    if (patch.discordWebhookUrl !== undefined) {
      const cleaned = patch.discordWebhookUrl ? patch.discordWebhookUrl.trim() : "";
      if (!cleaned) {
        this.deleteSettingRaw("discord_webhook_url");
      } else {
        this.setSettingRaw("discord_webhook_url", cleaned);
      }
    }
    if (patch.ebayClientId !== undefined) {
      const cleaned = patch.ebayClientId ? patch.ebayClientId.trim() : "";
      if (!cleaned) this.deleteSettingRaw("ebay_client_id");
      else this.setSettingRaw("ebay_client_id", cleaned);
    }
    if (patch.ebayClientSecret !== undefined) {
      const cleaned = patch.ebayClientSecret ? patch.ebayClientSecret.trim() : "";
      if (!cleaned) this.deleteSettingRaw("ebay_client_secret");
      else this.setSettingRaw("ebay_client_secret", cleaned);
    }
    return this.getSettings();
  }

  getDiscordWebhookUrl(): string | null {
    return this.getSettingRaw("discord_webhook_url");
  }

  rotateApiToken(): { token: string; hint: string } {
    const token = `vtg_${randomBytes(24).toString("base64url")}`;
    const hint = `••••${token.slice(-4)}`;
    this.setSettingRaw("api_token_hash", hashApiToken(token));
    this.setSettingRaw("api_token_hint", hint);
    return { token, hint };
  }

  verifyApiToken(candidate: string | null | undefined): boolean {
    const storedHash = this.getSettingRaw("api_token_hash");
    if (!storedHash) return false;
    if (!candidate) return false;
    return hashApiToken(candidate.trim()) === storedHash;
  }

  private mapTrackedItem(row: Record<string, unknown>): TrackedItem {
    return {
      id: Number(row.id),
      marketplace: row.marketplace as Marketplace,
      region: row.region as RegionCode,
      externalId: String(row.external_id),
      bucket: row.bucket as ItemBucket,
      url: String(row.url),
      title: String(row.title),
      imageUrl: row.image_url ? String(row.image_url) : null,
      currency: String(row.currency),
      quantity: Number(row.quantity ?? 1),
      listedPrice: row.listed_price === null ? null : Number(row.listed_price),
      couponDiscount: Number(row.coupon_discount ?? 0),
      couponText: row.coupon_text ? String(row.coupon_text) : null,
      shippingCost: Number(row.shipping_cost ?? 0),
      effectivePrice: row.effective_price === null ? null : Number(row.effective_price),
      targetPrice: row.target_price === null ? null : Number(row.target_price),
      sensitivity: row.sensitivity ? (String(row.sensitivity) as SensitivityPreset) : null,
      inStock: Number(row.in_stock ?? 1) === 1,
      isPrime: Number(row.is_prime ?? 0) === 1,
      sellerName: row.seller_name ? String(row.seller_name) : null,
      listingType: (row.listing_type as TrackedItem["listingType"]) || "fixed",
      auctionEndsAt: row.auction_ends_at ? String(row.auction_ends_at) : null,
      camelAtlPrice: row.camel_atl_price === null ? null : Number(row.camel_atl_price),
      camelAvg90d: row.camel_avg_90d === null ? null : Number(row.camel_avg_90d),
      median90d: row.median_90d === null ? null : Number(row.median_90d),
      lowestObserved: row.lowest_observed === null ? null : Number(row.lowest_observed),
      highestObserved: row.highest_observed === null ? null : Number(row.highest_observed),
      dealScore: Number(row.deal_score ?? 0),
      dealTier: (row.deal_tier as TrackedItem["dealTier"]) || "unknown",
      scoreReasons: parseJsonArray<string>(row.score_reasons_json, []),
      freshnessStatus: (row.freshness_status as FreshnessStatus) || "baseline_only",
      lastCheckedAt: row.last_checked_at ? String(row.last_checked_at) : null,
      lastSyncedAt: row.last_synced_at ? String(row.last_synced_at) : null,
      lastAlertedAt: row.last_alerted_at ? String(row.last_alerted_at) : null,
      lastAlertedPrice: row.last_alerted_price === null ? null : Number(row.last_alerted_price),
      snoozedUntil: row.snoozed_until ? String(row.snoozed_until) : null,
      dismissedDealAt: row.dismissed_deal_at ? String(row.dismissed_deal_at) : null,
      status: (row.status as ItemStatus) || "active",
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listItems(filters: {
    bucket?: ItemBucket | "all";
    status?: ItemStatus | "all";
    tier?: TrackedItem["dealTier"] | "all";
    search?: string;
  } = {}): TrackedItem[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];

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
    const rows = this.db
      .prepare(`SELECT * FROM tracked_items ${where} ORDER BY deal_score DESC, updated_at DESC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTrackedItem(r));
  }

  getItemById(id: number): TrackedItem | null {
    const row = this.db.prepare("SELECT * FROM tracked_items WHERE id = ?").get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapTrackedItem(row) : null;
  }

  getItemByExternal(marketplace: Marketplace, region: RegionCode, externalId: string): TrackedItem | null {
    const row = this.db
      .prepare("SELECT * FROM tracked_items WHERE marketplace = ? AND region = ? AND external_id = ?")
      .get(marketplace, region, externalId) as Record<string, unknown> | undefined;
    return row ? this.mapTrackedItem(row) : null;
  }

  listSnapshots(itemId: number, limit = 180): PriceSnapshot[] {
    const rows = this.db
      .prepare("SELECT * FROM price_snapshots WHERE item_id = ? ORDER BY recorded_at ASC LIMIT ?")
      .all(itemId, limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      itemId: Number(row.item_id),
      listedPrice: row.listed_price === null ? null : Number(row.listed_price),
      couponDiscount: Number(row.coupon_discount ?? 0),
      shippingCost: Number(row.shipping_cost ?? 0),
      effectivePrice: row.effective_price === null ? null : Number(row.effective_price),
      inStock: Number(row.in_stock ?? 1) === 1,
      source: row.source as PriceSnapshot["source"],
      recordedAt: String(row.recorded_at),
    }));
  }

  upsertItem(input: UpsertTrackedItemInput): { item: TrackedItem; created: boolean } {
    const now = nowIso();
    const existing = this.getItemByExternal(input.marketplace, input.region, input.externalId);
    const cleanedTitle = sanitizeProductTitle(input.title) || input.title;
    const cleanedImage = sanitizeImageUrl(input.imageUrl);
    const effectivePrice = computeEffectivePrice(
      input.listedPrice,
      input.couponDiscount ?? 0,
      input.shippingCost ?? 0,
    );

    if (!existing) {
      const insert = this.db.prepare(`
        INSERT INTO tracked_items (
          marketplace, region, external_id, bucket, url, title, image_url, currency, quantity,
          listed_price, coupon_discount, coupon_text, shipping_cost, effective_price,
          in_stock, is_prime, seller_name, listing_type, auction_ends_at,
          camel_atl_price, camel_avg_90d, freshness_status,
          last_checked_at, last_synced_at, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
      `);
      const res = insert.run(
        input.marketplace,
        input.region,
        input.externalId,
        input.bucket,
        input.url,
        cleanedTitle,
        cleanedImage,
        input.currency,
        Math.max(1, input.quantity ?? 1),
        input.listedPrice,
        input.couponDiscount ?? 0,
        input.couponText ?? null,
        input.shippingCost ?? 0,
        effectivePrice,
        input.inStock === false ? 0 : 1,
        input.isPrime ? 1 : 0,
        input.sellerName ?? null,
        input.listingType ?? "fixed",
        input.auctionEndsAt ?? null,
        input.camelAtlPrice ?? null,
        input.camelAvg90d ?? null,
        input.freshnessStatus,
        input.snapshotSource === "live_check" ? now : null,
        input.snapshotSource === "extension" ? now : null,
        now,
        now,
      );
      const itemId = Number(res.lastInsertRowid);
      if (effectivePrice !== null || input.inStock === false) {
        this.insertSnapshotIfChanged(itemId, {
          listedPrice: input.listedPrice,
          couponDiscount: input.couponDiscount ?? 0,
          shippingCost: input.shippingCost ?? 0,
          effectivePrice,
          inStock: input.inStock !== false,
          source: input.snapshotSource,
          recordedAt: now,
        });
      }
      const scored = this.recalculateItemScore(itemId);
      return { item: scored!, created: true };
    }

    const nextListed = input.listedPrice ?? existing.listedPrice;
    const nextCoupon = input.couponDiscount ?? (input.listedPrice !== null ? 0 : existing.couponDiscount);
    const nextCouponText = input.couponText !== undefined ? input.couponText : existing.couponText;
    const nextShipping = input.shippingCost ?? existing.shippingCost;
    const nextEffective = computeEffectivePrice(nextListed, nextCoupon, nextShipping);

    // Preserve valid stored image URL unless a fresh non-placeholder image arrives; clear legacy placeholders
    const existingSafeImage =
      existing.imageUrl && !isPlaceholderImageUrl(existing.imageUrl) ? existing.imageUrl : null;
    const nextImageUrl = cleanedImage ?? existingSafeImage;

    // Preserve amazon_cart > amazon_saved priority unless explicitly moved
    const nextBucket =
      existing.bucket === "amazon_cart" && input.bucket === "manual" ? existing.bucket : input.bucket;

    this.db
      .prepare(`
        UPDATE tracked_items SET
          bucket = ?,
          url = ?,
          title = CASE WHEN ? != '' AND ? != 'Unknown Item' THEN ? ELSE title END,
          image_url = ?,
          quantity = ?,
          listed_price = ?,
          coupon_discount = ?,
          coupon_text = ?,
          shipping_cost = ?,
          effective_price = ?,
          in_stock = ?,
          is_prime = ?,
          seller_name = COALESCE(?, seller_name),
          listing_type = ?,
          auction_ends_at = COALESCE(?, auction_ends_at),
          camel_atl_price = COALESCE(?, camel_atl_price),
          camel_avg_90d = COALESCE(?, camel_avg_90d),
          freshness_status = ?,
          last_checked_at = CASE WHEN ? = 'live_check' THEN ? ELSE last_checked_at END,
          last_synced_at = CASE WHEN ? = 'extension' THEN ? ELSE last_synced_at END,
          status = 'active',
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        nextBucket,
        input.url,
        cleanedTitle,
        cleanedTitle,
        cleanedTitle,
        nextImageUrl,
        Math.max(1, input.quantity ?? existing.quantity),
        nextListed,
        nextCoupon,
        nextCouponText,
        nextShipping,
        nextEffective,
        input.inStock === false ? 0 : 1,
        input.isPrime ? 1 : existing.isPrime ? 1 : 0,
        input.sellerName ?? null,
        input.listingType ?? existing.listingType,
        input.auctionEndsAt ?? null,
        input.camelAtlPrice ?? null,
        input.camelAvg90d ?? null,
        input.freshnessStatus,
        input.snapshotSource,
        now,
        input.snapshotSource,
        now,
        now,
        existing.id,
      );

    if (nextEffective !== null || input.inStock === false) {
      this.insertSnapshotIfChanged(existing.id, {
        listedPrice: nextListed,
        couponDiscount: nextCoupon,
        shippingCost: nextShipping,
        effectivePrice: nextEffective,
        inStock: input.inStock !== false,
        source: input.snapshotSource,
        recordedAt: now,
      });
    }

    const updated = this.recalculateItemScore(existing.id)!;
    return { item: updated, created: false };
  }

  private insertSnapshotIfChanged(
    itemId: number,
    snap: {
      listedPrice: number | null;
      couponDiscount: number;
      shippingCost: number;
      effectivePrice: number | null;
      inStock: boolean;
      source: PriceSnapshot["source"];
      recordedAt: string;
    },
  ): void {
    const latest = this.db
      .prepare(
        "SELECT effective_price, listed_price, coupon_discount, shipping_cost, in_stock, recorded_at FROM price_snapshots WHERE item_id = ? ORDER BY recorded_at DESC LIMIT 1",
      )
      .get(itemId) as Record<string, unknown> | undefined;

    if (latest) {
      const samePrice = latest.effective_price === snap.effectivePrice;
      const sameStock = Number(latest.in_stock) === (snap.inStock ? 1 : 0);
      const ageMs = Date.parse(snap.recordedAt) - Date.parse(String(latest.recorded_at));
      if (samePrice && sameStock && Number.isFinite(ageMs) && ageMs < 60 * 60 * 1000) {
        return;
      }
    }

    this.db
      .prepare(`
        INSERT INTO price_snapshots (
          item_id, listed_price, coupon_discount, shipping_cost, effective_price, in_stock, source, recorded_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        itemId,
        snap.listedPrice,
        snap.couponDiscount,
        snap.shippingCost,
        snap.effectivePrice,
        snap.inStock ? 1 : 0,
        snap.source,
        snap.recordedAt,
      );
  }

  recalculateItemScore(itemId: number): TrackedItem | null {
    const item = this.getItemById(itemId);
    if (!item) return null;
    const snapshots = this.listSnapshots(itemId, 500);
    const stats = computeHistoricalStats(snapshots);
    const result = scoreItemDeal({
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

    this.db
      .prepare(`
        UPDATE tracked_items SET
          median_90d = ?,
          lowest_observed = ?,
          highest_observed = ?,
          deal_score = ?,
          deal_tier = ?,
          score_reasons_json = ?,
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        result.effectiveMedian90d,
        stats.lowestObserved,
        stats.highestObserved,
        result.score,
        result.tier,
        JSON.stringify(result.reasons),
        nowIso(),
        itemId,
      );

    return this.getItemById(itemId);
  }

  markItemFreshness(itemId: number, freshnessStatus: FreshnessStatus, checked = true): void {
    const now = nowIso();
    this.db
      .prepare(
        `UPDATE tracked_items SET freshness_status = ?, last_checked_at = CASE WHEN ? THEN ? ELSE last_checked_at END, updated_at = ? WHERE id = ?`,
      )
      .run(freshnessStatus, checked ? 1 : 0, now, now, itemId);
  }

  updateItemBaselines(itemId: number, camelAtlPrice: number | null, camelAvg90d: number | null): TrackedItem | null {
    this.db
      .prepare(
        `UPDATE tracked_items SET
          camel_atl_price = COALESCE(?, camel_atl_price),
          camel_avg_90d = COALESCE(?, camel_avg_90d),
          updated_at = ?
        WHERE id = ?`,
      )
      .run(camelAtlPrice, camelAvg90d, nowIso(), itemId);
    return this.recalculateItemScore(itemId);
  }

  patchItem(
    itemId: number,
    patch: {
      targetPrice?: number | null;
      sensitivity?: SensitivityPreset | null;
      bucket?: ItemBucket;
      status?: ItemStatus;
      snoozedUntil?: string | null;
      dismissedDealAt?: string | null;
    },
  ): TrackedItem | null {
    const existing = this.getItemById(itemId);
    if (!existing) return null;

    this.db
      .prepare(`
        UPDATE tracked_items SET
          target_price = ?,
          sensitivity = ?,
          bucket = ?,
          status = ?,
          snoozed_until = ?,
          dismissed_deal_at = ?,
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.targetPrice !== undefined ? patch.targetPrice : existing.targetPrice,
        patch.sensitivity !== undefined ? patch.sensitivity : existing.sensitivity,
        patch.bucket ?? existing.bucket,
        patch.status ?? existing.status,
        patch.snoozedUntil !== undefined ? patch.snoozedUntil : existing.snoozedUntil,
        patch.dismissedDealAt !== undefined ? patch.dismissedDealAt : existing.dismissedDealAt,
        nowIso(),
        itemId,
      );

    return this.recalculateItemScore(itemId);
  }

  markItemAlerted(itemId: number, effectivePrice: number | null): void {
    const now = nowIso();
    this.db
      .prepare("UPDATE tracked_items SET last_alerted_at = ?, last_alerted_price = ?, updated_at = ? WHERE id = ?")
      .run(now, effectivePrice, now, itemId);
  }

  deleteItem(itemId: number): boolean {
    const res = this.db.prepare("DELETE FROM tracked_items WHERE id = ?").run(itemId);
    return res.changes > 0;
  }

  syncBucketItems(
    marketplace: Marketplace,
    bucket: ItemBucket,
    items: UpsertTrackedItemInput[],
    archiveMissing = true,
  ): { added: number; updated: number; archived: number; syncedItems: TrackedItem[] } {
    let added = 0;
    let updated = 0;
    const seenKeys = new Set<string>();
    const syncedItems: TrackedItem[] = [];

    for (const input of items) {
      seenKeys.add(`${input.region}:${input.externalId}`);
      const res = this.upsertItem(input);
      if (res.created) added += 1;
      else updated += 1;
      syncedItems.push(res.item);
    }

    let archived = 0;
    if (archiveMissing) {
      const existingActive = this.db
        .prepare("SELECT id, region, external_id FROM tracked_items WHERE marketplace = ? AND bucket = ? AND status = 'active'")
        .all(marketplace, bucket) as Array<{ id: number; region: string; external_id: string }>;
      const now = nowIso();
      for (const row of existingActive) {
        if (!seenKeys.has(`${row.region}:${row.external_id}`)) {
          this.db
            .prepare("UPDATE tracked_items SET status = 'archived', updated_at = ? WHERE id = ?")
            .run(now, row.id);
          archived += 1;
        }
      }
    }

    return { added, updated, archived, syncedItems };
  }

  recordSyncEvent(event: Omit<SyncEvent, "id" | "createdAt">): SyncEvent {
    const createdAt = nowIso();
    const res = this.db
      .prepare(`
        INSERT INTO sync_events (source, bucket, items_seen, items_added, items_updated, items_archived, alerts_sent, status, detail, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        event.source,
        event.bucket,
        event.itemsSeen,
        event.itemsAdded,
        event.itemsUpdated,
        event.itemsArchived,
        event.alertsSent,
        event.status,
        event.detail ?? null,
        createdAt,
      );
    return { id: Number(res.lastInsertRowid), createdAt, ...event };
  }

  listSyncEvents(limit = 30): SyncEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM sync_events ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      source: String(row.source),
      bucket: String(row.bucket),
      itemsSeen: Number(row.items_seen),
      itemsAdded: Number(row.items_added),
      itemsUpdated: Number(row.items_updated),
      itemsArchived: Number(row.items_archived),
      alertsSent: Number(row.alerts_sent),
      status: row.status as SyncEvent["status"],
      detail: row.detail ? String(row.detail) : null,
      createdAt: String(row.created_at),
    }));
  }

  recordAlertLog(log: Omit<AlertLog, "id" | "createdAt">): AlertLog {
    const createdAt = nowIso();
    const res = this.db
      .prepare(`
        INSERT INTO alert_logs (item_id, radar_deal_id, channel, title, effective_price, currency, deal_score, trigger_reason, status, detail, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        log.itemId ?? null,
        log.radarDealId ?? null,
        log.channel,
        log.title,
        log.effectivePrice ?? null,
        log.currency,
        log.dealScore ?? null,
        log.triggerReason,
        log.status,
        log.detail ?? null,
        createdAt,
      );
    return { id: Number(res.lastInsertRowid), createdAt, ...log };
  }

  listAlertLogs(limit = 60, status?: AlertLog["status"] | "all"): AlertLog[] {
    const where = status && status !== "all" ? "WHERE status = ?" : "";
    const params: Array<string | number> = status && status !== "all" ? [status, limit] : [limit];
    const rows = this.db
      .prepare(`SELECT * FROM alert_logs ${where} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((row) => ({
      id: Number(row.id),
      itemId: row.item_id === null ? null : Number(row.item_id),
      radarDealId: row.radar_deal_id === null ? null : Number(row.radar_deal_id),
      channel: "discord",
      title: String(row.title),
      effectivePrice: row.effective_price === null ? null : Number(row.effective_price),
      currency: String(row.currency),
      dealScore: row.deal_score === null ? null : Number(row.deal_score),
      triggerReason: String(row.trigger_reason),
      status: row.status as AlertLog["status"],
      detail: row.detail ? String(row.detail) : null,
      createdAt: String(row.created_at),
    }));
  }

  // Radar Rules & Deals
  private mapRadarRule(row: Record<string, unknown>): RadarRule {
    return {
      id: Number(row.id),
      name: String(row.name),
      keywords: parseJsonArray<string>(row.keywords_json, []),
      excludeKeywords: parseJsonArray<string>(row.exclude_keywords_json, []),
      maxPrice: row.max_price === null ? null : Number(row.max_price),
      minRfdScore: row.min_rfd_score === null ? null : Number(row.min_rfd_score),
      minDropPct: row.min_drop_pct === null ? null : Number(row.min_drop_pct),
      sources: parseJsonArray<"rfd" | "camel" | "ebay">(row.sources_json, ["rfd", "camel"]),
      notifyDiscord: Number(row.notify_discord ?? 1) === 1,
      enabled: Number(row.enabled ?? 1) === 1,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  }

  listRadarRules(): RadarRule[] {
    const rows = this.db.prepare("SELECT * FROM radar_rules ORDER BY id DESC").all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapRadarRule(r));
  }

  createRadarRule(input: {
    name: string;
    keywords: string[];
    excludeKeywords?: string[];
    maxPrice?: number | null;
    minRfdScore?: number | null;
    minDropPct?: number | null;
    sources?: Array<"rfd" | "camel" | "ebay">;
    notifyDiscord?: boolean;
    enabled?: boolean;
  }): RadarRule {
    const now = nowIso();
    const res = this.db
      .prepare(`
        INSERT INTO radar_rules (
          name, keywords_json, exclude_keywords_json, max_price, min_rfd_score, min_drop_pct,
          sources_json, notify_discord, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.name.trim(),
        JSON.stringify(input.keywords.map((k) => k.trim()).filter(Boolean)),
        JSON.stringify((input.excludeKeywords ?? []).map((k) => k.trim()).filter(Boolean)),
        input.maxPrice ?? null,
        input.minRfdScore ?? null,
        input.minDropPct ?? null,
        JSON.stringify(input.sources ?? ["rfd", "camel"]),
        input.notifyDiscord === false ? 0 : 1,
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    const row = this.db.prepare("SELECT * FROM radar_rules WHERE id = ?").get(Number(res.lastInsertRowid)) as Record<
      string,
      unknown
    >;
    return this.mapRadarRule(row);
  }

  patchRadarRule(
    ruleId: number,
    patch: Partial<{
      name: string;
      keywords: string[];
      excludeKeywords: string[];
      maxPrice: number | null;
      minRfdScore: number | null;
      minDropPct: number | null;
      sources: Array<"rfd" | "camel" | "ebay">;
      notifyDiscord: boolean;
      enabled: boolean;
    }>,
  ): RadarRule | null {
    const existingRow = this.db.prepare("SELECT * FROM radar_rules WHERE id = ?").get(ruleId) as
      | Record<string, unknown>
      | undefined;
    if (!existingRow) return null;
    const existing = this.mapRadarRule(existingRow);

    this.db
      .prepare(`
        UPDATE radar_rules SET
          name = ?,
          keywords_json = ?,
          exclude_keywords_json = ?,
          max_price = ?,
          min_rfd_score = ?,
          min_drop_pct = ?,
          sources_json = ?,
          notify_discord = ?,
          enabled = ?,
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.name !== undefined ? patch.name.trim() : existing.name,
        JSON.stringify(patch.keywords ?? existing.keywords),
        JSON.stringify(patch.excludeKeywords ?? existing.excludeKeywords),
        patch.maxPrice !== undefined ? patch.maxPrice : existing.maxPrice,
        patch.minRfdScore !== undefined ? patch.minRfdScore : existing.minRfdScore,
        patch.minDropPct !== undefined ? patch.minDropPct : existing.minDropPct,
        JSON.stringify(patch.sources ?? existing.sources),
        patch.notifyDiscord !== undefined ? (patch.notifyDiscord ? 1 : 0) : existing.notifyDiscord ? 1 : 0,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        nowIso(),
        ruleId,
      );
    const updated = this.db.prepare("SELECT * FROM radar_rules WHERE id = ?").get(ruleId) as Record<
      string,
      unknown
    >;
    return this.mapRadarRule(updated);
  }

  deleteRadarRule(ruleId: number): boolean {
    return this.db.prepare("DELETE FROM radar_rules WHERE id = ?").run(ruleId).changes > 0;
  }

  private mapRadarDeal(row: Record<string, unknown>): RadarDeal {
    return {
      id: Number(row.id),
      ruleId: row.rule_id === null ? null : Number(row.rule_id),
      source: row.source as RadarDeal["source"],
      externalKey: String(row.external_key),
      title: String(row.title),
      url: String(row.url),
      merchant: row.merchant ? String(row.merchant) : null,
      imageUrl: row.image_url ? String(row.image_url) : null,
      price: row.price === null ? null : Number(row.price),
      currency: String(row.currency),
      communityScore: row.community_score === null ? null : Number(row.community_score),
      dropPct: row.drop_pct === null ? null : Number(row.drop_pct),
      dealScore: Number(row.deal_score ?? 0),
      reasons: parseJsonArray<string>(row.reasons_json, []),
      status: row.status as RadarDeal["status"],
      alertedAt: row.alerted_at ? String(row.alerted_at) : null,
      discoveredAt: String(row.discovered_at),
    };
  }

  upsertRadarDeal(input: {
    ruleId: number | null;
    source: RadarDeal["source"];
    externalKey: string;
    title: string;
    url: string;
    merchant?: string | null;
    imageUrl?: string | null;
    price?: number | null;
    currency: string;
    communityScore?: number | null;
    dropPct?: number | null;
    dealScore: number;
    reasons: string[];
  }): { deal: RadarDeal; isNew: boolean } {
    const existing = this.db
      .prepare("SELECT * FROM radar_deals WHERE external_key = ?")
      .get(input.externalKey) as Record<string, unknown> | undefined;

    if (existing) {
      this.db
        .prepare(`
          UPDATE radar_deals SET
            rule_id = COALESCE(?, rule_id),
            price = COALESCE(?, price),
            community_score = COALESCE(?, community_score),
            drop_pct = COALESCE(?, drop_pct),
            deal_score = ?,
            reasons_json = ?
          WHERE id = ?
        `)
        .run(
          input.ruleId,
          input.price ?? null,
          input.communityScore ?? null,
          input.dropPct ?? null,
          input.dealScore,
          JSON.stringify(input.reasons),
          Number(existing.id),
        );
      const row = this.db.prepare("SELECT * FROM radar_deals WHERE id = ?").get(Number(existing.id)) as Record<
        string,
        unknown
      >;
      return { deal: this.mapRadarDeal(row), isNew: false };
    }

    const discoveredAt = nowIso();
    const res = this.db
      .prepare(`
        INSERT INTO radar_deals (
          rule_id, source, external_key, title, url, merchant, image_url, price, currency,
          community_score, drop_pct, deal_score, reasons_json, status, discovered_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)
      `)
      .run(
        input.ruleId,
        input.source,
        input.externalKey,
        input.title,
        input.url,
        input.merchant ?? null,
        input.imageUrl ?? null,
        input.price ?? null,
        input.currency,
        input.communityScore ?? null,
        input.dropPct ?? null,
        input.dealScore,
        JSON.stringify(input.reasons),
        discoveredAt,
      );
    const row = this.db.prepare("SELECT * FROM radar_deals WHERE id = ?").get(Number(res.lastInsertRowid)) as Record<
      string,
      unknown
    >;
    return { deal: this.mapRadarDeal(row), isNew: true };
  }

  listRadarDeals(status: RadarDeal["status"] | "all" = "new", limit = 100): RadarDeal[] {
    const where = status === "all" ? "" : "WHERE status = ?";
    const params: Array<string | number> = status === "all" ? [limit] : [status, limit];
    const rows = this.db
      .prepare(`SELECT * FROM radar_deals ${where} ORDER BY deal_score DESC, discovered_at DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapRadarDeal(r));
  }

  patchRadarDealStatus(dealId: number, status: RadarDeal["status"]): RadarDeal | null {
    const res = this.db.prepare("UPDATE radar_deals SET status = ? WHERE id = ?").run(status, dealId);
    if (res.changes === 0) return null;
    const row = this.db.prepare("SELECT * FROM radar_deals WHERE id = ?").get(dealId) as Record<
      string,
      unknown
    >;
    return this.mapRadarDeal(row);
  }

  markRadarDealAlerted(dealId: number): void {
    this.db.prepare("UPDATE radar_deals SET alerted_at = ? WHERE id = ?").run(nowIso(), dealId);
  }

  // eBay Canada Hunts
  private mapEbayHunt(row: Record<string, unknown>): EbayHunt {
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

  private mapEbayHuntListing(row: Record<string, unknown>): EbayHuntListing {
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

  listEbayHunts(): EbayHunt[] {
    const rows = this.db
      .prepare("SELECT * FROM ebay_hunts ORDER BY steal_count DESC, updated_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEbayHunt(r));
  }

  getEbayHuntById(huntId: number): EbayHunt | null {
    const row = this.db.prepare("SELECT * FROM ebay_hunts WHERE id = ?").get(huntId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapEbayHunt(row) : null;
  }

  createEbayHunt(input: {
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
  }): EbayHunt {
    const now = nowIso();
    const query = input.query.trim();
    const name = (input.name && input.name.trim()) || query;
    const includeKeywords = (input.includeKeywords ?? []).map((k) => k.trim()).filter(Boolean);
    const excludeKeywords = (input.excludeKeywords ?? []).map((k) => k.trim()).filter(Boolean);

    const res = this.db
      .prepare(`
        INSERT INTO ebay_hunts (
          name, query, include_keywords_json, exclude_keywords_json,
          canada_only, condition_filter, buying_format, target_price,
          notify_discord, enabled, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        name,
        query,
        JSON.stringify(includeKeywords),
        JSON.stringify(excludeKeywords),
        input.canadaOnly === false ? 0 : 1,
        input.conditionFilter ?? "any",
        input.buyingFormat ?? "all",
        input.targetPrice ?? null,
        input.notifyDiscord === false ? 0 : 1,
        input.enabled === false ? 0 : 1,
        now,
        now,
      );
    return this.getEbayHuntById(Number(res.lastInsertRowid))!;
  }

  patchEbayHunt(
    huntId: number,
    patch: Partial<{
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
    }>,
  ): EbayHunt | null {
    const existing = this.getEbayHuntById(huntId);
    if (!existing) return null;

    this.db
      .prepare(`
        UPDATE ebay_hunts SET
          name = ?,
          query = ?,
          include_keywords_json = ?,
          exclude_keywords_json = ?,
          canada_only = ?,
          condition_filter = ?,
          buying_format = ?,
          target_price = ?,
          notify_discord = ?,
          enabled = ?,
          updated_at = ?
        WHERE id = ?
      `)
      .run(
        patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
        patch.query !== undefined ? patch.query.trim() || existing.query : existing.query,
        JSON.stringify(patch.includeKeywords ?? existing.includeKeywords),
        JSON.stringify(patch.excludeKeywords ?? existing.excludeKeywords),
        patch.canadaOnly !== undefined ? (patch.canadaOnly ? 1 : 0) : existing.canadaOnly ? 1 : 0,
        patch.conditionFilter ?? existing.conditionFilter,
        patch.buyingFormat ?? existing.buyingFormat,
        patch.targetPrice !== undefined ? patch.targetPrice : existing.targetPrice,
        patch.notifyDiscord !== undefined ? (patch.notifyDiscord ? 1 : 0) : existing.notifyDiscord ? 1 : 0,
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        nowIso(),
        huntId,
      );

    return this.getEbayHuntById(huntId);
  }

  deleteEbayHunt(huntId: number): boolean {
    return this.db.prepare("DELETE FROM ebay_hunts WHERE id = ?").run(huntId).changes > 0;
  }

  listEbayHuntListings(huntId: number, status: EbayHuntListing["status"] | "all" = "active"): EbayHuntListing[] {
    const where = status === "all" ? "WHERE hunt_id = ?" : "WHERE hunt_id = ? AND status = ?";
    const params: Array<string | number> = status === "all" ? [huntId] : [huntId, status];
    const rows = this.db
      .prepare(`SELECT * FROM ebay_hunt_listings ${where} ORDER BY deal_score DESC, landed_price ASC`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapEbayHuntListing(r));
  }

  getEbayHuntListingById(listingId: number): EbayHuntListing | null {
    const row = this.db.prepare("SELECT * FROM ebay_hunt_listings WHERE id = ?").get(listingId) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapEbayHuntListing(row) : null;
  }

  upsertEbayHuntResearch(
    huntId: number,
    evaluated: EvaluatedEbayHuntResult,
  ): { hunt: EbayHunt; listings: EbayHuntListing[]; newSteals: EbayHuntListing[] } {
    const now = nowIso();
    const newSteals: EbayHuntListing[] = [];

    for (const item of evaluated.listings) {
      const existing = this.db
        .prepare("SELECT * FROM ebay_hunt_listings WHERE hunt_id = ? AND external_id = ?")
        .get(huntId, item.externalId) as Record<string, unknown> | undefined;

      if (existing) {
        this.db
          .prepare(`
            UPDATE ebay_hunt_listings SET
              title = ?,
              url = ?,
              image_url = COALESCE(?, image_url),
              condition_label = COALESCE(?, condition_label),
              listing_type = ?,
              listed_price = ?,
              shipping_cost = ?,
              landed_price = ?,
              currency = ?,
              pct_below_median = ?,
              deal_score = ?,
              deal_tier = ?,
              reasons_json = ?,
              is_sold_comp = ?,
              updated_at = ?
            WHERE id = ?
          `)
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
            Number(existing.id),
          );
        const mapped = this.getEbayHuntListingById(Number(existing.id))!;
        if (mapped.status === "active" && mapped.dealTier === "steal" && !mapped.alertedAt && !mapped.isSoldComp) {
          newSteals.push(mapped);
        }
      } else {
        const res = this.db
          .prepare(`
            INSERT INTO ebay_hunt_listings (
              hunt_id, external_id, title, url, image_url, condition_label, listing_type,
              listed_price, shipping_cost, landed_price, currency, pct_below_median,
              deal_score, deal_tier, reasons_json, is_sold_comp, status, discovered_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
          `)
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
        const mapped = this.getEbayHuntListingById(Number(res.lastInsertRowid))!;
        if (mapped.dealTier === "steal" && !mapped.isSoldComp) {
          newSteals.push(mapped);
        }
      }
    }

    this.db
      .prepare(`
        UPDATE ebay_hunts SET
          market_median_cad = ?,
          lowest_landed_cad = ?,
          steal_count = ?,
          listing_count = ?,
          verdict = ?,
          last_researched_at = ?,
          updated_at = ?
        WHERE id = ?
      `)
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
      hunt: this.getEbayHuntById(huntId)!,
      listings: this.listEbayHuntListings(huntId, "active"),
      newSteals,
    };
  }

  patchEbayHuntListingStatus(
    listingId: number,
    status: EbayHuntListing["status"],
  ): EbayHuntListing | null {
    const res = this.db
      .prepare("UPDATE ebay_hunt_listings SET status = ?, updated_at = ? WHERE id = ?")
      .run(status, nowIso(), listingId);
    if (res.changes === 0) return null;
    return this.getEbayHuntListingById(listingId);
  }

  markEbayHuntListingAlerted(listingId: number): void {
    this.db
      .prepare("UPDATE ebay_hunt_listings SET alerted_at = ?, updated_at = ? WHERE id = ?")
      .run(nowIso(), nowIso(), listingId);
  }

  getOverview(): {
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
  } {
    const activeItems = this.listItems({ status: "active" });
    const nowMs = Date.now();

    const stealsRightNow = activeItems.filter((item) => {
      if (item.dealTier !== "steal") return false;
      if (item.dismissedDealAt && item.updatedAt <= item.dismissedDealAt) return false;
      if (item.snoozedUntil && Date.parse(item.snoozedUntil) > nowMs) return false;
      return true;
    });

    const notableDrops = activeItems
      .filter((item) => item.dealTier === "steal" || item.dealTier === "strong")
      .slice(0, 8);

    const cartItems = activeItems.filter((i) => i.bucket === "amazon_cart");
    let currentEffectiveTotal = 0;
    let baselineMedianTotal = 0;
    for (const item of cartItems) {
      if (item.effectivePrice !== null) {
        currentEffectiveTotal += item.effectivePrice * item.quantity;
        const baseline = item.median90d ?? item.camelAvg90d ?? item.effectivePrice;
        baselineMedianTotal += baseline * item.quantity;
      }
    }

    const potentialSavings = roundMoney(Math.max(0, baselineMedianTotal - currentEffectiveTotal));

    // Build daily cart value trend over last 14 days from snapshots
    const cartIds = cartItems.map((i) => i.id);
    const cartValueSeries: Array<{ date: string; total: number; itemCount: number }> = [];
    if (cartIds.length > 0) {
      const days: string[] = [];
      for (let d = 13; d >= 0; d--) {
        const dt = new Date(nowMs - d * 86400_000);
        days.push(dt.toISOString().slice(0, 10));
      }
      const snapshotsByItem = new Map<number, PriceSnapshot[]>();
      for (const item of cartItems) {
        snapshotsByItem.set(item.id, this.listSnapshots(item.id, 300));
      }
      for (const day of days) {
        const dayEnd = `${day}T23:59:59.999Z`;
        let total = 0;
        let itemCount = 0;
        for (const item of cartItems) {
          const snaps = snapshotsByItem.get(item.id) ?? [];
          let chosen: number | null = null;
          for (const s of snaps) {
            if (s.recordedAt <= dayEnd && s.effectivePrice !== null) {
              chosen = s.effectivePrice;
            }
          }
          if (chosen === null && day === days[days.length - 1] && item.effectivePrice !== null) {
            chosen = item.effectivePrice;
          }
          if (chosen !== null) {
            total += chosen * item.quantity;
            itemCount += item.quantity;
          }
        }
        if (itemCount > 0) {
          cartValueSeries.push({ date: day, total: roundMoney(total), itemCount });
        }
      }
    }

    const lastSyncRow = this.db
      .prepare("SELECT created_at FROM sync_events WHERE status != 'error' ORDER BY created_at DESC LIMIT 1")
      .get() as { created_at: string } | undefined;

    const alerts24hRow = this.db
      .prepare("SELECT COUNT(*) as cnt FROM alert_logs WHERE status = 'sent' AND created_at >= ?")
      .get(new Date(nowMs - 86400_000).toISOString()) as { cnt: number };

    const radarNewRow = this.db
      .prepare("SELECT COUNT(*) as cnt FROM radar_deals WHERE status = 'new'")
      .get() as { cnt: number };

    const settings = this.getSettings();

    return {
      counts: {
        active: activeItems.length,
        amazonCart: cartItems.length,
        amazonSaved: activeItems.filter((i) => i.bucket === "amazon_saved").length,
        ebayWatchlist: activeItems.filter((i) => i.bucket === "ebay_watchlist").length,
        manual: activeItems.filter((i) => i.bucket === "manual").length,
        steals: stealsRightNow.length,
        strong: activeItems.filter((i) => i.dealTier === "strong").length,
        radarNew: Number(radarNewRow.cnt ?? 0),
      },
      cartTotals: {
        currentEffectiveTotal: roundMoney(currentEffectiveTotal),
        baselineMedianTotal: roundMoney(baselineMedianTotal),
        potentialSavings,
        currency: settings.defaultCurrency,
      },
      stealsRightNow,
      notableDrops,
      cartValueSeries,
      lastSyncAt: lastSyncRow ? lastSyncRow.created_at : null,
      recentAlertsCount: Number(alerts24hRow.cnt ?? 0),
    };
  }
}
