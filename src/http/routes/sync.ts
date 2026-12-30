import { sanitizeImageUrl, sanitizeProductTitle } from "../../collectors/amazon.js";
import { getRegionConfig, normalizeRegion } from "../../config.js";
import type { UpsertTrackedItemInput } from "../../db.js";
import { parseCouponText } from "../../scoring.js";
import type { RegionCode, TrackedItem } from "../../types.js";
import { VANTAGE_VERSION } from "../../version.js";
import { readJsonObject } from "../body.js";
import {
  hasValidToken,
  jobReply,
  queryLimit,
  requireToken,
  type AppRouter,
} from "../context.js";
import { badRequest } from "../errors.js";
import { rowList, rowText } from "../listings.js";
import { json } from "../respond.js";
import { extensionVersion } from "../security.js";
import {
  optionalBoolean,
  optionalEnum,
  REGIONS,
  scrapedFee,
  scrapedHttpUrl,
  scrapedPrice,
  type Input,
} from "../validate.js";

function bodyRegion(body: Input, fallback: RegionCode): RegionCode {
  if (!body.region) return fallback;
  const upper = String(body.region).trim().toUpperCase();
  return optionalEnum({ region: upper }, "region", REGIONS)!;
}

/** `complete` says which lists the extension saw in full. Null for extensions that do not say. */
function completeLists(body: Input): { cart: boolean; saved: boolean } | null {
  const value = body.complete;
  if (value === undefined || value === null) return null;
  if (typeof value !== "object" || Array.isArray(value)) {
    throw badRequest("complete must be an object with cart and saved");
  }
  const flag = (key: string) => {
    const set = (value as Input)[key];
    if (set !== undefined && typeof set !== "boolean") {
      throw badRequest(`complete.${key} must be true or false`);
    }
    return set === true;
  };
  return { cart: flag("cart"), saved: flag("saved") };
}

function itemTitle(raw: unknown, fallback: string): string {
  return sanitizeProductTitle(rowText(raw) || fallback) || fallback;
}

function currencyCode(raw: unknown, fallback: string): string {
  return typeof raw === "string" && /^[A-Za-z]{3}$/.test(raw) ? raw.toUpperCase() : fallback;
}

function amazonRow(
  raw: Input,
  bucket: "amazon_cart" | "amazon_saved",
  region: RegionCode,
): UpsertTrackedItemInput | null {
  const asin = String(raw.asin ?? raw.externalId ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(asin)) return null;
  const itemRegion = normalizeRegion(rowText(raw.region), region);
  const config = getRegionConfig(itemRegion);
  const listedPrice = scrapedPrice(raw.listedPrice);
  const couponText = rowText(raw.couponText)?.trim() ?? null;
  const couponDiscount =
    typeof raw.couponDiscount === "number" && Number.isFinite(raw.couponDiscount) && raw.couponDiscount >= 0
      ? raw.couponDiscount
      : parseCouponText(couponText, listedPrice);

  return {
    marketplace: "amazon",
    region: itemRegion,
    externalId: asin,
    bucket,
    url: scrapedHttpUrl(raw.url) ?? `https://${config.amazonDomain}/dp/${asin}`,
    title: itemTitle(raw.title, `Amazon Item ${asin}`),
    imageUrl: sanitizeImageUrl(rowText(raw.imageUrl)),
    currency: currencyCode(raw.currency, config.currency),
    quantity:
      typeof raw.quantity === "number" && raw.quantity > 0 ? Math.min(10_000, Math.round(raw.quantity)) : 1,
    listedPrice,
    couponDiscount,
    couponText,
    shippingCost: 0,
    inStock: raw.inStock !== false,
    isPrime: Boolean(raw.isPrime),
    sellerName: rowText(raw.sellerName),
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
  };
}

function ebayRow(raw: Input, region: RegionCode): UpsertTrackedItemInput | null {
  const itemId = String(raw.itemId ?? raw.externalId ?? "").trim();
  if (!/^\d{9,15}$/.test(itemId)) return null;
  const itemRegion = normalizeRegion(rowText(raw.region), region);
  const config = getRegionConfig(itemRegion);
  return {
    marketplace: "ebay",
    region: itemRegion,
    externalId: itemId,
    bucket: "ebay_watchlist",
    url: scrapedHttpUrl(raw.url) ?? `https://${config.ebayDomain}/itm/${itemId}`,
    title: itemTitle(raw.title, `eBay Item ${itemId}`),
    imageUrl: sanitizeImageUrl(rowText(raw.imageUrl)),
    currency: currencyCode(raw.currency, config.currency),
    quantity: 1,
    listedPrice: scrapedPrice(raw.listedPrice),
    couponDiscount: 0,
    shippingCost: scrapedFee(raw.shippingCost),
    inStock: raw.inStock !== false,
    listingType: raw.listingType === "auction" ? "auction" : "fixed",
    auctionEndsAt: rowText(raw.auctionEndsAt),
    sellerName: rowText(raw.sellerName),
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
  };
}

/** The extension waits 20 seconds for its answer. What is not looked up in time is asked at the next sync. */
const HISTORY_TIME_MS = 5_000;

const present = <T>(value: T | null): value is T => value !== null;

