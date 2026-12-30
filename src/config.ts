import { resolve } from "node:path";
import type {
  CanadianProvinceCode,
  MarketplaceRegionConfig,
  RegionCode,
  VantageConfig,
} from "./types.js";

export const REGION_CONFIGS: Record<RegionCode, MarketplaceRegionConfig> = {
  CA: {
    region: "CA",
    currency: "CAD",
    currencySymbol: "CA$",
    amazonDomain: "www.amazon.ca",
    camelSubdomain: "ca",
    ebayDomain: "www.ebay.ca",
  },
  US: {
    region: "US",
    currency: "USD",
    currencySymbol: "$",
    amazonDomain: "www.amazon.com",
    camelSubdomain: "us",
    ebayDomain: "www.ebay.com",
  },
  UK: {
    region: "UK",
    currency: "GBP",
    currencySymbol: "£",
    amazonDomain: "www.amazon.co.uk",
    camelSubdomain: "uk",
    ebayDomain: "www.ebay.co.uk",
  },
  DE: {
    region: "DE",
    currency: "EUR",
    currencySymbol: "€",
    amazonDomain: "www.amazon.de",
    camelSubdomain: "de",
    ebayDomain: "www.ebay.de",
  },
  FR: {
    region: "FR",
    currency: "EUR",
    currencySymbol: "€",
    amazonDomain: "www.amazon.fr",
    camelSubdomain: "fr",
    ebayDomain: "www.ebay.fr",
  },
};

export function normalizeRegion(raw: string | undefined | null, fallback: RegionCode = "CA"): RegionCode {
  const upper = String(raw ?? "").trim().toUpperCase();
  if (upper in REGION_CONFIGS) {
    return upper as RegionCode;
  }
  return fallback;
}

export function getRegionConfig(region: RegionCode): MarketplaceRegionConfig {
  return REGION_CONFIGS[region] ?? REGION_CONFIGS.CA;
}

export function regionFromHostname(hostname: string): RegionCode | null {
  const host = hostname.toLowerCase();
  if (host.endsWith(".ca")) return "CA";
  if (host.endsWith(".co.uk")) return "UK";
  if (host.endsWith(".de")) return "DE";
  if (host.endsWith(".fr")) return "FR";
  if (host.endsWith(".com")) return "US";
  return null;
}

function parseIntEnv(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

export interface LoadedConfig extends VantageConfig {
  /** Days that sync events and alert logs are kept. 0 keeps everything. */
  logRetentionDays: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): LoadedConfig {
  const defaultRegion = normalizeRegion(env.VANTAGE_DEFAULT_REGION, "CA");
  const regionDefaults = getRegionConfig(defaultRegion);
  const rawLog = String(env.VANTAGE_LOG_LEVEL ?? "info").trim().toLowerCase();
  const logLevel =
    rawLog === "debug" || rawLog === "info" || rawLog === "warn" || rawLog === "error"
      ? rawLog
      : "info";

  const rawTaxProv = String(env.VANTAGE_TAX_PROVINCE ?? "").trim().toUpperCase();
  const validProvinces = new Set<string>([
    "AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT", "CUSTOM",
  ]);
  const defaultTaxProvince: CanadianProvinceCode = validProvinces.has(rawTaxProv)
    ? (rawTaxProv as CanadianProvinceCode)
    : defaultRegion === "CA"
      ? "ON"
      : "CUSTOM";

  return {
    host: String(env.VANTAGE_HOST || "0.0.0.0").trim(),
    port: parseIntEnv(env.VANTAGE_PORT, 4720, 1, 65535),
    dataDir: resolve(env.VANTAGE_DATA_DIR || "./data"),
    defaultRegion,
    defaultCurrency: String(env.VANTAGE_DEFAULT_CURRENCY || regionDefaults.currency).trim().toUpperCase(),
    checkIntervalMinutes: parseIntEnv(env.VANTAGE_CHECK_INTERVAL_MINUTES, 240, 10, 1440),
    radarIntervalMinutes: parseIntEnv(env.VANTAGE_RADAR_INTERVAL_MINUTES, 45, 5, 1440),
    logLevel,
    timezone: String(env.TZ || "UTC").trim(),
    defaultTaxProvince,
    ebayClientId: env.EBAY_CLIENT_ID?.trim() || undefined,
    ebayClientSecret: env.EBAY_CLIENT_SECRET?.trim() || undefined,
    logRetentionDays: parseIntEnv(env.VANTAGE_LOG_RETENTION_DAYS, 365, 0, 36_500),
  };
}
