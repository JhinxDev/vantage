import { roundMoney } from "../scoring.js";
import { computeAmazonAllIn, computeEbayAllIn, type TaxFeeSettingsInput } from "../tax.js";
import type {
  AmazonAllInBreakdown,
  CrossMarketLink,
  CrossMarketMatchTier,
  CrossMarketWinner,
  EbayConditionFilter,
  TrackedItem,
} from "../types.js";
import { sanitizeImageUrl, sanitizeProductTitle } from "./amazon.js";
import { matchesHuntCodeWords, type RawEbaySearchListing } from "./ebay-hunts.js";

export const DEFAULT_CROSS_MARKET_EXCLUDES = [
  "for parts",
  "parts only",
  "not working",
  "broken",
  "defective",
  "dead",
  "box only",
  "empty box",
  "manual only",
];

const CONDITION_URL_CODES: Record<EbayConditionFilter, string | null> = {
  any: null,
  new: "1000",
  open_box: "1500",
  refurbished: "2000",
  used: "3000",
};

const STOP_WORDS = new Set([
  "with", "for", "and", "the", "from", "that", "this", "your", "all", "new", "pro",
  "black", "white", "grey", "gray", "blue", "red", "green", "silver", "gold", "pink",
  "men", "mens", "women", "pack", "set", "bundle", "inch", "inches", "size", "large",
  "small", "medium", "extra", "high", "accuracy", "compact", "portable", "easy", "use",
  "built", "support", "wireless", "cordless", "rechargeable", "electric", "smart",
  "automatic", "app", "control", "edition", "upgrade", "version", "series", "single",
  "dual", "rear", "front", "include", "includes", "including", "compatible", "design",
  "ultra", "light", "heavy", "duty", "fast", "faster", "plus", "mini", "max", "super",
  "home", "office", "gaming", "computer", "computers", "monitor", "pet", "cats", "dogs",
  "cat", "dog", "car", "auto", "room", "hour", "hours", "hr", "year", "free", "matte",
  "finish", "adjustable", "safety", "lock", "near", "zero", "speed", "degree", "type",
]);

const ACCESSORY_WORDS = [
  "case only",
  "shell only",
  "cover only",
  "skin only",
  "decal",
  "sticker",
  "replacement cable",
  "replacement cord",
  "replacement earpad",
  "replacement pad",
  "ear pads",
  "earpads",
  "mouse skates",
  "grip tape",
  "keycap set",
  "keycaps only",
  "dongle only",
  "receiver only",
  "adapter only",
  "charger only",
  "power cord only",
  "lid only",
  "bowl only",
  "filter pack",
  "replacement filter",
  "replacement brush",
  "mounting bracket",
  "screen protector",
  "carrying case",
  "travel case",
  "dust cover",
  "stand only",
];

const BROKEN_CONDITION_RE = /for parts|not working|parts only|broken|defective|salvage/i;

