import { roundMoney } from "../scoring.js";
import type {
  EbayBuyingFormat,
  EbayConditionFilter,
  EbayHunt,
  EbayListingTier,
} from "../types.js";
import { sanitizeImageUrl, sanitizeProductTitle, type FetchLike } from "./amazon.js";

export interface RawEbaySearchListing {
  itemId: string;
  title: string;
  url?: string;
  imageUrl?: string | null;
  conditionLabel?: string | null;
  listingType?: "fixed" | "auction";
  listedPrice: number | null;
  shippingCost?: number;
  importCharges?: number;
  isCrossBorder?: boolean;
  sellerLocation?: string | null;
  currency?: string;
  isSoldComp?: boolean;
}

export interface EvaluatedEbayListing {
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
}

export interface EvaluatedEbayHuntResult {
  marketMedianCad: number | null;
  lowestLandedCad: number | null;
  stealCount: number;
  listingCount: number;
  verdict: string;
  listings: EvaluatedEbayListing[];
}

const CONDITION_URL_CODES: Record<EbayConditionFilter, string | null> = {
  any: null,
  new: "1000",
  open_box: "1500",
  refurbished: "2000",
  used: "3000",
};

const CONDITION_BROWSE_IDS: Record<EbayConditionFilter, string | null> = {
  any: null,
  new: "{1000}",
  open_box: "{1500}",
  refurbished: "{2000|2010|2020|2030|2500}",
  used: "{3000|4000|5000|6000}",
};

export function buildEbayCanadaSearchUrl(
  hunt: Pick<
    EbayHunt,
    "id" | "query" | "canadaOnly" | "conditionFilter" | "buyingFormat"
  >,
  options: { soldComps?: boolean; includeHuntTag?: boolean } = {},
): string {
  const params = new URLSearchParams();
  params.set("_nkw", hunt.query.trim());
  if (hunt.canadaOnly) {
    params.set("LH_PrefLoc", "1");
  }
  const condCode = CONDITION_URL_CODES[hunt.conditionFilter];
  if (condCode) {
    params.set("LH_ItemCondition", condCode);
  }
  if (hunt.buyingFormat === "bin") {
    params.set("LH_BIN", "1");
  } else if (hunt.buyingFormat === "auction") {
    params.set("LH_Auction", "1");
  }
  if (options.soldComps) {
    params.set("LH_Complete", "1");
    params.set("LH_Sold", "1");
    params.set("_sop", "13");
  } else {
    params.set("_sop", "15");
  }
  if (options.includeHuntTag !== false) {
    params.set("vantage_hunt", String(hunt.id));
  }
  return `https://www.ebay.ca/sch/i.html?${params.toString()}`;
}

export function matchesHuntCodeWords(
  title: string,
  includeKeywords: string[],
  excludeKeywords: string[],
): boolean {
  const lower = title.toLowerCase();
  for (const inc of includeKeywords) {
    const token = inc.trim().toLowerCase();
    if (token && !lower.includes(token)) {
      return false;
    }
  }
  for (const exc of excludeKeywords) {
    const token = exc.trim().toLowerCase();
    if (token && lower.includes(token)) {
      return false;
    }
  }
  return true;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? roundMoney((sorted[mid - 1] + sorted[mid]) / 2)
    : roundMoney(sorted[mid]);
}

