import { parsePriceText } from "../scoring.js";
import type {
  AlertLog,
  CanadianProvinceCode,
  CrossMarketWinner,
  DealTier,
  EbayBuyingFormat,
  EbayConditionFilter,
  EbayHuntListing,
  ItemBucket,
  ItemStatus,
  JobKind,
  RadarDeal,
  RadarRule,
  RegionCode,
  SensitivityPreset,
} from "../types.js";
import { badRequest } from "./errors.js";

export const BUCKETS = ["amazon_cart", "amazon_saved", "ebay_watchlist", "manual"] as const satisfies ItemBucket[];
export const STATUSES = ["active", "purchased", "archived"] as const satisfies ItemStatus[];
export const TIERS = ["steal", "strong", "watch", "mediocre", "unknown"] as const satisfies DealTier[];
export const SENSITIVITIES = ["strict", "strong", "target_only", "muted"] as const satisfies SensitivityPreset[];
export const SOURCES = ["rfd", "camel", "ebay"] as const satisfies RadarRule["sources"];
export const CONDITIONS = ["any", "new", "open_box", "used", "refurbished"] as const satisfies EbayConditionFilter[];
export const FORMATS = ["all", "bin", "auction"] as const satisfies EbayBuyingFormat[];
export const REGIONS = ["CA", "US", "UK", "DE", "FR"] as const satisfies RegionCode[];
export const PROVINCES = [
  "AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT", "CUSTOM",
] as const satisfies CanadianProvinceCode[];
export const DEAL_STATUSES = ["new", "tracked", "dismissed"] as const satisfies RadarDeal["status"][];
export const LISTING_STATUSES = ["active", "tracked", "dismissed"] as const satisfies EbayHuntListing["status"][];
export const ALERT_STATUSES = ["sent", "suppressed", "failed"] as const satisfies AlertLog["status"][];
export const COMPARE_BUCKETS = ["amazon_cart", "amazon_saved"] as const satisfies ItemBucket[];
export const WINNERS = ["ebay", "amazon", "tie", "pending"] as const satisfies CrossMarketWinner[];
export const JOB_KINDS = ["price_refresh", "comparison_scan", "radar_scan"] as const satisfies JobKind[];

const MAX_PRICE = 10_000_000;

export type Input = Record<string, unknown>;

export function withoutNulls(input: Input): Input {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== null));
}

export function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

export function optionalText(input: Input, field: string, max: number): string | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw badRequest(`${field} must be text`);
  const text = value.trim();
  if (text.length > max) throw badRequest(`${field} must be at most ${max} characters`);
  return text;
}

export function requiredText(input: Input, field: string, max: number): string {
  const text = optionalText(input, field, max);
  if (!text) throw badRequest(`${field} is required`);
  return text;
}

export function optionalBoolean(input: Input, field: string): boolean | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw badRequest(`${field} must be true or false`);
  return value;
}

export function optionalEnum<T extends string>(
  input: Input,
  field: string,
  values: readonly T[],
): T | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (!values.includes(value as T)) throw badRequest(`${field} must be one of: ${values.join(", ")}`);
  return value as T;
}

export function requiredEnum<T extends string>(input: Input, field: string, values: readonly T[]): T {
  const value = optionalEnum(input, field, values);
  if (value === undefined) throw badRequest(`${field} must be one of: ${values.join(", ")}`);
  return value;
}

interface Range {
  min: number;
  max: number;
  integer?: boolean;
}

/** Numbers, or text that is a number, inside the range. */
export function optionalNumber(input: Input, field: string, range: Range): number | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  const num =
    typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : Number.NaN;
  if (
    !Number.isFinite(num) ||
    num < range.min ||
    num > range.max ||
    (range.integer && !Number.isInteger(num))
  ) {
    const kind = range.integer ? "a whole number" : "a number";
    throw badRequest(`${field} must be ${kind} from ${range.min} to ${range.max}`);
  }
  return num;
}

/** `null` and empty text clear the value. */
export function nullableNumber(input: Input, field: string, range: Range): number | null | undefined {
  if (input[field] === null || input[field] === "") return null;
  return optionalNumber(input, field, range);
}

/** A price typed by a person. `null`, empty text and 0 all mean "no price". */
export function nullablePrice(input: Input, field: string): number | null | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const price =
    (typeof value === "number" || typeof value === "string") && !isNegative(value)
      ? parsePriceText(value)
      : null;
  if (price === null || price > MAX_PRICE) {
    throw badRequest(`${field} must be a price from 0 to ${MAX_PRICE}, or null`);
  }
  return price > 0 ? price : null;
}

/** `parsePriceText` reads "-5" as 5, so the sign is checked separately. */
function isNegative(value: unknown): boolean {
  return typeof value === "number" ? value < 0 : /^\s*(?:[A-Z]{0,3}\$|[£€])?\s*-/i.test(String(value));
}

/** A scraped price: 0, less, or anything unreadable is no price. */
export function scrapedPrice(value: unknown): number | null {
  if ((typeof value !== "number" && typeof value !== "string") || isNegative(value)) return null;
  const price = parsePriceText(value);
  return price !== null && price > 0 && price <= MAX_PRICE ? price : null;
}

/** Shipping and fees may be 0. */
export function scrapedFee(value: unknown): number {
  return scrapedPrice(value) ?? 0;
}

export function scrapedHttpUrl(value: unknown): string | null {
  return typeof value === "string" && value.length <= 4000 && isHttpUrl(value) ? value : null;
}

/** An array of words, or one comma separated text. */
export function optionalKeywords(input: Input, field: string): string[] | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  const list = typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(list) || !list.every((k) => typeof k === "string" || typeof k === "number")) {
    throw badRequest(`${field} must be a list of words`);
  }
  const words = list.map((k) => String(k).trim()).filter(Boolean);
  if (words.length > 50) throw badRequest(`${field} may hold at most 50 entries`);
  if (words.some((k) => k.length > 100)) {
    throw badRequest(`${field} entries must be at most 100 characters`);
  }
  return words;
}

export function nullableDate(input: Input, field: string): string | null | undefined {
  const value = input[field];
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  const time = typeof value === "string" && value.length <= 40 ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(time)) throw badRequest(`${field} must be an ISO date, or null`);
  return new Date(time).toISOString();
}

/** A time of day as HH:MM. Empty text leaves the setting alone. */
export function optionalClock(input: Input, field: string): string | undefined {
  const value = input[field];
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim())) {
    throw badRequest(`${field} must be a time as HH:MM`);
  }
  return value.trim();
}