function cleanMojibakeAndNoise(raw: string): string {
  return String(raw || "")
    .replace(/Â®|â„¢|â€“|â€”|áµ€á´¹|®|™|©/g, " ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\|/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isModelLikeToken(token: string): boolean {
  const cleaned = token.replace(/[^A-Za-z0-9]/g, "");
  if (cleaned.length < 2) return false;
  return /[A-Za-z]/.test(cleaned) && /\d/.test(cleaned);
}

export interface DerivedEbayQuery {
  query: string;
  excludeKeywords: string[];
  keyTokens: string[];
}

export function deriveEbayQueryFromAmazonTitle(title: string): DerivedEbayQuery {
  const cleaned = cleanMojibakeAndNoise(sanitizeProductTitle(title) || title);
  if (!cleaned) {
    return { query: "", excludeKeywords: [...DEFAULT_CROSS_MARKET_EXCLUDES], keyTokens: [] };
  }

  // Split at common descriptor delimiters first so trailing SEO fluff stays secondary
  const primarySegment = cleaned.split(/\s+[-–—]\s+|,\s+/)[0] || cleaned;
  const rawTokens = cleaned
    .replace(/[()]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9+.-]+$/g, ""))
    .filter((t) => t.length >= 2);

  const primaryTokens = primarySegment
    .replace(/[()]/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9+.-]+$/g, ""))
    .filter((t) => t.length >= 2);

  const selected = new Set<string>();
  const addLower = (tok: string) => selected.add(tok.toLowerCase());

  // 1. Always preserve first brand/product token
  if (primaryTokens.length > 0) {
    addLower(primaryTokens[0]);
  }

  // 2. Always preserve model / SKU tokens anywhere in first 14 words
  for (const tok of rawTokens.slice(0, 14)) {
    if (selected.size >= 6) break;
    if (isModelLikeToken(tok) && !/^(?:1080p|4k|2k|100%|150|198g|2kg|54g|52g|95|75%|24g|5\.1|2\.4g|60hz|144hz|8khz)$/i.test(tok)) {
      if (/^\d+(?:g|kg|ml|oz|ft|in|mm|cm|hr|hrs|hz|khz|psi|w|v|j|l|m)$/i.test(tok)) continue;
      if (/^\d+\.\d+(?:g|mm|v|w)?$/i.test(tok)) continue;
      addLower(tok);
    }
  }

  // 3. Fill with meaningful nouns from the primary segment
  for (const tok of primaryTokens) {
    if (selected.size >= 6) break;
    const lower = tok.toLowerCase();
    if (STOP_WORDS.has(lower)) continue;
    if (/^\d+(?:\.\d+)?(?:g|kg|ml|oz|ft|in|mm|cm|hr|hrs|hz|khz|psi|w|v|j|l|m|a|p)?$/i.test(lower)) continue;
    addLower(tok);
  }

  // 4. Fallback fill from full title if still sparse
  if (selected.size < 3) {
    for (const tok of rawTokens) {
      if (selected.size >= 5) break;
      const lower = tok.toLowerCase();
      if (STOP_WORDS.has(lower) || lower.length < 3) continue;
      addLower(tok);
    }
  }

  // Re-emit picked tokens in natural title word order (e.g. "Razer Viper V3 SE Mouse")
  const picked: string[] = [];
  const emitted = new Set<string>();
  for (const tok of rawTokens) {
    const lower = tok.toLowerCase();
    if (selected.has(lower) && !emitted.has(lower)) {
      emitted.add(lower);
      picked.push(tok);
    }
  }

  let query = picked.join(" ");
  if (query.length > 64) {
    query = query.slice(0, 64).replace(/\s+\S*$/, "").trim();
  }

  const keyTokens = picked
    .map((t) => t.toLowerCase())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));

  return {
    query: query || cleaned.slice(0, 48).trim(),
    excludeKeywords: [...DEFAULT_CROSS_MARKET_EXCLUDES],
    keyTokens,
  };
}

export function buildEbayCompareSearchUrl(
  amazonItemId: number,
  link: Pick<CrossMarketLink, "query" | "canadaOnly" | "conditionFilter" | "buyingFormat">,
  options: { soldComps?: boolean; includeCompareTag?: boolean } = {},
): string {
  const params = new URLSearchParams();
  params.set("_nkw", link.query.trim());
  if (link.canadaOnly) {
    params.set("LH_PrefLoc", "1");
  }
  const condCode = CONDITION_URL_CODES[link.conditionFilter];
  if (condCode) {
    params.set("LH_ItemCondition", condCode);
  }
  if (link.buyingFormat === "bin") {
    params.set("LH_BIN", "1");
  } else if (link.buyingFormat === "auction") {
    params.set("LH_Auction", "1");
  }
  if (options.soldComps) {
    params.set("LH_Complete", "1");
    params.set("LH_Sold", "1");
    params.set("_sop", "13");
  } else {
    params.set("_sop", "15");
  }
  if (options.includeCompareTag !== false) {
    params.set("vantage_compare", String(amazonItemId));
  }
  return `https://www.ebay.ca/sch/i.html?${params.toString()}`;
}

function computeMedian(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? roundMoney((sorted[mid - 1] + sorted[mid]) / 2)
    : roundMoney(sorted[mid]);
}

function extractMatchTokens(query: string, amazonTitle: string): string[] {
  const fromQuery = cleanMojibakeAndNoise(query)
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ""))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  if (fromQuery.length > 0) return [...new Set(fromQuery)];
  return deriveEbayQueryFromAmazonTitle(amazonTitle).keyTokens;
}