export function evaluateEbayHuntListings(
  hunt: Pick<
    EbayHunt,
    "query" | "includeKeywords" | "excludeKeywords" | "targetPrice" | "buyingFormat" | "conditionFilter"
  >,
  rawListings: RawEbaySearchListing[],
): EvaluatedEbayHuntResult {
  const deduped = new Map<string, EvaluatedEbayListing>();

  for (const raw of rawListings) {
    const itemId = String(raw.itemId ?? "").trim();
    if (!/^\d{9,15}$/.test(itemId)) continue;
    if (deduped.has(itemId)) continue;

    const cleanTitle = sanitizeProductTitle(raw.title || "");
    if (!cleanTitle) continue;
    if (!matchesHuntCodeWords(cleanTitle, hunt.includeKeywords, hunt.excludeKeywords)) continue;

    if (raw.listedPrice === null || !Number.isFinite(raw.listedPrice) || raw.listedPrice <= 0) continue;
    const listedPrice = roundMoney(raw.listedPrice);
    const shippingCost =
      raw.shippingCost !== undefined && Number.isFinite(raw.shippingCost) && raw.shippingCost >= 0
        ? roundMoney(raw.shippingCost)
        : 0;
    const landedPrice = roundMoney(listedPrice + shippingCost);
    if (landedPrice <= 0) continue;

    const listingType: "fixed" | "auction" = raw.listingType === "auction" ? "auction" : "fixed";
    if (hunt.buyingFormat === "bin" && listingType !== "fixed") continue;
    if (hunt.buyingFormat === "auction" && listingType !== "auction") continue;

    const conditionLabel = raw.conditionLabel ? raw.conditionLabel.trim() : null;
    if (hunt.conditionFilter === "new" && conditionLabel && /used|pre-owned|parts|open box|refurbished/i.test(conditionLabel)) {
      continue;
    }

    deduped.set(itemId, {
      externalId: itemId,
      title: cleanTitle,
      url: raw.url && raw.url.startsWith("http") ? raw.url : `https://www.ebay.ca/itm/${itemId}`,
      imageUrl: sanitizeImageUrl(raw.imageUrl),
      conditionLabel,
      listingType,
      listedPrice,
      shippingCost,
      landedPrice,
      currency: raw.currency || "CAD",
      pctBelowMedian: null,
      dealScore: 0,
      dealTier: "fair",
      reasons: [],
      isSoldComp: Boolean(raw.isSoldComp),
    });
  }

  const allValid = [...deduped.values()];

  // Compute Canada Market Median prioritizing sold comps or Buy-It-Now listings, excluding low outlier auction starts (<$5)
  const soldPrices = allValid.filter((x) => x.isSoldComp && x.landedPrice >= 5).map((x) => x.landedPrice);
  const binPrices = allValid.filter((x) => !x.isSoldComp && x.listingType === "fixed" && x.landedPrice >= 5).map((x) => x.landedPrice);
  const fallbackPrices = allValid.filter((x) => x.landedPrice >= 5).map((x) => x.landedPrice);
  const baselinePool =
    soldPrices.length >= 3
      ? soldPrices
      : binPrices.length >= 2
        ? binPrices
        : fallbackPrices.length > 0
          ? fallbackPrices
          : allValid.map((x) => x.landedPrice);
  const marketMedianCad = computeMedian(baselinePool);

  for (const item of allValid) {
    const reasons: string[] = [];
    let score = 40;

    const pctBelowMedian =
      marketMedianCad !== null && marketMedianCad > 0
        ? roundMoney(((marketMedianCad - item.landedPrice) / marketMedianCad) * 100)
        : null;
    item.pctBelowMedian = pctBelowMedian;

    const targetHit =
      hunt.targetPrice !== null && Number.isFinite(hunt.targetPrice) && item.landedPrice <= hunt.targetPrice;

    if (targetHit && hunt.targetPrice !== null) {
      score += 45;
      reasons.push(`At or below CA$${hunt.targetPrice.toFixed(2)} target`);
    }

    if (pctBelowMedian !== null) {
      if (pctBelowMedian >= 25) {
        score += 40;
        reasons.push(`${pctBelowMedian.toFixed(0)}% below CA median`);
      } else if (pctBelowMedian >= 18) {
        score += 30;
        reasons.push(`${pctBelowMedian.toFixed(0)}% below CA median`);
      } else if (pctBelowMedian >= 10) {
        score += 18;
        reasons.push(`${pctBelowMedian.toFixed(0)}% below CA median`);
      } else if (pctBelowMedian < -10) {
        score -= 20;
        reasons.push(`${Math.abs(pctBelowMedian).toFixed(0)}% above CA median`);
      } else {
        reasons.push("Near Canada market price");
      }
    }

    if (item.shippingCost === 0) {
      score += 5;
      reasons.push("Free shipping");
    }

    const clampedScore = Math.max(0, Math.min(100, Math.round(score)));
    // Avoid treating $1 early auction bids as instant steals unless they also meet fixed/target criteria
    const isSteal =
      targetHit ||
      (clampedScore >= 80 && (item.listingType === "fixed" || item.landedPrice >= 15));

    let tier: EbayListingTier = "fair";
    if (isSteal) {
      tier = "steal";
    } else if (clampedScore >= 65 || (pctBelowMedian !== null && pctBelowMedian >= 10)) {
      tier = "strong";
    } else if (pctBelowMedian !== null && pctBelowMedian <= -12) {
      tier = "overpriced";
    }

    item.dealScore = clampedScore;
    item.dealTier = tier;
    item.reasons = reasons;
  }

  allValid.sort((a, b) => {
    const tierOrder: Record<EbayListingTier, number> = { steal: 0, strong: 1, fair: 2, overpriced: 3 };
    if (tierOrder[a.dealTier] !== tierOrder[b.dealTier]) {
      return tierOrder[a.dealTier] - tierOrder[b.dealTier];
    }
    return a.landedPrice - b.landedPrice;
  });

  const activeOnly = allValid.filter((x) => !x.isSoldComp);
  const lowestLandedCad =
    activeOnly.length > 0
      ? roundMoney(Math.min(...activeOnly.map((x) => x.landedPrice)))
      : allValid.length > 0
        ? roundMoney(Math.min(...allValid.map((x) => x.landedPrice)))
        : null;
  const stealCount = activeOnly.filter((x) => x.dealTier === "steal").length;

  let verdict: string;
  if (allValid.length === 0) {
    verdict = `No matching Canada listings found for "${hunt.query}". Adjust keywords or check eBay.ca.`;
  } else if (stealCount > 0 && lowestLandedCad !== null) {
    verdict =
      marketMedianCad !== null
        ? `${stealCount} steal(s) found right now · Lowest CA$${lowestLandedCad.toFixed(2)} vs CA$${marketMedianCad.toFixed(2)} Canada median.`
        : `${stealCount} target match(es) found right now · Lowest CA$${lowestLandedCad.toFixed(2)}.`;
  } else if (lowestLandedCad !== null && marketMedianCad !== null) {
    verdict = `No steals right now · Lowest CA$${lowestLandedCad.toFixed(2)} vs CA$${marketMedianCad.toFixed(2)} Canada median. Watching for drops.`;
  } else {
    verdict = `${allValid.length} Canada listing(s) analyzed · Watching for price drops.`;
  }

  return {
    marketMedianCad,
    lowestLandedCad,
    stealCount,
    listingCount: allValid.length,
    verdict,
    listings: allValid,
  };
}

