import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  sanitizeImageUrl,
  sanitizeProductTitle,
  type FetchLike,
} from "./collectors/amazon.js";
import { isValidDiscordWebhookUrl, sendDiscordTestAlert } from "./collectors/discord.js";
import { buildEbayCompareSearchUrl } from "./collectors/cross-market.js";
import { buildEbayCanadaSearchUrl, type RawEbaySearchListing } from "./collectors/ebay-hunts.js";
import {
  fetchKeepaChartPng,
  normalizeChartTheme,
  normalizeKeepaRange,
} from "./collectors/keepa.js";
import { getRegionConfig, normalizeRegion } from "./config.js";
import type { UpsertTrackedItemInput, VantageDatabase } from "./db.js";
import { createLocalMcpBackend, handleMcpRequest, type JsonRpcRequest } from "./mcp.js";
import type { VantageScheduler } from "./scheduler.js";
import { parseCouponText, parsePriceText } from "./scoring.js";
import type {
  CanadianProvinceCode,
  CrossMarketMatch,
  CrossMarketWinner,
  EbayBuyingFormat,
  EbayConditionFilter,
  EbayHuntListing,
  ItemBucket,
  ItemStatus,
  SensitivityPreset,
  TrackedItem,
  VantageConfig,
} from "./types.js";
import { VANTAGE_REVISION, VANTAGE_VERSION } from "./version.js";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".zip": "application/zip",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readRawJson(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Request body too large");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<Record<string, unknown>> {
  const parsed = await readRawJson(req, maxBytes);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected JSON object");
  }
  return parsed as Record<string, unknown>;
}

function applyExtensionCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = req.headers.origin;
  if (origin && (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://"))) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader("access-control-allow-headers", "authorization, content-type");
    res.setHeader("vary", "Origin");
  }
}

function extractBearerToken(req: IncomingMessage): string | null {
  const auth = req.headers.authorization;
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function parseKeywordList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.map((k) => String(k).trim()).filter(Boolean);
  }
  return String(raw ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter(Boolean);
}

function mapRawEbayListings(rawList: unknown[]): RawEbaySearchListing[] {
  const out: RawEbaySearchListing[] = [];
  for (const entry of rawList) {
    const raw = (entry ?? {}) as Record<string, unknown>;
    const itemId = String(raw.itemId ?? raw.externalId ?? "").trim();
    if (!/^\d{9,15}$/.test(itemId)) continue;
    const listedPrice = parsePriceText(raw.listedPrice as string | number | undefined);
    const shippingCost = parsePriceText(raw.shippingCost as string | number | undefined) ?? 0;
    const importCharges = parsePriceText(raw.importCharges as string | number | undefined) ?? 0;
    out.push({
      itemId,
      title: String(raw.title ?? "").trim(),
      url: typeof raw.url === "string" ? raw.url : undefined,
      imageUrl: typeof raw.imageUrl === "string" ? raw.imageUrl : null,
      conditionLabel: typeof raw.conditionLabel === "string" ? raw.conditionLabel : null,
      listingType: raw.listingType === "auction" ? "auction" : "fixed",
      listedPrice,
      shippingCost,
      importCharges,
      isCrossBorder: typeof raw.isCrossBorder === "boolean" ? raw.isCrossBorder : undefined,
      sellerLocation: typeof raw.sellerLocation === "string" ? raw.sellerLocation : null,
      currency: typeof raw.currency === "string" ? raw.currency : "CAD",
      isSoldComp: Boolean(raw.isSoldComp),
    });
  }
  return out;
}

export interface VantageServerOptions {
  config: VantageConfig;
  db: VantageDatabase;
  scheduler: VantageScheduler;
  fetchImpl?: FetchLike;
  webDistDir?: string;
  extensionZipPath?: string;
}

