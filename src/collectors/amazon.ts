import { getRegionConfig, regionFromHostname } from "../config.js";
import { parseCouponText, parsePriceText } from "../scoring.js";
import type { RegionCode } from "../types.js";

export type FetchLike = typeof fetch;

const DEFAULT_HEADERS = {
  "user-agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "accept-language": "en-CA,en-US;q=0.9,en;q=0.8",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
};

export interface ParsedAmazonUrl {
  asin: string;
  region: RegionCode;
  canonicalUrl: string;
}

export function parseAmazonUrl(rawUrl: string, defaultRegion: RegionCode = "CA"): ParsedAmazonUrl | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase();
  if (!host.includes("amazon.")) {
    return null;
  }

  const region = regionFromHostname(host) ?? defaultRegion;
  const domain = getRegionConfig(region).amazonDomain;

  const asinMatch =
    url.pathname.match(/\/(?:dp|gp\/product|gp\/aw\/d|exec\/obidos\/ASIN)\/([A-Z0-9]{10})/i) ??
    url.searchParams.get("asin")?.match(/^([A-Z0-9]{10})$/i);

  if (!asinMatch) return null;
  const asin = asinMatch[1].toUpperCase();
  return {
    asin,
    region,
    canonicalUrl: `https://${domain}/dp/${asin}`,
  };
}

export interface CamelBaselineResult {
  ok: boolean;
  camelAtlPrice: number | null;
  camelAvg90d: number | null;
  title: string | null;
  detail?: string;
}

export function parseCamelHtml(html: string): CamelBaselineResult {
  const clean = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ");
  const text = clean.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

  const titleMatch = html.match(/<title>\s*([^<|]+?)(?:\s*\|\s*camelcamelcamel|\s*-\s*Amazon|<\/title>)/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].trim()) : null;

  // CamelCamelCamel table cells typically list Lowest / Average / Highest for Amazon and 3rd Party New
  const lowestMatch = text.match(/Lowest(?:\s+Price)?[^0-9$£€]*(?:CA\$|CDN\$|US\$|\$|£|€)\s*(\d[\d,.]*)/i);
  const avgMatch = text.match(/(?:90[- ]Day\s+)?Average(?:\s+Price)?[^0-9$£€]*(?:CA\$|CDN\$|US\$|\$|£|€)\s*(\d[\d,.]*)/i);

  const camelAtlPrice = lowestMatch ? parsePriceText(lowestMatch[1]) : null;
  const camelAvg90d = avgMatch ? parsePriceText(avgMatch[1]) : null;

  return {
    ok: camelAtlPrice !== null || camelAvg90d !== null,
    camelAtlPrice,
    camelAvg90d,
    title,
  };
}