function computeRelevanceScore(candidateTitle: string, keyTokens: string[]): number {
  if (keyTokens.length === 0) return 60;
  const lower = cleanMojibakeAndNoise(candidateTitle).toLowerCase();
  let matched = 0;
  let modelMatched = false;
  let hasModelToken = false;

  for (const token of keyTokens) {
    const isModel = isModelLikeToken(token);
    if (isModel) hasModelToken = true;
    if (lower.includes(token)) {
      matched += 1;
      if (isModel) modelMatched = true;
    }
  }

  let score = (matched / keyTokens.length) * 85;
  if (hasModelToken && modelMatched) {
    score += 15;
  } else if (hasModelToken && !modelMatched && matched > 0) {
    score -= 10;
  }
  return Math.max(0, Math.min(100, Math.round(score)));
}

function isLikelyAccessoryMismatch(
  amazonTitle: string,
  amazonPrice: number | null,
  listingTitle: string,
  listingPrice: number,
): boolean {
  if (amazonPrice === null || amazonPrice < 40) return false;
  if (listingPrice >= amazonPrice * 0.25) return false;
  const lowerListing = listingTitle.toLowerCase();
  const lowerAmazon = amazonTitle.toLowerCase();
  for (const phrase of ACCESSORY_WORDS) {
    if (lowerListing.includes(phrase) && !lowerAmazon.includes(phrase)) {
      return true;
    }
  }
  return false;
}

function matchesConditionFilter(
  filter: EbayConditionFilter,
  conditionLabel: string | null,
): boolean {
  if (conditionLabel && BROKEN_CONDITION_RE.test(conditionLabel)) {
    return false;
  }
  if (filter === "any") return true;
  if (!conditionLabel) return true;
  const lower = conditionLabel.toLowerCase();
  if (filter === "new") {
    return !/used|pre-owned|open box|refurbished|renewed/i.test(lower);
  }
  if (filter === "open_box") {
    return /open box|opened/i.test(lower);
  }
  if (filter === "refurbished") {
    return /refurbished|renewed|reconditioned/i.test(lower);
  }
  if (filter === "used") {
    return /used|pre-owned|good|very good|acceptable|like new/i.test(lower);
  }
  return true;
}

export interface EvaluatedCrossMarketListing {
  externalId: string;
  title: string;
  url: string;
  imageUrl: string | null;
  conditionLabel: string | null;
  listingType: "fixed" | "auction";
  listedPrice: number;
  shippingCost: number;
  importCharges: number;
  estimatedTax: number;
  allInPrice: number;
  currency: string;
  isCrossBorder: boolean;
  sellerLocation: string | null;
  relevanceScore: number;
  savingsVsAmazonCad: number | null;
  savingsVsAmazonPct: number | null;
  savingsVsNormalCad: number | null;
  savingsVsNormalPct: number | null;
  dealScore: number;
  dealTier: CrossMarketMatchTier;
  reasons: string[];
}

export interface EvaluatedCrossMarketResult {
  amazonBreakdown: AmazonAllInBreakdown;
  amazonAllInCad: number | null;
  bestEbayAllInCad: number | null;
  ebayMedianAllInCad: number | null;
  normalReferenceAllInCad: number | null;
  winner: CrossMarketWinner;
  savingsCad: number | null;
  savingsPct: number | null;
  bestMatchScore: number;
  bestMatchTier: CrossMarketMatchTier | null;
  matchCount: number;
  verdict: string;
  matches: EvaluatedCrossMarketListing[];
}

