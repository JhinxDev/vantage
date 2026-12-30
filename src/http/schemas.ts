import { parseAmazonUrl } from "../collectors/amazon.js";
import { isValidDiscordWebhookUrl } from "../collectors/discord.js";
import { parseEbayUrl } from "../collectors/ebay.js";
import type { VantageDatabase } from "../db.js";
import type { VantageScheduler } from "../scheduler.js";
import { badRequest } from "./errors.js";
import {
  BUCKETS,
  CONDITIONS,
  FORMATS,
  isHttpUrl,
  nullableDate,
  nullableNumber,
  nullablePrice,
  optionalBoolean,
  optionalClock,
  optionalEnum,
  optionalKeywords,
  optionalNumber,
  optionalText,
  PROVINCES,
  REGIONS,
  requiredText,
  scrapedFee,
  scrapedHttpUrl,
  scrapedPrice,
  SENSITIVITIES,
  SOURCES,
  STATUSES,
  withoutNulls,
  type Input,
} from "./validate.js";

export type NewItemInput = Parameters<VantageScheduler["trackUrl"]>[0];
export type DbItemPatch = Parameters<VantageDatabase["patchItem"]>[1];
export type NewRadarRuleInput = Parameters<VantageDatabase["createRadarRule"]>[0];
export type RadarRulePatch = Parameters<VantageDatabase["patchRadarRule"]>[1];
export type NewHuntInput = Parameters<VantageDatabase["createEbayHunt"]>[0];
export type HuntPatch = Parameters<VantageDatabase["patchEbayHunt"]>[1];
export type ComparisonPatch = Parameters<VantageDatabase["patchCrossMarketLink"]>[1];
export type SettingsPatch = Parameters<VantageDatabase["updateSettings"]>[0];

export interface ItemPatchInput {
  targetPrice?: number | null;
  sensitivity?: DbItemPatch["sensitivity"];
  bucket?: DbItemPatch["bucket"];
  status?: DbItemPatch["status"];
  snoozeDays?: number | null;
  snoozedUntil?: string | null;
  dismissDeal?: boolean;
}

/** Drops the keys a request did not send, so patches stay partial. */
function defined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}

/** Scraped text is cut, never refused, so a long page title does not break the extension. */
function scrapedText(input: Input, field: string, max: number): string | null {
  const value = input[field];
  if (value === undefined) return null;
  if (typeof value !== "string") throw badRequest(`${field} must be text`);
  return value.trim().slice(0, max) || null;
}

export function parseNewItem(raw: Input): NewItemInput {
  const body = withoutNulls(raw);
  const url = requiredText(body, "url", 4000);
  if (!isHttpUrl(url) || !(parseAmazonUrl(url) || parseEbayUrl(url))) {
    throw badRequest("url must be an http or https Amazon or eBay product address");
  }
  return {
    url,
    bucket: optionalEnum(body, "bucket", BUCKETS) ?? "manual",
    targetPrice: nullablePrice(body, "targetPrice") ?? null,
    title: scrapedText(body, "title", 1000),
    imageUrl: scrapedHttpUrl(body.imageUrl),
    listedPrice: scrapedPrice(body.listedPrice),
    couponText: scrapedText(body, "couponText", 500),
    couponDiscount: optionalNumber(body, "couponDiscount", { min: 0, max: 10_000_000 }),
    quantity: optionalNumber(body, "quantity", { min: 1, max: 10_000, integer: true }),
    shippingCost: body.shippingCost === undefined ? undefined : scrapedFee(body.shippingCost),
    // Left open when not given, so a pasted link never changes what is already known.
    inStock: optionalBoolean(body, "inStock"),
    isPrime: optionalBoolean(body, "isPrime"),
    listingType: optionalEnum(body, "listingType", ["fixed", "auction", "unknown"] as const),
    auctionEndsAt: nullableDate(body, "auctionEndsAt") ?? null,
  };
}

