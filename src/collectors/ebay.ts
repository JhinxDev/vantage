import { getRegionConfig, regionFromHostname } from "../config.js";
import { parsePriceText } from "../scoring.js";
import type { RegionCode } from "../types.js";
import { decodeHtmlEntities, sanitizeImageUrl, sanitizeProductTitle, type FetchLike } from "./amazon.js";

const EBAY_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "en-CA,en-US;q=0.9,en;q=0.8",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

export interface ParsedEbayUrl {
  itemId: string;
  region: RegionCode;
  canonicalUrl: string;
}

export function parseEbayUrl(rawUrl: string, defaultRegion: RegionCode = "CA"): ParsedEbayUrl | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase();
  if (!host.includes("ebay.")) return null;

  const region = regionFromHostname(host) ?? defaultRegion;
  const domain = getRegionConfig(region).ebayDomain;

  const match =
    url.pathname.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/) ??
    url.searchParams.get("item")?.match(/^(\d{9,15})$/);

  if (!match) return null;
  const itemId = match[1];
  return {
    itemId,
    region,
    canonicalUrl: `https://${domain}/itm/${itemId}`,
  };
}

export interface EbayItemCheckResult {
  status: "ok" | "throttled" | "error";
  title: string | null;
  imageUrl: string | null;
  listedPrice: number | null;
  shippingCost: number;
  inStock: boolean;
  listingType: "fixed" | "auction" | "unknown";
  auctionEndsAt: string | null;
  sellerName: string | null;
  detail?: string;
}

export function parseEbayItemHtml(html: string): EbayItemCheckResult {
  if (/Pardon Our Interruption|Checking your browser/i.test(html)) {
    return {
      status: "throttled",
      title: null,
      imageUrl: null,
      listedPrice: null,
      shippingCost: 0,
      inStock: true,
      listingType: "unknown",
      auctionEndsAt: null,
      sellerName: null,
      detail: "eBay bot check",
    };
  }

  let title: string | null = null;
  let imageUrl: string | null = null;
  let listedPrice: number | null = null;
  let jsonLdInStock: boolean | null = null;
  let inStock = true;

  // Prefer JSON-LD Product block when present
  const jsonLdMatches = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of jsonLdMatches) {
    try {
      const parsed = JSON.parse(m[1].trim());
      const node = Array.isArray(parsed) ? parsed.find((n) => n?.["@type"] === "Product") : parsed;
      if (node && node["@type"] === "Product") {
        if (typeof node.name === "string") title = decodeHtmlEntities(node.name.trim());
        if (typeof node.image === "string") imageUrl = node.image;
        else if (Array.isArray(node.image) && typeof node.image[0] === "string") imageUrl = node.image[0];

        const offers = Array.isArray(node.offers) ? node.offers[0] : node.offers;
        if (offers) {
          if (offers.price !== undefined) {
            listedPrice = parsePriceText(offers.price);
          }
          if (typeof offers.availability === "string") {
            if (/OutOfStock|SoldOut|Discontinued/i.test(offers.availability)) {
              jsonLdInStock = false;
              inStock = false;
            } else if (/InStock/i.test(offers.availability)) {
              jsonLdInStock = true;
              inStock = true;
            }
          }
        }
      }
    } catch {
      // Ignore invalid JSON-LD blocks
    }
  }

  if (!title) {
    const ogTitle = html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
    if (ogTitle) {
      title = decodeHtmlEntities(ogTitle[1].replace(/\s*\|\s*eBay\s*$/i, "").trim());
    }
  }

  if (!imageUrl) {
    const ogImg = html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
    if (ogImg) imageUrl = ogImg[1].trim();
  }

  if (listedPrice === null) {
    const priceBlock =
      html.match(/class=["'][^"']*x-price-primary[^"']*["'][\s\S]*?<span[^>]*>([^<]+)<\/span>/i) ??
      html.match(/itemprop=["']price["'][^>]*content=["']([^"']+)["']/i);
    if (priceBlock) {
      listedPrice = parsePriceText(priceBlock[1]);
    }
  }

  const visibleEbayHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");

  if (
    jsonLdInStock !== true &&
    /This listing has ended|Bidding has ended|This item is out of stock/i.test(visibleEbayHtml)
  ) {
    inStock = false;
  }

  let shippingCost = 0;
  const shippingMatch = html.match(/class=["'][^"']*ux-labels-values--shipping[^"']*["'][\s\S]*?<span[^>]*class=["']ux-textspans["'][^>]*>([^<]+)<\/span>/i);
  if (shippingMatch) {
    if (/free/i.test(shippingMatch[1])) {
      shippingCost = 0;
    } else {
      shippingCost = parsePriceText(shippingMatch[1]) ?? 0;
    }
  }

  const isAuction = /Place bid|Current bid|Starting bid/i.test(html);
  const listingType: EbayItemCheckResult["listingType"] = isAuction
    ? "auction"
    : /Buy It Now/i.test(html)
      ? "fixed"
      : "unknown";

  const endTimeMatch = html.match(/data-end-time=["']([^"']+)["']|"endTime"\s*:\s*"([^"]+)"/i);
  const rawEnd = endTimeMatch ? (endTimeMatch[1] || endTimeMatch[2]) : null;
  const auctionEndsAt = rawEnd && Number.isFinite(Date.parse(rawEnd)) ? new Date(rawEnd).toISOString() : null;

  return {
    status: "ok",
    title: title ? sanitizeProductTitle(title) : null,
    imageUrl: sanitizeImageUrl(imageUrl),
    // Zero is no price.
    listedPrice: listedPrice || null,
    shippingCost,
    inStock,
    listingType,
    auctionEndsAt,
    sellerName: null,
  };
}

export async function fetchEbayItem(
  itemId: string,
  region: RegionCode,
  fetchImpl: FetchLike = fetch,
): Promise<EbayItemCheckResult> {
  const domain = getRegionConfig(region).ebayDomain;
  const url = `https://${domain}/itm/${encodeURIComponent(itemId)}`;

  try {
    const res = await fetchImpl(url, {
      headers: EBAY_HEADERS,
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 403 || res.status === 429 || res.status === 503) {
      return {
        status: "throttled",
        title: null,
        imageUrl: null,
        listedPrice: null,
        shippingCost: 0,
        inStock: true,
        listingType: "unknown",
        auctionEndsAt: null,
        sellerName: null,
        detail: `HTTP ${res.status}`,
      };
    }
    if (!res.ok) {
      return {
        status: "error",
        title: null,
        imageUrl: null,
        listedPrice: null,
        shippingCost: 0,
        inStock: true,
        listingType: "unknown",
        auctionEndsAt: null,
        sellerName: null,
        detail: `HTTP ${res.status}`,
      };
    }
    const html = await res.text();
    return parseEbayItemHtml(html);
  } catch (error) {
    return {
      status: "error",
      title: null,
      imageUrl: null,
      listedPrice: null,
      shippingCost: 0,
      inStock: true,
      listingType: "unknown",
      auctionEndsAt: null,
      sellerName: null,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