function resolveProjectRoot(): string {
  let dir = resolve(fileURLToPath(import.meta.url), "..");
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

export function createVantageServer(options: VantageServerOptions): Server {
  const { config, db, scheduler } = options;
  const fetchImpl = options.fetchImpl ?? fetch;
  const rootDir = resolveProjectRoot();
  const webDistDir = resolve(options.webDistDir ?? resolve(rootDir, "dist", "web"));
  const extensionZipPath = resolve(
    options.extensionZipPath ?? resolve(rootDir, "dist", "extension", "vantage-extension.zip"),
  );
  const mcpBackend = createLocalMcpBackend(db, scheduler);
  const startedAt = Date.now();

  return createServer(async (req, res) => {
    applyExtensionCors(req, res);

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host || "localhost"}`);
    const pathname = reqUrl.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    try {
      // Health check
      if (pathname === "/api/health" && (method === "GET" || method === "HEAD")) {
        const body = {
          status: "ok",
          name: "vantage",
          version: VANTAGE_VERSION,
          revision: VANTAGE_REVISION,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          dbOk: true,
          schedulerActive: scheduler.isActive(),
        };
        if (method === "HEAD") {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          res.end();
          return;
        }
        sendJson(res, 200, body);
        return;
      }

      // Overview
      if (pathname === "/api/overview" && method === "GET") {
        sendJson(res, 200, db.getOverview());
        return;
      }

      // Extension zip download
      if (pathname === "/api/extension/download" && method === "GET") {
        if (!existsSync(extensionZipPath)) {
          sendJson(res, 404, { error: "Extension package not built yet. Run npm run build:extension." });
          return;
        }
        const zipBuf = readFileSync(extensionZipPath);
        res.writeHead(200, {
          "content-type": "application/zip",
          "content-disposition": 'attachment; filename="vantage-extension.zip"',
          "content-length": zipBuf.length,
        });
        res.end(zipBuf);
        return;
      }

      // Items collection
      if (pathname === "/api/items" && method === "GET") {
        const bucket = (reqUrl.searchParams.get("bucket") || "all") as ItemBucket | "all";
        const status = (reqUrl.searchParams.get("status") || "active") as ItemStatus | "all";
        const tier = (reqUrl.searchParams.get("tier") || "all") as
          | "all"
          | "steal"
          | "strong"
          | "watch"
          | "mediocre"
          | "unknown";
        const search = reqUrl.searchParams.get("q") || "";
        const items = db.listItems({ bucket, status, tier, search });
        sendJson(res, 200, { items });
        return;
      }

      if (pathname === "/api/items" && method === "POST") {
        // Allow either dashboard usage or Bearer-authenticated extension "Track This Page"
        if (req.headers.origin?.startsWith("chrome-extension://") || req.headers.origin?.startsWith("moz-extension://")) {
          const token = extractBearerToken(req);
          if (!db.verifyApiToken(token)) {
            sendJson(res, 401, { error: "Invalid or missing Vantage API token" });
            return;
          }
        }

        const body = await readJsonBody(req);
        const tracked = await scheduler.trackUrl({
          url: String(body.url ?? ""),
          bucket: (body.bucket ? String(body.bucket) : "manual") as ItemBucket,
          targetPrice: body.targetPrice as string | number | null | undefined,
          title: typeof body.title === "string" ? body.title : null,
          imageUrl: typeof body.imageUrl === "string" ? body.imageUrl : null,
          listedPrice: body.listedPrice as string | number | null | undefined,
          couponText: typeof body.couponText === "string" ? body.couponText : null,
          couponDiscount: typeof body.couponDiscount === "number" ? body.couponDiscount : undefined,
          quantity: typeof body.quantity === "number" ? body.quantity : undefined,
          shippingCost: body.shippingCost as string | number | undefined,
          inStock: body.inStock !== false,
          isPrime: Boolean(body.isPrime),
          listingType:
            body.listingType === "auction" ? "auction" : body.listingType === "fixed" ? "fixed" : undefined,
          auctionEndsAt: typeof body.auctionEndsAt === "string" ? body.auctionEndsAt : null,
        });
        sendJson(res, tracked.created ? 201 : 200, { item: tracked.item });
        return;
      }

      // Single item routes
      const itemMatch = pathname.match(/^\/api\/items\/(\d+)(?:\/(refresh|history-chart))?$/);
      if (itemMatch) {
        const itemId = Number.parseInt(itemMatch[1], 10);
        const subAction = itemMatch[2];

        if (subAction === "history-chart" && method === "GET") {
          const item = db.getItemById(itemId);
          if (!item) {
            sendJson(res, 404, { error: "Item not found" });
            return;
          }
          if (item.marketplace !== "amazon") {
            sendJson(res, 400, { error: "Full-lifetime price graphs are only available for Amazon items" });
            return;
          }
          const range = normalizeKeepaRange(reqUrl.searchParams.get("range"));
          const theme = normalizeChartTheme(reqUrl.searchParams.get("theme"));
          const chart = await fetchKeepaChartPng(item.externalId, item.region, range, theme, fetchImpl);
          if (!chart.ok) {
            sendJson(res, 502, { error: chart.error });
            return;
          }
          res.writeHead(200, {
            "content-type": chart.contentType,
            "content-length": chart.body.length,
            "cache-control": "public, max-age=1200",
          });
          res.end(chart.body);
          return;
        }

        if (subAction === "refresh" && method === "POST") {
          const refreshed = await scheduler.refreshSingleItem(itemId);
          if (refreshed.status === "not_found") {
            sendJson(res, 404, { error: "Item not found" });
            return;
          }
          sendJson(res, 200, refreshed);
          return;
        }

        if (!subAction && method === "GET") {
          const item = db.getItemById(itemId);
          if (!item) {
            sendJson(res, 404, { error: "Item not found" });
            return;
          }
          const snapshots = db.listSnapshots(itemId, 240);
          const alerts = db.listAlertLogs(50, "all").filter((a) => a.itemId === itemId);
          sendJson(res, 200, { item, snapshots, alerts });
          return;
        }

        if (!subAction && method === "PATCH") {
          const body = await readJsonBody(req);
          const patch: Parameters<VantageDatabase["patchItem"]>[1] = {};
          if (body.targetPrice !== undefined) {
            patch.targetPrice =
              body.targetPrice === null || body.targetPrice === ""
                ? null
                : parsePriceText(body.targetPrice as string | number);
          }
          if (body.sensitivity !== undefined) {
            patch.sensitivity = body.sensitivity ? (String(body.sensitivity) as SensitivityPreset) : null;
          }
          if (body.bucket !== undefined) {
            patch.bucket = String(body.bucket) as ItemBucket;
          }
          if (body.status !== undefined) {
            patch.status = String(body.status) as ItemStatus;
          }
          if (body.snoozeDays !== undefined) {
            const days = Number(body.snoozeDays);
            patch.snoozedUntil =
              Number.isFinite(days) && days > 0
                ? new Date(Date.now() + days * 86400_000).toISOString()
                : null;
          } else if (body.snoozedUntil !== undefined) {
            patch.snoozedUntil = body.snoozedUntil ? String(body.snoozedUntil) : null;
          }
          if (body.dismissDeal === true) {
            patch.dismissedDealAt = new Date().toISOString();
          } else if (body.dismissDeal === false) {
            patch.dismissedDealAt = null;
          }

          const updated = db.patchItem(itemId, patch);
          if (!updated) {
            sendJson(res, 404, { error: "Item not found" });
            return;
          }
          sendJson(res, 200, { item: updated });
          return;
        }

        if (!subAction && method === "DELETE") {
          const ok = db.deleteItem(itemId);
          if (!ok) {
            sendJson(res, 404, { error: "Item not found" });
            return;
          }
          sendJson(res, 200, { deleted: true });
          return;
        }
      }

      // Companion Extension Token Verification
      if (pathname === "/api/sync/verify" && method === "GET") {
        const token = extractBearerToken(req);
        if (!db.verifyApiToken(token)) {
          sendJson(res, 401, { ok: false, error: "Invalid or missing API token" });
          return;
        }
        sendJson(res, 200, { ok: true, version: VANTAGE_VERSION });
        return;
      }

      // Companion Extension Sync: Amazon
      if (pathname === "/api/sync/amazon" && method === "POST") {
        const token = extractBearerToken(req);
        if (!db.verifyApiToken(token)) {
          sendJson(res, 401, { error: "Invalid or missing API token. Generate one in Extension & Sync." });
          return;
        }

        const body = await readJsonBody(req);
        const settings = db.getSettings();
        const region = normalizeRegion(body.region as string | undefined, settings.defaultRegion);
        const regionCfg = getRegionConfig(region);
        const rawCart = Array.isArray(body.cart) ? body.cart : [];
        const rawSaved = Array.isArray(body.savedForLater) ? body.savedForLater : [];
        const syncCart = body.syncCart !== false;
        const syncSaved = body.syncSaved !== false;

        const mapAmazonRow = (
          raw: Record<string, unknown>,
          bucket: "amazon_cart" | "amazon_saved",
        ): UpsertTrackedItemInput | null => {
          const asin = String(raw.asin ?? raw.externalId ?? "").trim().toUpperCase();
          if (!/^[A-Z0-9]{10}$/.test(asin)) return null;
          const itemRegion = normalizeRegion((raw.region as string | undefined) ?? region, region);
          const itemCfg = getRegionConfig(itemRegion);
          const listedPrice = parsePriceText(raw.listedPrice as string | number | undefined);
          const couponText = typeof raw.couponText === "string" ? raw.couponText.trim() : null;
          const couponDiscount =
            typeof raw.couponDiscount === "number" && raw.couponDiscount >= 0
              ? raw.couponDiscount
              : parseCouponText(couponText, listedPrice);

          return {
            marketplace: "amazon",
            region: itemRegion,
            externalId: asin,
            bucket,
            url: typeof raw.url === "string" && raw.url.startsWith("http")
              ? raw.url
              : `https://${itemCfg.amazonDomain}/dp/${asin}`,
            title: sanitizeProductTitle(String(raw.title || `Amazon Item ${asin}`)) || `Amazon Item ${asin}`,
            imageUrl: sanitizeImageUrl(typeof raw.imageUrl === "string" ? raw.imageUrl : null),
            currency: typeof raw.currency === "string" ? raw.currency : itemCfg.currency || regionCfg.currency,
            quantity: typeof raw.quantity === "number" && raw.quantity > 0 ? Math.round(raw.quantity) : 1,
            listedPrice,
            couponDiscount,
            couponText,
            shippingCost: 0,
            inStock: raw.inStock !== false,
            isPrime: Boolean(raw.isPrime),
            sellerName: typeof raw.sellerName === "string" ? raw.sellerName : null,
            freshnessStatus: "extension_sync",
            snapshotSource: "extension",
          };
        };

        let added = 0;
        let updated = 0;
        let archived = 0;
        let alertsSent = 0;
        const touchedItems: TrackedItem[] = [];

        if (syncCart) {
          const cartInputs = rawCart
            .map((r) => mapAmazonRow((r ?? {}) as Record<string, unknown>, "amazon_cart"))
            .filter((x): x is UpsertTrackedItemInput => x !== null);
          const resCart = db.syncBucketItems("amazon", "amazon_cart", cartInputs, Boolean(body.archiveMissing ?? true));
          added += resCart.added;
          updated += resCart.updated;
          archived += resCart.archived;
          touchedItems.push(...resCart.syncedItems);
        }

        if (syncSaved) {
          const savedInputs = rawSaved
            .map((r) => mapAmazonRow((r ?? {}) as Record<string, unknown>, "amazon_saved"))
            .filter((x): x is UpsertTrackedItemInput => x !== null);
          const resSaved = db.syncBucketItems("amazon", "amazon_saved", savedInputs, Boolean(body.archiveMissing ?? true));
          added += resSaved.added;
          updated += resSaved.updated;
          archived += resSaved.archived;
          touchedItems.push(...resSaved.syncedItems);
        }

        // Ensure parallel eBay Canada links, bootstrap baselines, and evaluate alerts
        for (const item of touchedItems) {
          db.ensureCrossMarketLink(item.id);
          const withBaseline = await scheduler.bootstrapBaseline(item);
          const sent = await scheduler.evaluateAndNotifyItem(withBaseline);
          if (sent) alertsSent += 1;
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

        sendJson(res, 200, { ok: true, event, added, updated, archived, alertsSent });
        return;
      }

      // Companion Extension Sync: eBay Watchlist
      if (pathname === "/api/sync/ebay" && method === "POST") {
        const token = extractBearerToken(req);
        if (!db.verifyApiToken(token)) {
          sendJson(res, 401, { error: "Invalid or missing API token. Generate one in Extension & Sync." });
          return;
        }

        const body = await readJsonBody(req);
        const settings = db.getSettings();
        const region = normalizeRegion(body.region as string | undefined, settings.defaultRegion);
        const rawItems = Array.isArray(body.watchlist) ? body.watchlist : [];

        const inputs: UpsertTrackedItemInput[] = [];
        for (const rawObj of rawItems) {
          const raw = (rawObj ?? {}) as Record<string, unknown>;
          const itemId = String(raw.itemId ?? raw.externalId ?? "").trim();
          if (!/^\d{9,15}$/.test(itemId)) continue;
          const itemRegion = normalizeRegion((raw.region as string | undefined) ?? region, region);
          const cfg = getRegionConfig(itemRegion);
          const listedPrice = parsePriceText(raw.listedPrice as string | number | undefined);
          const shippingCost = parsePriceText(raw.shippingCost as string | number | undefined) ?? 0;

          inputs.push({
            marketplace: "ebay",
            region: itemRegion,
            externalId: itemId,
            bucket: "ebay_watchlist",
            url: typeof raw.url === "string" && raw.url.startsWith("http")
              ? raw.url
              : `https://${cfg.ebayDomain}/itm/${itemId}`,
            title: sanitizeProductTitle(String(raw.title || `eBay Item ${itemId}`)) || `eBay Item ${itemId}`,
            imageUrl: sanitizeImageUrl(typeof raw.imageUrl === "string" ? raw.imageUrl : null),
            currency: typeof raw.currency === "string" ? raw.currency : cfg.currency,
            quantity: 1,
            listedPrice,
            couponDiscount: 0,
            shippingCost,
            inStock: raw.inStock !== false,
            listingType: raw.listingType === "auction" ? "auction" : "fixed",
            auctionEndsAt: typeof raw.auctionEndsAt === "string" ? raw.auctionEndsAt : null,
            sellerName: typeof raw.sellerName === "string" ? raw.sellerName : null,
            freshnessStatus: "extension_sync",
            snapshotSource: "extension",
          });
        }

        const resSync = db.syncBucketItems(
          "ebay",
          "ebay_watchlist",
          inputs,
          Boolean(body.archiveMissing ?? true),
        );

        let alertsSent = 0;
        for (const item of resSync.syncedItems) {
          if (await scheduler.evaluateAndNotifyItem(item)) alertsSent += 1;
        }

        const event = db.recordSyncEvent({
          source: "extension",
          bucket: "ebay_watchlist",
          itemsSeen: inputs.length,
          itemsAdded: resSync.added,
          itemsUpdated: resSync.updated,
          itemsArchived: resSync.archived,
          alertsSent,
          status: "ok",
          detail: `Synced ${inputs.length} eBay watchlist item(s)`,
        });

        sendJson(res, 200, {
          ok: true,
          event,
          added: resSync.added,
          updated: resSync.updated,
          archived: resSync.archived,
          alertsSent,
        });
        return;
      }

      if (pathname === "/api/sync/refresh-all" && method === "POST") {
        const result = await scheduler.runPriceRefreshCycle(250);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      if (pathname === "/api/sync/events" && method === "GET") {
        sendJson(res, 200, { events: db.listSyncEvents(40) });
        return;
      }

      // Radar Rules
      if (pathname === "/api/radar/rules" && method === "GET") {
        sendJson(res, 200, { rules: db.listRadarRules() });
        return;
      }

      if (pathname === "/api/radar/rules" && method === "POST") {
        const body = await readJsonBody(req);
        const name = String(body.name ?? "").trim();
        const keywords = parseKeywordList(body.keywords);

        if (!name || keywords.length === 0) {
          sendJson(res, 400, { error: "Rule name and at least one keyword are required" });
          return;
        }

        const excludeKeywords = parseKeywordList(body.excludeKeywords);

        const rule = db.createRadarRule({
          name,
          keywords,
          excludeKeywords,
          maxPrice: body.maxPrice !== undefined && body.maxPrice !== null && body.maxPrice !== ""
            ? parsePriceText(body.maxPrice as string | number)
            : null,
          minRfdScore: body.minRfdScore !== undefined && body.minRfdScore !== null && body.minRfdScore !== ""
            ? Number(body.minRfdScore)
            : null,
          minDropPct: body.minDropPct !== undefined && body.minDropPct !== null && body.minDropPct !== ""
            ? Number(body.minDropPct)
            : null,
          sources: Array.isArray(body.sources)
            ? (body.sources.filter((s) => s === "rfd" || s === "camel" || s === "ebay") as Array<
                "rfd" | "camel" | "ebay"
              >)
            : ["rfd", "camel"],
          notifyDiscord: body.notifyDiscord !== false,
          enabled: body.enabled !== false,
        });
        sendJson(res, 201, { rule });
        return;
      }

      const ruleMatch = pathname.match(/^\/api\/radar\/rules\/(\d+)$/);
      if (ruleMatch) {
        const ruleId = Number.parseInt(ruleMatch[1], 10);
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const updated = db.patchRadarRule(ruleId, body as Parameters<VantageDatabase["patchRadarRule"]>[1]);
          if (!updated) {
            sendJson(res, 404, { error: "Radar rule not found" });
            return;
          }
          sendJson(res, 200, { rule: updated });
          return;
        }
        if (method === "DELETE") {
          const ok = db.deleteRadarRule(ruleId);
          if (!ok) {
            sendJson(res, 404, { error: "Radar rule not found" });
            return;
          }
          sendJson(res, 200, { deleted: true });
          return;
        }
      }

      // Radar Deals
      if (pathname === "/api/radar/deals" && method === "GET") {
        const status = (reqUrl.searchParams.get("status") || "new") as "new" | "tracked" | "dismissed" | "all";
        sendJson(res, 200, { deals: db.listRadarDeals(status, 120) });
        return;
      }

      if (pathname === "/api/radar/scan" && method === "POST") {
        const scanRes = await scheduler.runRadarScan();
        sendJson(res, 200, { ok: true, ...scanRes });
        return;
      }

      const dealMatch = pathname.match(/^\/api\/radar\/deals\/(\d+)$/);
      if (dealMatch && method === "PATCH") {
        const dealId = Number.parseInt(dealMatch[1], 10);
        const body = await readJsonBody(req);
        const nextStatus = String(body.status ?? "");
        if (nextStatus !== "tracked" && nextStatus !== "dismissed" && nextStatus !== "new") {
          sendJson(res, 400, { error: "Invalid deal status" });
          return;
        }
        const triage = scheduler.triageRadarDeal(dealId, nextStatus);
        if (!triage) {
          sendJson(res, 404, { error: "Radar deal not found" });
          return;
        }
        sendJson(res, 200, triage);
        return;
      }

      // eBay Canada Hunts
      if (pathname === "/api/hunts/ebay" && method === "GET") {
        const hunts = db.listEbayHunts().map((h) => ({
          ...h,
          searchUrl: buildEbayCanadaSearchUrl(h),
          soldCompsUrl: buildEbayCanadaSearchUrl(h, { soldComps: true }),
        }));
        sendJson(res, 200, { hunts, ebayApiConfigured: Boolean(db.getEbayCredentials()) });
        return;
      }

      if (pathname === "/api/hunts/ebay" && method === "POST") {
        const body = await readJsonBody(req);
        const query = String(body.query ?? "").trim();
        if (!query) {
          sendJson(res, 400, { error: "Product query is required" });
          return;
        }
        const hunt = db.createEbayHunt({
          name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : query,
          query,
          includeKeywords: parseKeywordList(body.includeKeywords),
          excludeKeywords: parseKeywordList(body.excludeKeywords),
          canadaOnly: body.canadaOnly !== false,
          conditionFilter: (typeof body.conditionFilter === "string"
            ? body.conditionFilter
            : "any") as EbayConditionFilter,
          buyingFormat: (typeof body.buyingFormat === "string"
            ? body.buyingFormat
            : "all") as EbayBuyingFormat,
          targetPrice:
            body.targetPrice !== undefined && body.targetPrice !== null && body.targetPrice !== ""
              ? parsePriceText(body.targetPrice as string | number)
              : null,
          notifyDiscord: body.notifyDiscord !== false,
          enabled: body.enabled !== false,
        });
        const research = await scheduler.researchEbayHunt(hunt.id);
        sendJson(res, 201, {
          hunt: research?.hunt ?? hunt,
          listings: research?.listings ?? [],
          mode: research?.mode ?? "extension_research",
          searchUrl: buildEbayCanadaSearchUrl(hunt),
          soldCompsUrl: buildEbayCanadaSearchUrl(hunt, { soldComps: true }),
        });
        return;
      }

      if (pathname === "/api/hunts/ebay/ingest-by-query" && method === "POST") {
        const token = extractBearerToken(req);
        if (!db.verifyApiToken(token)) {
          sendJson(res, 401, { error: "Invalid or missing API token. Generate one in Extension & Sync." });
          return;
        }
        const body = await readJsonBody(req);
        const query = String(body.query ?? "").trim();
        const rawListings = Array.isArray(body.listings) ? mapRawEbayListings(body.listings) : [];
        if (!query && rawListings.length === 0) {
          sendJson(res, 400, { error: "Search query or listings required" });
          return;
        }
        const hunts = db.listEbayHunts();
        const lowerQuery = query.toLowerCase();
        let target = hunts.find((h) => h.query.toLowerCase() === lowerQuery) ??
          hunts.find((h) => lowerQuery && lowerQuery.includes(h.query.toLowerCase()));
        if (!target) {
          target = db.createEbayHunt({
            name: query || "eBay Canada Search",
            query: query || "eBay Canada Search",
            canadaOnly: true,
          });
        }
        const result = await scheduler.ingestEbayHuntListings(target.id, rawListings, "extension");
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      const huntListingMatch = pathname.match(/^\/api\/hunts\/ebay\/listings\/(\d+)$/);
      if (huntListingMatch && method === "PATCH") {
        const listingId = Number.parseInt(huntListingMatch[1], 10);
        const body = await readJsonBody(req);
        const nextStatus = String(body.status ?? "") as EbayHuntListing["status"];
        if (nextStatus !== "active" && nextStatus !== "tracked" && nextStatus !== "dismissed") {
          sendJson(res, 400, { error: "Invalid listing status" });
          return;
        }
        const resTriage = scheduler.triageEbayHuntListing(listingId, nextStatus);
        if (!resTriage) {
          sendJson(res, 404, { error: "Hunt listing not found" });
          return;
        }
        sendJson(res, 200, resTriage);
        return;
      }

      const huntMatch = pathname.match(/^\/api\/hunts\/ebay\/(\d+)(?:\/(research|ingest))?$/);
      if (huntMatch) {
        const huntId = Number.parseInt(huntMatch[1], 10);
        const sub = huntMatch[2];

        if (sub === "research" && method === "POST") {
          const research = await scheduler.researchEbayHunt(huntId);
          if (!research) {
            sendJson(res, 404, { error: "eBay Hunt not found" });
            return;
          }
          sendJson(res, 200, { ok: true, ...research });
          return;
        }

        if (sub === "ingest" && method === "POST") {
          const token = extractBearerToken(req);
          if (!db.verifyApiToken(token)) {
            sendJson(res, 401, { error: "Invalid or missing API token. Generate one in Extension & Sync." });
            return;
          }
          const body = await readJsonBody(req);
          const rawListings = Array.isArray(body.listings) ? mapRawEbayListings(body.listings) : [];
          const result = await scheduler.ingestEbayHuntListings(huntId, rawListings, "extension");
          if (!result) {
            sendJson(res, 404, { error: "eBay Hunt not found" });
            return;
          }
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (!sub && method === "GET") {
          const hunt = db.getEbayHuntById(huntId);
          if (!hunt) {
            sendJson(res, 404, { error: "eBay Hunt not found" });
            return;
          }
          sendJson(res, 200, {
            hunt,
            listings: db.listEbayHuntListings(huntId, "active"),
            searchUrl: buildEbayCanadaSearchUrl(hunt),
            soldCompsUrl: buildEbayCanadaSearchUrl(hunt, { soldComps: true }),
          });
          return;
        }

        if (!sub && method === "PATCH") {
          const body = await readJsonBody(req);
          const updated = db.patchEbayHunt(huntId, {
            name: typeof body.name === "string" ? body.name : undefined,
            query: typeof body.query === "string" ? body.query : undefined,
            includeKeywords:
              body.includeKeywords !== undefined ? parseKeywordList(body.includeKeywords) : undefined,
            excludeKeywords:
              body.excludeKeywords !== undefined ? parseKeywordList(body.excludeKeywords) : undefined,
            canadaOnly: body.canadaOnly !== undefined ? Boolean(body.canadaOnly) : undefined,
            conditionFilter:
              typeof body.conditionFilter === "string"
                ? (body.conditionFilter as EbayConditionFilter)
                : undefined,
            buyingFormat:
              typeof body.buyingFormat === "string"
                ? (body.buyingFormat as EbayBuyingFormat)
                : undefined,
            targetPrice:
              body.targetPrice !== undefined
                ? body.targetPrice === null || body.targetPrice === ""
                  ? null
                  : parsePriceText(body.targetPrice as string | number)
                : undefined,
            notifyDiscord:
              body.notifyDiscord !== undefined ? Boolean(body.notifyDiscord) : undefined,
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
          });
          if (!updated) {
            sendJson(res, 404, { error: "eBay Hunt not found" });
            return;
          }
          sendJson(res, 200, {
            hunt: updated,
            searchUrl: buildEbayCanadaSearchUrl(updated),
            soldCompsUrl: buildEbayCanadaSearchUrl(updated, { soldComps: true }),
          });
          return;
        }

        if (!sub && method === "DELETE") {
          const deleted = db.deleteEbayHunt(huntId);
          if (!deleted) {
            sendJson(res, 404, { error: "eBay Hunt not found" });
            return;
          }
          sendJson(res, 200, { deleted: true });
          return;
        }
      }

      // Parallel Amazon vs eBay Canada Comparison
      if (pathname === "/api/compare" && method === "GET") {
        const bucket = (reqUrl.searchParams.get("bucket") || "all") as
          | "all"
          | "amazon_cart"
          | "amazon_saved";
        const winner = (reqUrl.searchParams.get("winner") || "all") as "all" | CrossMarketWinner;
        const dealsOnly = reqUrl.searchParams.get("dealsOnly") === "true" || reqUrl.searchParams.get("dealsOnly") === "1";
        const search = reqUrl.searchParams.get("q") || "";
        const comparisons = db.listCrossMarketComparisons({ bucket, winner, dealsOnly, search });
        const settings = db.getSettings();
        sendJson(res, 200, {
          comparisons,
          ebayApiConfigured: settings.ebayApiConfigured,
          taxSettings: {
            taxProvince: settings.taxProvince,
            customTaxRatePct: settings.customTaxRatePct,
            effectiveTaxRatePct: settings.effectiveTaxRatePct,
            taxLabel: settings.taxLabel,
            applyTaxOnEbay: settings.applyTaxOnEbay,
            ebayImportFeePct: settings.ebayImportFeePct,
            amazonNonPrimeShipping: settings.amazonNonPrimeShipping,
          },
        });
        return;
      }

      if (pathname === "/api/compare/queue" && method === "GET") {
        if (req.headers.origin?.startsWith("chrome-extension://") || req.headers.origin?.startsWith("moz-extension://")) {
          const token = extractBearerToken(req);
          if (!db.verifyApiToken(token)) {
            sendJson(res, 401, { error: "Invalid or missing API token. Generate one in Extension & Sync." });
            return;
          }
        }
        const limit = Math.max(1, Math.min(100, Number.parseInt(reqUrl.searchParams.get("limit") || "50", 10) || 50));
        const staleMinutes = Math.max(0, Number.parseInt(reqUrl.searchParams.get("staleMinutes") || "0", 10) || 0);
        const queue = db.getCrossMarketSweepQueue(limit, staleMinutes);
        sendJson(res, 200, { queue, ebayApiConfigured: Boolean(db.getEbayCredentials()) });
        return;
      }

      if (pathname === "/api/compare/scan-all" && method === "POST") {
        const result = await scheduler.scanAllCrossMarketItems(350);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }

      const compareMatchPatch = pathname.match(/^\/api\/compare\/matches\/(\d+)$/);
      if (compareMatchPatch && method === "PATCH") {
        const matchId = Number.parseInt(compareMatchPatch[1], 10);
        const body = await readJsonBody(req);
        const nextStatus = String(body.status ?? "") as CrossMarketMatch["status"];
        if (nextStatus !== "active" && nextStatus !== "tracked" && nextStatus !== "dismissed") {
          sendJson(res, 400, { error: "Invalid match status" });
          return;
        }
        const resTriage = scheduler.triageCrossMarketMatch(matchId, nextStatus);
        if (!resTriage) {
          sendJson(res, 404, { error: "Comparison match not found" });
          return;
        }
        sendJson(res, 200, resTriage);
        return;
      }

      const compareItemMatch = pathname.match(/^\/api\/compare\/(\d+)(?:\/(scan|ingest))?$/);
      if (compareItemMatch) {
        const amazonItemId = Number.parseInt(compareItemMatch[1], 10);
        const sub = compareItemMatch[2];

        if (sub === "scan" && method === "POST") {
          const result = await scheduler.scanCrossMarketItem(amazonItemId);
          if (!result) {
            sendJson(res, 404, { error: "Amazon item not found" });
            return;
          }
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (sub === "ingest" && method === "POST") {
          const token = extractBearerToken(req);
          if (!db.verifyApiToken(token)) {
            sendJson(res, 401, { error: "Invalid or missing API token. Generate one in Extension & Sync." });
            return;
          }
          const body = await readJsonBody(req);
          const rawListings = Array.isArray(body.listings) ? mapRawEbayListings(body.listings) : [];
          const result = await scheduler.ingestCrossMarketListings(amazonItemId, rawListings, "extension");
          if (!result) {
            sendJson(res, 404, { error: "Amazon item not found" });
            return;
          }
          sendJson(res, 200, { ok: true, ...result });
          return;
        }

        if (!sub && method === "GET") {
          const detail = db.getCrossMarketComparison(amazonItemId);
          if (!detail) {
            sendJson(res, 404, { error: "Amazon item not found" });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }

        if (!sub && method === "PATCH") {
          const body = await readJsonBody(req);
          const updated = db.patchCrossMarketLink(amazonItemId, {
            query: typeof body.query === "string" ? body.query : undefined,
            includeKeywords:
              body.includeKeywords !== undefined ? parseKeywordList(body.includeKeywords) : undefined,
            excludeKeywords:
              body.excludeKeywords !== undefined ? parseKeywordList(body.excludeKeywords) : undefined,
            canadaOnly: body.canadaOnly !== undefined ? Boolean(body.canadaOnly) : undefined,
            conditionFilter:
              typeof body.conditionFilter === "string"
                ? (body.conditionFilter as EbayConditionFilter)
                : undefined,
            buyingFormat:
              typeof body.buyingFormat === "string"
                ? (body.buyingFormat as EbayBuyingFormat)
                : undefined,
            enabled: body.enabled !== undefined ? Boolean(body.enabled) : undefined,
            notifyDiscord:
              body.notifyDiscord !== undefined ? Boolean(body.notifyDiscord) : undefined,
            resetQuery: Boolean(body.resetQuery),
          });
          if (!updated) {
            sendJson(res, 404, { error: "Amazon item not found" });
            return;
          }
          const detail = db.getCrossMarketComparison(amazonItemId);
          sendJson(res, 200, {
            link: updated,
            searchUrl: buildEbayCompareSearchUrl(amazonItemId, updated),
            soldCompsUrl: buildEbayCompareSearchUrl(amazonItemId, updated, { soldComps: true }),
            comparison: detail,
          });
          return;
        }
      }

      // Alerts & Discord
      if (pathname === "/api/alerts" && method === "GET") {
        const status = (reqUrl.searchParams.get("status") || "all") as "all" | "sent" | "suppressed" | "failed";
        sendJson(res, 200, { alerts: db.listAlertLogs(100, status) });
        return;
      }

      if (pathname === "/api/alerts/test" && method === "POST") {
        const body = await readJsonBody(req).catch(() => ({}) as Record<string, unknown>);
        const candidateUrl =
          typeof body.webhookUrl === "string" && body.webhookUrl.trim()
            ? body.webhookUrl.trim()
            : db.getDiscordWebhookUrl();
        if (!candidateUrl) {
          sendJson(res, 400, { error: "Save or enter a Discord webhook URL first" });
          return;
        }
        if (!isValidDiscordWebhookUrl(candidateUrl)) {
          sendJson(res, 400, { error: "Webhook URL must start with https://discord.com/api/webhooks/..." });
          return;
        }
        const testRes = await sendDiscordTestAlert(candidateUrl, fetchImpl);
        if (!testRes.ok) {
          sendJson(res, 502, { error: testRes.error ?? "Failed to deliver Discord test alert" });
          return;
        }
        db.recordAlertLog({
          itemId: null,
          radarDealId: null,
          channel: "discord",
          title: "Discord Test Alert",
          effectivePrice: null,
          currency: db.getSettings().defaultCurrency,
          dealScore: null,
          triggerReason: "Manual webhook test",
          status: "sent",
          detail: `Delivered (HTTP ${testRes.statusCode ?? 204})`,
        });
        sendJson(res, 200, { ok: true });
        return;
      }

      // Settings & API Token
      if (pathname === "/api/settings" && method === "GET") {
        sendJson(res, 200, { settings: db.getSettings() });
        return;
      }

      if (pathname === "/api/settings" && method === "PUT") {
        const body = await readJsonBody(req);
        if (body.discordWebhookUrl !== undefined && body.discordWebhookUrl !== null && body.discordWebhookUrl !== "") {
          if (!isValidDiscordWebhookUrl(String(body.discordWebhookUrl))) {
            sendJson(res, 400, { error: "Discord webhook URL must match https://discord.com/api/webhooks/<id>/<token>" });
            return;
          }
        }

        const updated = db.updateSettings({
          defaultRegion: body.defaultRegion ? normalizeRegion(String(body.defaultRegion)) : undefined,
          defaultCurrency: typeof body.defaultCurrency === "string" ? body.defaultCurrency : undefined,
          defaultSensitivity:
            typeof body.defaultSensitivity === "string"
              ? (body.defaultSensitivity as SensitivityPreset)
              : undefined,
          cooldownHours: body.cooldownHours !== undefined ? Number(body.cooldownHours) : undefined,
          quietHoursEnabled:
            body.quietHoursEnabled !== undefined ? Boolean(body.quietHoursEnabled) : undefined,
          quietHoursStart: typeof body.quietHoursStart === "string" ? body.quietHoursStart : undefined,
          quietHoursEnd: typeof body.quietHoursEnd === "string" ? body.quietHoursEnd : undefined,
          discordWebhookUrl:
            body.discordWebhookUrl !== undefined
              ? (body.discordWebhookUrl as string | null)
              : undefined,
          ebayClientId:
            body.ebayClientId !== undefined ? (body.ebayClientId as string | null) : undefined,
          ebayClientSecret:
            body.ebayClientSecret !== undefined
              ? (body.ebayClientSecret as string | null)
              : undefined,
          taxProvince:
            typeof body.taxProvince === "string"
              ? (body.taxProvince.toUpperCase() as CanadianProvinceCode)
              : undefined,
          customTaxRatePct:
            body.customTaxRatePct !== undefined
              ? body.customTaxRatePct === null || body.customTaxRatePct === ""
                ? null
                : Number(body.customTaxRatePct)
              : undefined,
          applyTaxOnEbay:
            body.applyTaxOnEbay !== undefined ? Boolean(body.applyTaxOnEbay) : undefined,
          ebayImportFeePct:
            body.ebayImportFeePct !== undefined ? Number(body.ebayImportFeePct) : undefined,
          amazonNonPrimeShipping:
            body.amazonNonPrimeShipping !== undefined
              ? Number(body.amazonNonPrimeShipping)
              : undefined,
        });
        sendJson(res, 200, { settings: updated });
        return;
      }

      if (pathname === "/api/settings/token" && method === "POST") {
        const rotated = db.rotateApiToken();
        sendJson(res, 200, {
          token: rotated.token,
          hint: rotated.hint,
          settings: db.getSettings(),
        });
        return;
      }

      // Streamable HTTP MCP Endpoint
      if (pathname === "/mcp") {
        if (process.env.VANTAGE_MCP_REQUIRE_AUTH === "true") {
          const token = extractBearerToken(req);
          if (!db.verifyApiToken(token)) {
            sendJson(res, 401, { error: "Invalid or missing Bearer API token" });
            return;
          }
        }

        if (method === "DELETE") {
          res.writeHead(204);
          res.end();
          return;
        }

        if (method === "GET") {
          sendJson(res, 405, {
            error: "Use POST /mcp with JSON-RPC 2.0 payloads for Streamable HTTP MCP.",
          });
          return;
        }

        if (method === "POST") {
          let payload: unknown;
          try {
            payload = await readRawJson(req);
          } catch (error) {
            sendJson(res, 400, {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32700, message: error instanceof Error ? error.message : String(error) },
            });
            return;
          }

          if (Array.isArray(payload)) {
            const replies: unknown[] = [];
            for (const entry of payload) {
              const reply = await handleMcpRequest(mcpBackend, entry as JsonRpcRequest);
              if (reply !== null) replies.push(reply);
            }
            if (replies.length === 0) {
              res.writeHead(202);
              res.end();
              return;
            }
            sendJson(res, 200, replies);
            return;
          }

          const reply = await handleMcpRequest(mcpBackend, payload as JsonRpcRequest);
          if (reply === null) {
            res.writeHead(202);
            res.end();
            return;
          }
          sendJson(res, 200, reply);
          return;
        }
      }

      // Unknown API route
      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "API route not found" });
        return;
      }

      // Static frontend SPA
      if (existsSync(webDistDir)) {
        const safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const candidate = resolve(webDistDir, safeRel);
        if (candidate.startsWith(webDistDir) && existsSync(candidate) && statSync(candidate).isFile()) {
          const content = readFileSync(candidate);
          const mime = MIME_TYPES[extname(candidate)] ?? "application/octet-stream";
          res.writeHead(200, { "content-type": mime, "content-length": content.length });
          res.end(content);
          return;
        }
        const indexFile = join(webDistDir, "index.html");
        if (existsSync(indexFile)) {
          const html = readFileSync(indexFile);
          res.writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "content-length": html.length,
          });
          res.end(html);
          return;
        }
      }

      res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
      res.end("Vantage API is running. Build web assets with `npm run build:web`.");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 400, { error: message });
    }
  });
}