export function syncRoutes(router: AppRouter): void {
  router.add(
    "GET",
    "/api/sync/verify",
    (context) => {
      if (!hasValidToken(context)) {
        return json(401, { ok: false, error: "Invalid or missing API token", code: "unauthorized" });
      }
      context.app.db.noteExtensionSeen(extensionVersion(context.req));
      const { defaultRegion } = context.app.db.getSettings();
      return json(200, { ok: true, version: VANTAGE_VERSION, defaultRegion });
    },
    { extension: true },
  );

  router.add(
    "POST",
    "/api/sync/amazon",
    async (context) => {
      requireToken(context);
      const { db, scheduler } = context.app;
      const body = await readJsonObject(context.req);
      const region = bodyRegion(body, db.getSettings().defaultRegion);
      const rawCart = rowList(body, "cart");
      const rawSaved = rowList(body, "savedForLater");
      const complete = completeLists(body);
      const archiveMissing = optionalBoolean(body, "archiveMissing");

      const lists = [
        {
          bucket: "amazon_cart" as const,
          rows: rawCart,
          sync: optionalBoolean(body, "syncCart") ?? true,
          complete: complete?.cart,
        },
        {
          bucket: "amazon_saved" as const,
          rows: rawSaved,
          sync: optionalBoolean(body, "syncSaved") ?? true,
          complete: complete?.saved,
        },
      ];

      let added = 0;
      let updated = 0;
      let archived = 0;
      let alertsSent = 0;
      const touched: TrackedItem[] = [];

      for (const list of lists) {
        if (!list.sync) continue;
        const inputs = list.rows.map((row) => amazonRow(row, list.bucket, region)).filter(present);
        // Only a list known to be whole archives what it lacks. Extensions before 0.6.0 do not say
        // and may send half a page. Rows that are all unreadable say nothing about what left the list.
        const trusted =
          list.complete === undefined
            ? archiveMissing === true && inputs.length > 0
            : archiveMissing !== false && list.complete && (inputs.length > 0 || list.rows.length === 0);
        const result = db.syncBucketItems("amazon", list.bucket, inputs, trusted, {
          confirmedEmpty: list.complete === true && list.rows.length === 0,
          region,
        });
        added += result.added;
        updated += result.updated;
        archived += result.archived;
        touched.push(...result.syncedItems);
      }

      // Ensure parallel eBay Canada links, bootstrap baselines, and evaluate alerts
      const historyUntil = Date.now() + HISTORY_TIME_MS;
      for (const item of touched) {
        db.ensureCrossMarketLink(item.id);
        const withBaseline = Date.now() < historyUntil ? await scheduler.bootstrapBaseline(item) : item;
        if (await scheduler.evaluateAndNotifyItem(withBaseline)) alertsSent += 1;
      }

      const event = db.recordSyncEvent({
        source: "extension",
        bucket: "amazon",
        itemsSeen: rawCart.length + rawSaved.length,
        itemsAdded: added,
        itemsUpdated: updated,
        itemsArchived: archived,
        alertsSent,
        status: "ok",
        detail: `Synced ${rawCart.length} cart + ${rawSaved.length} saved-for-later items`,
      });

      return json(200, { ok: true, event, added, updated, archived, alertsSent });
    },
    { extension: true },
  );

  router.add(
    "POST",
    "/api/sync/ebay",
    async (context) => {
      requireToken(context);
      const { db, scheduler } = context.app;
      const body = await readJsonObject(context.req);
      const region = bodyRegion(body, db.getSettings().defaultRegion);
      const rows = rowList(body, "watchlist");
      const inputs = rows.map((row) => ebayRow(row, region)).filter(present);
      // Only a watchlist seen in full archives what it lacks. Extensions before 0.6.0 claimed that
      // for every page and did not report their version.
      const seenInFull = optionalBoolean(body, "archiveMissing") === true && extensionVersion(context.req) !== null;
      const archive = seenInFull && (inputs.length > 0 || rows.length === 0);

      // eBay keeps one watchlist for all its sites, so it is not limited to one region.
      const result = db.syncBucketItems("ebay", "ebay_watchlist", inputs, archive, {
        confirmedEmpty: rows.length === 0,
      });

      let alertsSent = 0;
      for (const item of result.syncedItems) {
        if (await scheduler.evaluateAndNotifyItem(item)) alertsSent += 1;
      }

      const event = db.recordSyncEvent({
        source: "extension",
        bucket: "ebay_watchlist",
        itemsSeen: inputs.length,
        itemsAdded: result.added,
        itemsUpdated: result.updated,
        itemsArchived: result.archived,
        alertsSent,
        status: "ok",
        detail: `Synced ${inputs.length} eBay watchlist item(s)`,
      });

      return json(200, {
        ok: true,
        event,
        added: result.added,
        updated: result.updated,
        archived: result.archived,
        alertsSent,
      });
    },
    { extension: true },
  );

  router.add("POST", "/api/sync/refresh-all", ({ app, url }) =>
    jobReply(url, app.scheduler.startPriceRefresh("manual")),
  );

  router.add("GET", "/api/sync/events", ({ app, url }) =>
    json(200, { events: app.db.listSyncEvents(queryLimit(url, 40)) }),
  );
}