export function evaluateCrossMarketMatches(
  amazonItem: TrackedItem,
  link: Pick<
    CrossMarketLink,
    "query" | "includeKeywords" | "excludeKeywords" | "conditionFilter" | "buyingFormat"
  >,
  rawListings: RawEbaySearchListing[],
  settings: TaxFeeSettingsInput,
): EvaluatedCrossMarketResult {
  const amazonBreakdown = computeAmazonAllIn(amazonItem, settings);
  const amazonAllIn = amazonBreakdown.allInPrice;
  const keyTokens = extractMatchTokens(link.query, amazonItem.title);
  const deduped = new Map<string, EvaluatedCrossMarketListing>();

  for (const raw of rawListings) {
    if (raw.isSoldComp) continue;
    const itemId = String(raw.itemId ?? "").trim();
    if (!/^\d{9,15}$/.test(itemId)) continue;
    if (deduped.has(itemId)) continue;

    const cleanTitle = sanitizeProductTitle(raw.title || "");
    if (!cleanTitle) continue;
    if (!matchesHuntCodeWords(cleanTitle, link.includeKeywords, link.excludeKeywords)) continue;

    const conditionLabel = raw.conditionLabel ? raw.conditionLabel.trim() : null;
    if (!matchesConditionFilter(link.conditionFilter, conditionLabel)) continue;

    if (raw.listedPrice === null || !Number.isFinite(raw.listedPrice) || raw.listedPrice <= 0) {
      continue;
    }

    const listingType: "fixed" | "auction" = raw.listingType === "auction" ? "auction" : "fixed";
    if (link.buyingFormat === "bin" && listingType !== "fixed") continue;
    if (link.buyingFormat === "auction" && listingType !== "auction") continue;

    if (
      isLikelyAccessoryMismatch(
        amazonItem.title,
        amazonItem.effectivePrice ?? amazonItem.listedPrice,
        cleanTitle,
        raw.listedPrice,
      )
    ) {
      continue;
    }

    const relevanceScore = computeRelevanceScore(cleanTitle, keyTokens);
    if (keyTokens.length > 0 && relevanceScore < 20) continue;

    const sellerLocation = raw.sellerLocation ? raw.sellerLocation.trim() : null;
    const isCrossBorder =
      raw.isCrossBorder !== undefined
        ? Boolean(raw.isCrossBorder)
        : Boolean(sellerLocation && !/\b(?:canada|ca)\b/i.test(sellerLocation));

    const ebayBreakdown = computeEbayAllIn(
      {
        listedPrice: raw.listedPrice,
        shippingCost: raw.shippingCost,
        importCharges: raw.importCharges,
        isCrossBorder,
      },
      settings,
    );

    if (ebayBreakdown.allInPrice <= 0) continue;

    deduped.set(itemId, {
      externalId: itemId,
      title: cleanTitle,
      url: raw.url && raw.url.startsWith("http") ? raw.url : `https://www.ebay.ca/itm/${itemId}`,
      imageUrl: sanitizeImageUrl(raw.imageUrl),
      conditionLabel,
      listingType,
      listedPrice: ebayBreakdown.listedPrice,
      shippingCost: ebayBreakdown.shipping,
      importCharges: ebayBreakdown.importCharges,
      estimatedTax: ebayBreakdown.estimatedTax,
      allInPrice: ebayBreakdown.allInPrice,
      currency: raw.currency || "CAD",
      isCrossBorder,
      sellerLocation,
      relevanceScore,
      savingsVsAmazonCad: null,
      savingsVsAmazonPct: null,
      savingsVsNormalCad: null,
      savingsVsNormalPct: null,
      dealScore: 0,
      dealTier: "amazon_wins",
      reasons: [],
    });
  }

  const allValid = [...deduped.values()];
  const medianPool = allValid.filter((m) => m.allInPrice >= 5).map((m) => m.allInPrice);
  const ebayMedianAllInCad = computeMedian(medianPool);

  // Normal all-in reference anchors against Amazon 90d/Camel baseline when available,
  // otherwise falls back to the higher of current Amazon all-in and eBay Canada median.
  let normalReferenceAllIn: number | null = amazonBreakdown.normalReferenceAllIn;
  if (normalReferenceAllIn === null || normalReferenceAllIn <= 0) {
    const candidates = [amazonAllIn, ebayMedianAllInCad].filter(
      (v): v is number => v !== null && Number.isFinite(v) && v > 0,
    );
    normalReferenceAllIn = candidates.length > 0 ? roundMoney(Math.max(...candidates)) : null;
  } else if (
    amazonAllIn !== null &&
    amazonItem.median90d === null &&
    amazonItem.camelAvg90d === null &&
    ebayMedianAllInCad !== null &&
    ebayMedianAllInCad > normalReferenceAllIn
  ) {
    normalReferenceAllIn = ebayMedianAllInCad;
  }

  const targetAllIn =
    amazonItem.targetPrice !== null && Number.isFinite(amazonItem.targetPrice) && amazonItem.targetPrice > 0
      ? roundMoney(amazonItem.targetPrice * (1 + amazonBreakdown.taxRatePct / 100))
      : null;

  for (const m of allValid) {
    const reasons: string[] = [];
    let score = 0;

    const savingsVsAmazonCad =
      amazonAllIn !== null ? roundMoney(amazonAllIn - m.allInPrice) : null;
    const savingsVsAmazonPct =
      amazonAllIn !== null && amazonAllIn > 0 && savingsVsAmazonCad !== null
        ? roundMoney((savingsVsAmazonCad / amazonAllIn) * 100)
        : null;

    const savingsVsNormalCad =
      normalReferenceAllIn !== null ? roundMoney(normalReferenceAllIn - m.allInPrice) : null;
    const savingsVsNormalPct =
      normalReferenceAllIn !== null && normalReferenceAllIn > 0 && savingsVsNormalCad !== null
        ? roundMoney((savingsVsNormalCad / normalReferenceAllIn) * 100)
        : null;

    m.savingsVsAmazonCad = savingsVsAmazonCad;
    m.savingsVsAmazonPct = savingsVsAmazonPct;
    m.savingsVsNormalCad = savingsVsNormalCad;
    m.savingsVsNormalPct = savingsVsNormalPct;

    const targetHit = targetAllIn !== null && m.allInPrice <= targetAllIn;
    if (targetHit && targetAllIn !== null) {
      score += 45;
      reasons.push(`Below target all-in (~CA$${targetAllIn.toFixed(2)})`);
    }

    if (savingsVsNormalPct !== null) {
      if (savingsVsNormalPct >= 30) {
        score += 45;
        reasons.push(`${savingsVsNormalPct.toFixed(0)}% below normal all-in`);
      } else if (savingsVsNormalPct >= 22) {
        score += 36;
        reasons.push(`${savingsVsNormalPct.toFixed(0)}% below normal all-in`);
      } else if (savingsVsNormalPct >= 15) {
        score += 26;
        reasons.push(`${savingsVsNormalPct.toFixed(0)}% below normal all-in`);
      } else if (savingsVsNormalPct >= 10) {
        score += 15;
        reasons.push(`${savingsVsNormalPct.toFixed(0)}% below normal all-in`);
      }
    }

    const ebayBeatsAmazon =
      savingsVsAmazonCad !== null ? savingsVsAmazonCad > 0.01 : true;

    if (savingsVsAmazonPct !== null) {
      if (savingsVsAmazonPct >= 20) {
        score += 30;
        reasons.push(`${savingsVsAmazonPct.toFixed(0)}% cheaper than Amazon all-in`);
      } else if (savingsVsAmazonPct >= 12) {
        score += 22;
        reasons.push(`${savingsVsAmazonPct.toFixed(0)}% cheaper than Amazon all-in`);
      } else if (savingsVsAmazonPct >= 5) {
        score += 12;
        reasons.push(`${savingsVsAmazonPct.toFixed(0)}% cheaper than Amazon all-in`);
      } else if (savingsVsAmazonCad !== null && savingsVsAmazonCad > 0.01) {
        score += 5;
        reasons.push(`CA$${savingsVsAmazonCad.toFixed(2)} less than Amazon`);
      } else {
        score -= 25;
        reasons.push("Amazon all-in is cheaper");
      }
    }

    if (ebayMedianAllInCad !== null && ebayMedianAllInCad > 0) {
      const pctBelowEbayMed = ((ebayMedianAllInCad - m.allInPrice) / ebayMedianAllInCad) * 100;
      if (pctBelowEbayMed >= 20) {
        score += 18;
        reasons.push(`${pctBelowEbayMed.toFixed(0)}% below eBay median`);
      } else if (pctBelowEbayMed >= 10) {
        score += 10;
        reasons.push(`${pctBelowEbayMed.toFixed(0)}% below eBay median`);
      }
    }

    const condLower = (m.conditionLabel || "").toLowerCase();
    if (/brand new|^new\b/.test(condLower)) {
      score += 6;
    } else if (/open box/.test(condLower)) {
      score += 4;
    } else if (/refurbished|renewed/.test(condLower)) {
      score += 2;
    }

    if (m.shippingCost === 0) {
      score += 3;
      reasons.push("Free shipping");
    }
    if (!m.isCrossBorder) {
      score += 4;
      reasons.push("Canada seller");
    }

    const dealScore = Math.max(0, Math.min(100, Math.round(score)));
    const goodVsNormal = (savingsVsNormalPct ?? 0) >= 15 || targetHit;
    const avoidsPennyAuction = m.listingType === "fixed" || m.allInPrice >= 15;

    let dealTier: CrossMarketMatchTier = "amazon_wins";
    if (!ebayBeatsAmazon) {
      dealTier = "amazon_wins";
    } else if ((dealScore >= 80 || targetHit) && goodVsNormal && avoidsPennyAuction) {
      dealTier = "steal";
    } else if (dealScore >= 65) {
      dealTier = "strong";
    } else {
      dealTier = "cheaper";
    }

    m.dealScore = dealScore;
    m.dealTier = dealTier;
    m.reasons = reasons.length > 0 ? reasons : ["Compared all-in"];
  }

  const tierOrder: Record<CrossMarketMatchTier, number> = {
    steal: 0,
    strong: 1,
    cheaper: 2,
    amazon_wins: 3,
  };

  allValid.sort((a, b) => {
    if (tierOrder[a.dealTier] !== tierOrder[b.dealTier]) {
      return tierOrder[a.dealTier] - tierOrder[b.dealTier];
    }
    if (a.allInPrice !== b.allInPrice) {
      return a.allInPrice - b.allInPrice;
    }
    return b.relevanceScore - a.relevanceScore;
  });

  const best = allValid[0] ?? null;
  let winner: CrossMarketWinner = "pending";
  let savingsCad: number | null = null;
  let savingsPct: number | null = null;
  let verdict: string;

  if (!best) {
    verdict = `No matching eBay Canada listings found for "${link.query}". Adjust keywords or scan again.`;
  } else if (amazonAllIn === null) {
    winner = "ebay";
    verdict = `Best eBay all-in CA$${best.allInPrice.toFixed(2)}. Waiting for Amazon price to compare.`;
  } else {
    const diff = roundMoney(amazonAllIn - best.allInPrice);
    if (diff > 0.01) {
      winner = "ebay";
      savingsCad = diff;
      savingsPct = amazonAllIn > 0 ? roundMoney((diff / amazonAllIn) * 100) : null;
      verdict =
        best.dealTier === "steal"
          ? `eBay steal! CA$${best.allInPrice.toFixed(2)} all-in beats Amazon by CA$${diff.toFixed(2)} (${(savingsPct ?? 0).toFixed(0)}%)`
          : `eBay cheaper at CA$${best.allInPrice.toFixed(2)} all-in (saves CA$${diff.toFixed(2)} vs Amazon)`;
    } else if (diff < -0.01) {
      winner = "amazon";
      savingsCad = roundMoney(Math.abs(diff));
      savingsPct = best.allInPrice > 0 ? roundMoney((Math.abs(diff) / best.allInPrice) * 100) : null;
      verdict = `Amazon wins at CA$${amazonAllIn.toFixed(2)} all-in (CA$${Math.abs(diff).toFixed(2)} less than best eBay)`;
    } else {
      winner = "tie";
      savingsCad = 0;
      savingsPct = 0;
      verdict = `Tie all-in at CA$${amazonAllIn.toFixed(2)}. Amazon offers Prime/returns advantage.`;
    }
  }

  return {
    amazonBreakdown,
    amazonAllInCad: amazonAllIn,
    bestEbayAllInCad: best ? best.allInPrice : null,
    ebayMedianAllInCad,
    normalReferenceAllInCad: normalReferenceAllIn,
    winner,
    savingsCad,
    savingsPct,
    bestMatchScore: best ? best.dealScore : 0,
    bestMatchTier: best ? best.dealTier : null,
    matchCount: allValid.length,
    verdict,
    matches: allValid,
  };
}