export function parseItemPatch(body: Input): ItemPatchInput {
  const sensitivity =
    body.sensitivity === null || body.sensitivity === ""
      ? null
      : optionalEnum(body, "sensitivity", SENSITIVITIES);
  return defined<ItemPatchInput>({
    targetPrice: nullablePrice(body, "targetPrice"),
    sensitivity,
    bucket: optionalEnum(body, "bucket", BUCKETS),
    status: optionalEnum(body, "status", STATUSES),
    snoozeDays: nullableNumber(body, "snoozeDays", { min: 0, max: 3650 }),
    snoozedUntil: nullableDate(body, "snoozedUntil"),
    dismissDeal: optionalBoolean(body, "dismissDeal"),
  });
}

export function toDbItemPatch(input: ItemPatchInput): DbItemPatch {
  const { snoozeDays, dismissDeal, ...patch } = input;
  const dbPatch: DbItemPatch = { ...patch };
  if (snoozeDays !== undefined) {
    dbPatch.snoozedUntil = snoozeDays ? new Date(Date.now() + snoozeDays * 86_400_000).toISOString() : null;
  }
  if (dismissDeal !== undefined) {
    dbPatch.dismissedDealAt = dismissDeal ? new Date().toISOString() : null;
  }
  return dbPatch;
}

function sources(body: Input): NewRadarRuleInput["sources"] {
  const value = body.sources;
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0 || !value.every((s) => SOURCES.includes(s))) {
    throw badRequest(`sources must be a list with one or more of: ${SOURCES.join(", ")}`);
  }
  return [...new Set(value)] as NewRadarRuleInput["sources"];
}

/** Every radar rule field, each only when sent. */
function radarRuleFields(body: Input) {
  return {
    name: optionalText(body, "name", 120),
    keywords: optionalKeywords(body, "keywords"),
    excludeKeywords: optionalKeywords(body, "excludeKeywords"),
    maxPrice: nullablePrice(body, "maxPrice"),
    minRfdScore: nullableNumber(body, "minRfdScore", { min: -1000, max: 100_000 }),
    minDropPct: nullableNumber(body, "minDropPct", { min: 0, max: 100 }),
    sources: sources(body),
    notifyDiscord: optionalBoolean(body, "notifyDiscord"),
    enabled: optionalBoolean(body, "enabled"),
  };
}

export function parseNewRadarRule(raw: Input): NewRadarRuleInput {
  const fields = radarRuleFields(withoutNulls(raw));
  if (!fields.name || !fields.keywords?.length) {
    throw badRequest("name and keywords are required: a rule needs a name and at least one keyword");
  }
  return {
    ...fields,
    name: fields.name,
    keywords: fields.keywords,
    maxPrice: fields.maxPrice ?? null,
    minRfdScore: fields.minRfdScore ?? null,
    minDropPct: fields.minDropPct ?? null,
    sources: fields.sources ?? ["rfd", "camel"],
    notifyDiscord: fields.notifyDiscord ?? true,
    enabled: fields.enabled ?? true,
  };
}

export function parseRadarRulePatch(body: Input): RadarRulePatch {
  const fields = radarRuleFields(body);
  if (fields.name === "") throw badRequest("name must not be empty");
  if (fields.keywords?.length === 0) throw badRequest("keywords must hold at least one word");
  return defined(fields);
}

/** The fields a saved eBay search and a comparison search share. */
function searchFields(body: Input) {
  return {
    query: optionalText(body, "query", 200),
    includeKeywords: optionalKeywords(body, "includeKeywords"),
    excludeKeywords: optionalKeywords(body, "excludeKeywords"),
    canadaOnly: optionalBoolean(body, "canadaOnly"),
    conditionFilter: optionalEnum(body, "conditionFilter", CONDITIONS),
    buyingFormat: optionalEnum(body, "buyingFormat", FORMATS),
    notifyDiscord: optionalBoolean(body, "notifyDiscord"),
    enabled: optionalBoolean(body, "enabled"),
  };
}