let cachedBrowseToken: { token: string; expiresAt: number } | null = null;

export async function searchEbayBrowseApi(
  hunt: Pick<
    EbayHunt,
    "query" | "includeKeywords" | "excludeKeywords" | "canadaOnly" | "conditionFilter" | "buyingFormat" | "targetPrice"
  >,
  credentials: { clientId: string; clientSecret: string },
  fetchImpl: FetchLike = fetch,
): Promise<RawEbaySearchListing[]> {
  const now = Date.now();
  let token = cachedBrowseToken && cachedBrowseToken.expiresAt > now + 30_000 ? cachedBrowseToken.token : null;

  if (!token) {
    const basic = Buffer.from(`${credentials.clientId}:${credentials.clientSecret}`).toString("base64");
    const tokenRes = await fetchImpl("https://api.ebay.com/identity/v1/oauth2/token", {
      method: "POST",
      headers: {
        authorization: `Basic ${basic}`,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "https://api.ebay.com/oauth/api_scope",
      }),
      signal: AbortSignal.timeout(12000),
    });
    if (!tokenRes.ok) {
      throw new Error(`eBay OAuth failed (HTTP ${tokenRes.status})`);
    }
    const tokenData = (await tokenRes.json()) as { access_token?: string; expires_in?: number };
    if (!tokenData.access_token) {
      throw new Error("eBay OAuth response missing access_token");
    }
    token = tokenData.access_token;
    cachedBrowseToken = {
      token,
      expiresAt: now + Math.max(60, Number(tokenData.expires_in ?? 7200)) * 1000,
    };
  }

  const filters: string[] = [];
  if (hunt.canadaOnly) {
    filters.push("itemLocationCountry:CA");
    filters.push("deliveryCountry:CA");
  }
  const condFilter = CONDITION_BROWSE_IDS[hunt.conditionFilter];
  if (condFilter) {
    filters.push(`conditionIds:${condFilter}`);
  }
  if (hunt.buyingFormat === "bin") {
    filters.push("buyingOptions:{FIXED_PRICE}");
  } else if (hunt.buyingFormat === "auction") {
    filters.push("buyingOptions:{AUCTION}");
  }

  const params = new URLSearchParams({
    q: hunt.query,
    limit: "40",
    sort: "price",
  });
  if (filters.length > 0) {
    params.set("filter", filters.join(","));
  }

  const searchRes = await fetchImpl(
    `https://api.ebay.com/buy/browse/v1/item_summary/search?${params.toString()}`,
    {
      headers: {
        authorization: `Bearer ${token}`,
        "X-EBAY-C-MARKETPLACE-ID": "EBAY_CA",
        accept: "application/json",
      },
      signal: AbortSignal.timeout(12000),
    },
  );
  if (!searchRes.ok) {
    throw new Error(`eBay Browse search failed (HTTP ${searchRes.status})`);
  }

  const payload = (await searchRes.json()) as {
    itemSummaries?: Array<{
      itemId?: string;
      legacyItemId?: string;
      title?: string;
      itemWebUrl?: string;
      image?: { imageUrl?: string };
      condition?: string;
      buyingOptions?: string[];
      price?: { value?: string; currency?: string };
      itemLocation?: { country?: string; city?: string; stateOrProvince?: string };
      shippingOptions?: Array<{
        shippingCost?: { value?: string };
        importCharges?: { value?: string };
        shippingCostType?: string;
      }>;
    }>;
  };

  const results: RawEbaySearchListing[] = [];
  for (const row of payload.itemSummaries ?? []) {
    const idMatch =
      row.legacyItemId?.match(/^(\d{9,15})$/) ??
      row.itemId?.match(/(\d{9,15})/) ??
      row.itemWebUrl?.match(/\/itm\/(?:[^/]+\/)?(\d{9,15})/);
    if (!idMatch) continue;

    const listed = row.price?.value ? Number.parseFloat(row.price.value) : Number.NaN;
    if (!Number.isFinite(listed)) continue;

    const firstShip = row.shippingOptions?.[0];
    let shippingCost = 0;
    if (firstShip?.shippingCost?.value) {
      const s = Number.parseFloat(firstShip.shippingCost.value);
      if (Number.isFinite(s) && s > 0) shippingCost = s;
    }
    let importCharges = 0;
    if (firstShip?.importCharges?.value) {
      const imp = Number.parseFloat(firstShip.importCharges.value);
      if (Number.isFinite(imp) && imp > 0) importCharges = imp;
    }

    const country = row.itemLocation?.country?.trim().toUpperCase() || "";
    const locationParts = [
      row.itemLocation?.city?.trim(),
      row.itemLocation?.stateOrProvince?.trim(),
      country,
    ].filter(Boolean);
    const sellerLocation = locationParts.length > 0 ? locationParts.join(", ") : null;
    const isCrossBorder = Boolean(country && country !== "CA");

    const isAuction = Boolean(
      row.buyingOptions?.includes("AUCTION") && !row.buyingOptions?.includes("FIXED_PRICE"),
    );

    results.push({
      itemId: idMatch[1],
      title: row.title || "",
      url: row.itemWebUrl,
      imageUrl: row.image?.imageUrl ?? null,
      conditionLabel: row.condition ?? null,
      listingType: isAuction ? "auction" : "fixed",
      listedPrice: listed,
      shippingCost,
      importCharges,
      isCrossBorder,
      sellerLocation,
      currency: row.price?.currency || "CAD",
      isSoldComp: false,
    });
  }

  return results;
}