export async function fetchCamelBaseline(
  asin: string,
  region: RegionCode,
  fetchImpl: FetchLike = fetch,
): Promise<CamelBaselineResult> {
  const sub = getRegionConfig(region).camelSubdomain;
  const url = `https://${sub}.camelcamelcamel.com/product/${encodeURIComponent(asin)}`;
  try {
    const res = await fetchImpl(url, {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      return {
        ok: false,
        camelAtlPrice: null,
        camelAvg90d: null,
        title: null,
        detail: `HTTP ${res.status}`,
      };
    }
    const html = await res.text();
    if (/captcha|verify you are human|access denied/i.test(html)) {
      return {
        ok: false,
        camelAtlPrice: null,
        camelAvg90d: null,
        title: null,
        detail: "Blocked by bot check",
      };
    }
    return parseCamelHtml(html);
  } catch (error) {
    return {
      ok: false,
      camelAtlPrice: null,
      camelAvg90d: null,
      title: null,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}

export interface AmazonProductCheckResult {
  status: "ok" | "throttled" | "error";
  title: string | null;
  imageUrl: string | null;
  listedPrice: number | null;
  couponDiscount: number;
  couponText: string | null;
  inStock: boolean;
  isPrime: boolean;
  detail?: string;
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

export function parseAmazonProductHtml(html: string): AmazonProductCheckResult {
  if (
    /api-services-support@amazon\.com|Enter the characters you see below|Type the characters you see in this image|Sorry, we just need to make sure you're not a robot/i.test(
      html,
    )
  ) {
    return {
      status: "throttled",
      title: null,
      imageUrl: null,
      listedPrice: null,
      couponDiscount: 0,
      couponText: null,
      inStock: true,
      isPrime: false,
      detail: "Amazon bot-check / CAPTCHA page",
    };
  }

  const titleMatch =
    html.match(/<span[^>]*id=["']productTitle["'][^>]*>([\s\S]*?)<\/span>/i) ??
    html.match(/<meta[^>]*property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  const title = titleMatch ? decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, "").trim()) : null;

  const imgMatch =
    html.match(/id=["']landingImage["'][^>]*src=["']([^"']+)["']/i) ??
    html.match(/data-old-hires=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
  const imageUrl = imgMatch ? imgMatch[1].trim() : null;

  const outOfStock = /Currently unavailable|We don't know when or if this item will be back in stock/i.test(html);

  const priceCandidates = [
    html.match(/class=["'][^"']*apexPriceToPay[^"']*["'][\s\S]*?<span[^>]*class=["']a-offscreen["'][^>]*>([^<]+)<\/span>/i),
    html.match(/id=["']corePriceDisplay_desktop_feature_div["'][\s\S]*?<span[^>]*class=["']a-offscreen["'][^>]*>([^<]+)<\/span>/i),
    html.match(/id=["']priceblock_ourprice["'][^>]*>([^<]+)<\/span>/i),
    html.match(/id=["']priceblock_dealprice["'][^>]*>([^<]+)<\/span>/i),
    html.match(/<span[^>]*class=["']a-price-whole["'][^>]*>([\d,]+)[\s\S]*?<span[^>]*class=["']a-price-fraction["'][^>]*>(\d{2})<\/span>/i),
  ];

  let listedPrice: number | null = null;
  for (const candidate of priceCandidates) {
    if (!candidate) continue;
    if (candidate[2]) {
      listedPrice = parsePriceText(`${candidate[1]}.${candidate[2]}`);
    } else if (candidate[1]) {
      listedPrice = parsePriceText(candidate[1]);
    }
    if (listedPrice !== null && listedPrice > 0) break;
  }

  const couponMatch =
    html.match(/id=["']couponTextpctch\d*["'][^>]*>([\s\S]*?)<\/label>/i) ??
    html.match(/class=["'][^"']*couponLabelText[^"']*["'][^>]*>([\s\S]*?)<\/span>/i) ??
    html.match(/((?:Apply|Save)\s+(?:\d{1,2}%|(?:CA\$|CDN\$|US\$|\$|£|€)\s*\d+(?:\.\d{1,2})?)\s+coupon)/i);

  const couponText = couponMatch
    ? decodeHtmlEntities(couponMatch[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
    : null;
  const couponDiscount = parseCouponText(couponText, listedPrice);
  const isPrime = /aria-label=["']Amazon Prime["']|id=["']prime_benefit/i.test(html);

  if (!title && listedPrice === null && !outOfStock) {
    return {
      status: "throttled",
      title: null,
      imageUrl: null,
      listedPrice: null,
      couponDiscount: 0,
      couponText: null,
      inStock: true,
      isPrime: false,
      detail: "Missing product price and title in HTML",
    };
  }

  return {
    status: "ok",
    title,
    imageUrl,
    listedPrice,
    couponDiscount,
    couponText,
    inStock: !outOfStock,
    isPrime,
  };
}

export async function fetchAmazonProduct(
  asin: string,
  region: RegionCode,
  fetchImpl: FetchLike = fetch,
): Promise<AmazonProductCheckResult> {
  const domain = getRegionConfig(region).amazonDomain;
  const url = `https://${domain}/dp/${encodeURIComponent(asin)}`;

  try {
    const res = await fetchImpl(url, {
      headers: DEFAULT_HEADERS,
      signal: AbortSignal.timeout(12000),
    });
    if (res.status === 429 || res.status === 503) {
      return {
        status: "throttled",
        title: null,
        imageUrl: null,
        listedPrice: null,
        couponDiscount: 0,
        couponText: null,
        inStock: true,
        isPrime: false,
        detail: `HTTP ${res.status}`,
      };
    }
    if (!res.ok) {
      return {
        status: "error",
        title: null,
        imageUrl: null,
        listedPrice: null,
        couponDiscount: 0,
        couponText: null,
        inStock: true,
        isPrime: false,
        detail: `HTTP ${res.status}`,
      };
    }
    const html = await res.text();
    return parseAmazonProductHtml(html);
  } catch (error) {
    return {
      status: "error",
      title: null,
      imageUrl: null,
      listedPrice: null,
      couponDiscount: 0,
      couponText: null,
      inStock: true,
      isPrime: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
