import type { FetchLike } from "./amazon.js";
import type { RegionCode } from "../types.js";

export type KeepaRange = "90" | "365" | "all";
export type ChartTheme = "dark" | "light";

const KEEPA_DOMAINS: Record<RegionCode, string> = {
  CA: "ca",
  US: "com",
  UK: "co.uk",
  DE: "de",
  FR: "fr",
};

const RANGE_DAYS: Record<KeepaRange, number> = {
  "90": 90,
  "365": 365,
  all: 3650,
};

interface CacheEntry {
  body: Buffer;
  contentType: string;
  expiresAt: number;
}

const CHART_CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_CACHE_ENTRIES = 200;

export function normalizeKeepaRange(raw: string | null | undefined): KeepaRange {
  if (raw === "90" || raw === "365") return raw;
  return "all";
}

export function normalizeChartTheme(raw: string | null | undefined): ChartTheme {
  return raw === "light" ? "light" : "dark";
}

export function buildKeepaChartUrl(
  asin: string,
  region: RegionCode,
  range: KeepaRange = "all",
  theme: ChartTheme = "dark",
): string {
  const cleanAsin = asin.trim().toUpperCase();
  const domain = KEEPA_DOMAINS[region] ?? "com";
  const days = RANGE_DAYS[range] ?? 3650;

  const palette =
    theme === "light"
      ? {
          cBackground: "ffffff",
          cFont: "0f172a",
          cAmazon: "d97706",
          cNew: "2563eb",
          cBB: "059669",
        }
      : {
          cBackground: "111622",
          cFont: "e2e8f0",
          cAmazon: "f59e0b",
          cNew: "3b82f6",
          cBB: "10b981",
        };

  const params = new URLSearchParams({
    asin: cleanAsin,
    domain,
    amazon: "1",
    new: "1",
    used: "0",
    bb: "1",
    salesrank: "0",
    range: String(days),
    width: "900",
    height: "340",
    ...palette,
  });

  return `https://graph.keepa.com/pricehistory.png?${params.toString()}`;
}

export async function fetchKeepaChartPng(
  asin: string,
  region: RegionCode,
  range: KeepaRange = "all",
  theme: ChartTheme = "dark",
  fetchImpl: FetchLike = fetch,
): Promise<{ ok: true; body: Buffer; contentType: string } | { ok: false; error: string }> {
  const cleanAsin = asin.trim().toUpperCase();
  if (!/^[A-Z0-9]{10}$/.test(cleanAsin)) {
    return { ok: false, error: "Invalid Amazon ASIN" };
  }

  const cacheKey = `${region}:${cleanAsin}:${range}:${theme}`;
  const now = Date.now();
  const cached = CHART_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return { ok: true, body: cached.body, contentType: cached.contentType };
  }

  const url = buildKeepaChartUrl(cleanAsin, region, range, theme);
  try {
    const res = await fetchImpl(url, {
      headers: {
        "user-agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        accept: "image/png,image/*,*/*;q=0.8",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      return { ok: false, error: `Keepa graph HTTP ${res.status}` };
    }
    const contentType = res.headers.get("content-type") || "image/png";
    if (!contentType.startsWith("image/")) {
      return { ok: false, error: `Unexpected content-type: ${contentType}` };
    }
    const body = Buffer.from(await res.arrayBuffer());
    if (body.length < 256) {
      return { ok: false, error: "Keepa graph response was empty" };
    }

    if (CHART_CACHE.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = CHART_CACHE.keys().next().value;
      if (oldestKey) CHART_CACHE.delete(oldestKey);
    }
    CHART_CACHE.set(cacheKey, { body, contentType, expiresAt: now + CACHE_TTL_MS });

    return { ok: true, body, contentType };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