function huntFields(body: Input) {
  return {
    ...searchFields(body),
    name: optionalText(body, "name", 200),
    targetPrice: nullablePrice(body, "targetPrice"),
  };
}

export function parseNewHunt(raw: Input): NewHuntInput {
  const fields = huntFields(withoutNulls(raw));
  if (!fields.query) throw badRequest("query is required");
  return {
    ...fields,
    name: fields.name || fields.query,
    query: fields.query,
    includeKeywords: fields.includeKeywords ?? [],
    excludeKeywords: fields.excludeKeywords ?? [],
    canadaOnly: fields.canadaOnly ?? true,
    conditionFilter: fields.conditionFilter ?? "any",
    buyingFormat: fields.buyingFormat ?? "all",
    targetPrice: fields.targetPrice ?? null,
    notifyDiscord: fields.notifyDiscord ?? true,
    enabled: fields.enabled ?? true,
  };
}

export function parseHuntPatch(body: Input): HuntPatch {
  const fields = huntFields(body);
  if (fields.name === "") throw badRequest("name must not be empty");
  if (fields.query === "") throw badRequest("query must not be empty");
  return defined(fields);
}

export function parseComparisonPatch(body: Input): ComparisonPatch {
  const fields = searchFields(body);
  if (fields.query === "") throw badRequest("query must not be empty");
  return defined({ ...fields, resetQuery: optionalBoolean(body, "resetQuery") ?? false });
}

/** `null` or empty text removes a saved secret. */
function secret(body: Input, field: string): string | null | undefined {
  if (body[field] === null) return null;
  return optionalText(body, field, 500);
}

function codeSetting<T extends string>(body: Input, field: string, values: readonly T[]): T | undefined {
  const value = body[field];
  if (value === undefined || value === "") return undefined;
  const upper = typeof value === "string" ? value.trim().toUpperCase() : value;
  return optionalEnum({ [field]: upper }, field, values);
}

export function parseSettings(body: Input): SettingsPatch {
  const currency = optionalText(body, "defaultCurrency", 10);
  if (currency && !/^[A-Za-z]{3}$/.test(currency)) {
    throw badRequest("defaultCurrency must be a three letter code such as CAD");
  }
  const webhook = secret(body, "discordWebhookUrl");
  if (webhook && !isValidDiscordWebhookUrl(webhook)) {
    throw badRequest("discordWebhookUrl must look like https://discord.com/api/webhooks/<id>/<token>");
  }
  return defined<SettingsPatch>({
    defaultRegion: codeSetting(body, "defaultRegion", REGIONS),
    defaultCurrency: currency || undefined,
    defaultSensitivity: optionalEnum(body, "defaultSensitivity", SENSITIVITIES),
    cooldownHours: optionalNumber(body, "cooldownHours", { min: 1, max: 720 }),
    quietHoursEnabled: optionalBoolean(body, "quietHoursEnabled"),
    quietHoursStart: optionalClock(body, "quietHoursStart"),
    quietHoursEnd: optionalClock(body, "quietHoursEnd"),
    discordWebhookUrl: webhook,
    ebayClientId: secret(body, "ebayClientId"),
    ebayClientSecret: secret(body, "ebayClientSecret"),
    taxProvince: codeSetting(body, "taxProvince", PROVINCES),
    customTaxRatePct: nullableNumber(body, "customTaxRatePct", { min: 0, max: 35 }),
    applyTaxOnEbay: optionalBoolean(body, "applyTaxOnEbay"),
    ebayImportFeePct: optionalNumber(body, "ebayImportFeePct", { min: 0, max: 35 }),
    amazonNonPrimeShipping: optionalNumber(body, "amazonNonPrimeShipping", { min: 0, max: 100 }),
  });
}
