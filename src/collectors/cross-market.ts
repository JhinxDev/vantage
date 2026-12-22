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
  "no dongle",
  "no receiver",
  "read cond",
  "read description",
  "as is",
  "as-is",
  "untested",
];

const CONDITION_URL_CODES: Record<EbayConditionFilter, string | null> = {
  any: null,
  new: "1000",
  open_box: "1500",
  refurbished: "2000",
  used: "3000",
};

// Note: "pro" is intentionally NOT a stop word because it distinguishes real product tiers (e.g. Viper V3 Pro vs Viper V3).
const STOP_WORDS = new Set([
  "with", "for", "and", "the", "from", "that", "this", "your", "all", "new",
  "black", "white", "grey", "gray", "blue", "red", "green", "silver", "gold", "pink",
  "metal", "taupe", "colour", "color", "men", "mens", "women", "pack", "set", "bundle",
  "inch", "inches", "size", "large", "small", "medium", "extra", "high", "accuracy",
  "compact", "portable", "easy", "use", "built", "support", "wireless", "cordless",
  "rechargeable", "electric", "smart", "automatic", "app", "control", "edition",
  "upgrade", "version", "series", "single", "dual", "rear", "front", "include",
  "includes", "including", "compatible", "design", "ultra", "light", "lightweight",
  "heavy", "duty", "fast", "faster", "plus", "mini", "max", "super", "home", "office",
  "gaming", "computer", "computers", "pet", "cats", "dogs", "cat", "dog", "car",
  "auto", "room", "hour", "hours", "hr", "year", "free", "matte", "finish",
  "adjustable", "safety", "lock", "near", "zero", "speed", "degree", "type",
  "perfect", "more", "fit", "larger", "backlit", "quiet", "motor", "soothing",
  "digital", "panel", "visible", "gently", "removes", "loose", "undercoat", "massage",
  "rapid", "trigger", "latency", "actuation", "programmable", "controls", "polling",
  "rate", "optical", "sensor", "switches", "battery", "charging", "operation",
  "aluminium", "aluminum", "alloy", "touchpad", "tablet", "ipad", "android", "windows",
  "mac", "pc", "xbox", "ps4", "ps5", "mobile", "indoor", "drinking", "dispenser",
  "prevents", "food", "stealing", "layer", "freshness", "protection", "scheduled",
  "meals", "monitoring", "tray", "stainless", "steel", "burrs", "retention", "magnetic",
  "outlet", "anti", "static", "dosing", "cups", "vacuum", "storage", "led", "mom", "gift",
  "wheelchair", "handle", "non", "slip", "backing", "butt", "pillow", "pressure", "relief",
  "chair", "vitamin", "sea", "kelp", "essential", "oil", "cup", "shut", "off", "surge",
  "overload", "outlets", "strips", "cabinets", "self", "stand", "deluxe", "bench",
  "t-shirts", "sweatshirts", "blankets", "pillows", "tool", "device", "lcd", "display",
  "switching", "bubble", "level", "speakers", "settings", "band", "wifi", "wi-fi",
  "tanks", "kitchen", "one", "handed", "refillable", "materials", "malterials", "fdm",
  "printers", "printer", "3d", "printing", "share", "ports", "desktop", "controller",
  "cables", "cable", "balls", "ball", "bike", "wheels", "motorcycles", "cars", "cleaning",
  "hyperswap", "kailh", "tri", "mode", "snap", "tap", "dks", "rgb", "lightbox", "web",
  "driver", "gamer", "hdr", "usb", "type-c", "mini-hdmi", "hdmi", "fhd", "ips",
]);

const GENERIC_OPENING_TOKENS = new Set([
  "cat", "dog", "pet", "portable", "wireless", "cordless", "smart", "automatic",
  "extra", "large", "small", "mini", "universal", "electric", "rechargeable",
  "adjustable", "premium", "professional", "heavy", "new", "digital", "compact",
  "fast", "dual", "single", "ultra", "matte", "black", "white", "metal", "brass",
  "pack", "set", "10", "12", "15", "16",
]);

const MULTI_WORD_BRANDS = [
  "attack shark",
  "cooler master",
  "turtle beach",
  "hyper x",
  "audio technica",
  "western digital",
  "fractal design",
  "steel series",
  "black decker",
  "kitchen aid",
];

// Distinctive product-line / model family tokens that lock exact item identity
const KNOWN_SERIES_TOKENS = new Set([
  "viper", "deathadder", "basilisk", "naga", "cobra", "huntsman", "blackwidow", "atheris", "orochi",
  "easypress", "maker", "explore", "joy",
  "dockstream", "granary", "polar", "rfid",
  "artemis", "casiotone", "privia",
  "kvm", "pdu", "he", "pro",
]);

const CORE_TYPE_TOKENS = [
  "mouse", "keyboard", "monitor", "humidifier", "fountain", "feeder",
  "press", "inflator", "compressor", "duster", "blower", "filament",
  "switch", "torch", "grinder", "cushion", "brush", "gel", "measure",
  "pdu", "router", "headset", "microphone", "camera", "speaker", "ssd",
  "drive", "controller", "webcam", "printer", "laptop", "tablet",
];

const DEFECT_WARNING_PHRASES = [
  "no dongle",
  "no receiver",
  "no charger",
  "no adapter",
  "no power",
  "no cord",
  "no cable",
  "no remote",
  "missing ",
  "read cond",
  "read desc",
  "see desc",
  "as is",
  "as-is",
  "untested",
  "for parts",
  "parts only",
  "not working",
  "broken",
  "defective",
  "damaged",
  "cracked",
  "salvage",
  "faulty",
  "does not work",
  "won't turn on",
  "box only",
  "empty box",
  "manual only",
  "shell only",
];

// Universal accessory, consumable, and wrong-subproduct terms rejected whenever absent from Amazon title
const ACCESSORY_OR_SUBPRODUCT_PHRASES = [
  "filter",
  "filters",
  "refill",
  "refills",
  "3d pen",
  "vinyl",
  "htv",
  "iron-on",
  "iron on",
  "smart iron",
  "air chuck",
  "hose adapter",
  "hose only",
  "splitter",
  "after shave",
  "aftershave",
  "deshedding glove",
  "grooming glove",
  "glove",
  "replacement",
  "mouse skates",
  "skates",
  "grip tape",
  "keycap",
  "keycaps",
  "dongle only",
  "receiver only",
  "case only",
  "cover only",
  "stand only",
  "mat only",
  "cable only",
  "cord only",
  "adapter only",
  "charger only",
  "bowl only",
  "lid only",
  "tray only",
  "mounting bracket",
  "screen protector",
  "carrying case",
  "travel case",
  "dust cover",
  "remote control",
  "air mouse",
  "fly mouse",
  "sticker",
  "decal",
  "skin only",
  "earpad",
  "earpads",
  "ear pad",
  "splash shield",
  "spill guard",
  "guard cover",
  "drip tray",
  "water tray",
  "mat only",
  "foam pump",
  "venus",
];

// Variant/size modifiers that indicate a DIFFERENT product model when absent from the Amazon title
const CONFLICTING_VARIANT_WORDS = ["mini", "lite", "nano", "micro", "pocket", "compact"];

const BROKEN_CONDITION_RE = /for parts|not working|parts only|broken|defective|salvage/i;

// Tokens that look alphanumeric (letters + digits) but are actually specs/units, NOT model SKUs
const SPEC_TOKEN_RE = /^(?:\d+(?:\.\d+)?(?:g|kg|mg|ml|oz|lb|lbs|ft|in|mm|cm|m|hr|hrs|h|hz|khz|mhz|ghz|psi|w|v|vac|a|ma|mah|j|l|k|d|dpi|rpm|ms|fps|bit|gb|tb|mb|kb|p|x|u|mm|key|keys|way|pack|pc|pcs|pk|yr|yrs|cm|nm|db|lm)|[248]k|1080p|1440p|2160p|720p|480p|2k|4k|8k|5g|2\.4g|5\.1|bt5|usb[234]|gen\d|b\d{1,2}|[1-9]x[1-9]|1[0-9]x1[0-9]|4k\d+hz|v\d\.\d|\d+-\d+mm)$/i;

const VERSION_TOKEN_RE = /^v(\d+)$/i;

function cleanMojibakeAndNoise(raw: string): string {
  return String(raw || "")
    .replace(/Â®|â„¢|â€“|â€”|áµ€á´¹|®|™|©/g, " ")
    .replace(/[^\x20-\x7E]/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/[|,/+;:@"]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeAlnum(token: string): string {
  return token.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function tokenizeClean(text: string): string[] {
  return cleanMojibakeAndNoise(text)
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9-]+$/g, ""))
    .filter((t) => t.length >= 2);
}

function isTrueSpecToken(token: string): boolean {
  const lower = token.toLowerCase().replace(/[^a-z0-9.-]/g, "");
  if (!lower) return true;
  if (SPEC_TOKEN_RE.test(lower)) return true;
  if (/^\d+(?:\.\d+)?$/.test(lower)) return true;
  if (/^\d+-(?:key|in|ft|pack|way|speed|layer|port|pack|piece|pc|watt|volt|inch|mm|cm|hr|hour)$/i.test(lower)) return true;
  if (/^\d+(?:ma|mah|mm|cm|kg|ml|oz|lb|lbs|ft|in|psi|hz|khz|ghz|rpm|dpi|vac|db|w|v|a|j|l|g|m|k|p|u)$/i.test(lower)) return true;
  if (/^[0-9]+x$/i.test(lower)) return true;
  return false;
}

function isModelSkuToken(token: string): boolean {
  const clean = token.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9-]+$/g, "");
  const alnum = normalizeAlnum(clean);
  if (alnum.length < 3 || alnum.length > 16) return false;
  if (!/[a-z]/.test(alnum) || !/\d/.test(alnum)) return false;
  if (isTrueSpecToken(clean)) return false;
  if (VERSION_TOKEN_RE.test(alnum)) return false; // Handle v1/v2/v3 separately
  if (/^(?:s\d{1,2}|i\d|m\d)$/i.test(alnum)) return false;
  return true;
}

function isStrongModelSku(token: string): boolean {
  const alnum = normalizeAlnum(token);
  if (alnum.length < 4) return false;
  if (!isModelSkuToken(token)) return false;
  // Require at least 2 digits or 2+ letters with 2+ digits/length >= 5 for unique SKU status
  const digitCount = (alnum.match(/\d/g) || []).length;
  return alnum.length >= 5 || digitCount >= 2;
}

function hasWordMatch(haystackLower: string, needleLower: string): boolean {
  const normNeedle = needleLower.trim();
  if (!normNeedle) return false;
  const escaped = normNeedle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i").test(haystackLower);
}

function hasSkuMatch(haystackLower: string, sku: string): boolean {
  const normSku = normalizeAlnum(sku);
  if (!normSku) return false;
  if (hasWordMatch(haystackLower, sku.toLowerCase())) return true;
  // Match SKU with hyphens/spaces removed (e.g. "lk-s450" matches "lks450" or "lk s450")
  const normHaystack = haystackLower.replace(/[^a-z0-9]+/g, "");
  if (normSku.length >= 4 && normHaystack.includes(normSku)) return true;
  // Also match hyphenated token split by space (e.g. "lk-s450" -> "lk s450")
  if (sku.includes("-")) {
    const spaced = sku.toLowerCase().replace(/-/g, "\\s*");
    if (new RegExp(`(?:^|[^a-z0-9])${spaced}(?:$|[^a-z0-9])`, "i").test(haystackLower)) {
      return true;
    }
  }
  return false;
}

export interface ProductIdentity {
  brand: string | null;
  brandTokens: string[];
  modelTokens: string[];
  strongSkus: string[];
  versionTokens: string[];
  seriesTokens: string[];
  coreTypeTokens: string[];
  genericOnly: boolean;
  summaryLabel: string;
}

export function extractProductIdentity(title: string): ProductIdentity {
  const cleanedTitle = sanitizeProductTitle(title) || title;
  const tokens = tokenizeClean(cleanedTitle);
  const lowerTitle = cleanMojibakeAndNoise(cleanedTitle).toLowerCase();

  // 1. Brand detection
  let brand: string | null = null;
  let brandTokens: string[] = [];

  for (const mwb of MULTI_WORD_BRANDS) {
    if (lowerTitle.startsWith(mwb + " ") || lowerTitle === mwb) {
      brand = mwb;
      brandTokens = mwb.split(" ");
      break;
    }
  }

  if (!brand && tokens.length > 0) {
    const first = tokens[0].toLowerCase();
    // Prefer "GilletteLabs" when present right after "Gillette ... by GilletteLabs"
    const labsMatch = lowerTitle.match(/\bby\s+([a-z][a-z0-9]{4,})\b/);
    if (labsMatch && first.startsWith("gillette")) {
      brand = first;
      brandTokens = [first];
    } else if (!GENERIC_OPENING_TOKENS.has(first) && !/^\d/.test(first) && first.length >= 2) {
      brand = tokens[0].toLowerCase();
      brandTokens = [brand];
    }
  }

  const genericOnly = brand === null;

  // 2. Model / SKU tokens and Version tokens (e.g. V3)
  const modelTokens: string[] = [];
  const strongSkus: string[] = [];
  const versionTokens: string[] = [];
  const seenModel = new Set<string>();

  for (const tok of tokens.slice(0, 16)) {
    const lower = tok.toLowerCase();
    if (VERSION_TOKEN_RE.test(lower)) {
      if (!versionTokens.includes(lower)) versionTokens.push(lower);
      continue;
    }
    if (brandTokens.includes(lower)) continue;
    if (isModelSkuToken(tok)) {
      const norm = normalizeAlnum(tok);
      if (!seenModel.has(norm)) {
        seenModel.add(norm);
        modelTokens.push(tok);
        if (isStrongModelSku(tok)) {
          strongSkus.push(tok);
        }
      }
    }
  }

  // 3. Distinctive series/product-line tokens (within first 10 words)
  const seriesTokens: string[] = [];
  const seenSeries = new Set<string>();
  const addSeries = (t: string) => {
    const l = t.toLowerCase();
    if (seenSeries.has(l) || brandTokens.includes(l)) return;
    seenSeries.add(l);
    seriesTokens.push(l);
  };

  for (const tok of tokens.slice(0, 10)) {
    const l = tok.toLowerCase();
    if (KNOWN_SERIES_TOKENS.has(l)) {
      addSeries(l);
    }
  }
  // If brand exists and token right after brand is a distinctive non-stop, non-spec capitalized word (e.g. "EasyPress", "Artemis", "Dockstream"), keep it
  if (brand && tokens.length > brandTokens.length) {
    const nextIdx = brandTokens.length;
    const candidate = tokens[nextIdx];
    const candLower = candidate.toLowerCase();
    if (
      candLower.length >= 3 &&
      !STOP_WORDS.has(candLower) &&
      !CORE_TYPE_TOKENS.includes(candLower) &&
      !isTrueSpecToken(candidate) &&
      !isModelSkuToken(candidate) &&
      !VERSION_TOKEN_RE.test(candLower) &&
      !/^[a-z]{2}$/.test(candLower)
    ) {
      addSeries(candLower);
    }
  }

  // 4. Core product type nouns
  const coreTypeTokens: string[] = [];
  for (const typeWord of CORE_TYPE_TOKENS) {
    if (hasWordMatch(lowerTitle, typeWord)) {
      coreTypeTokens.push(typeWord);
    }
  }

  // Keep only the top 2 core types that appear earliest in the title
  coreTypeTokens.sort((a, b) => lowerTitle.indexOf(a) - lowerTitle.indexOf(b));
  const trimmedCoreTypes = coreTypeTokens.slice(0, 2);

  // Build readable identity summary label for UI transparency
  const parts: string[] = [];
  if (brand) {
    const displayBrand = brand
      .split(" ")
      .map((w) => (tokens.find((t) => t.toLowerCase() === w) ?? w))
      .join(" ");
    parts.push(`Brand "${displayBrand}"`);
  }
  if (strongSkus.length > 0) {
    parts.push(`Model "${strongSkus[0]}"`);
  } else if (modelTokens.length > 0 || versionTokens.length > 0) {
    parts.push(`Model "${[...seriesTokens.filter((s) => s !== "pro"), ...versionTokens, ...modelTokens].slice(0, 3).join(" ")}"`);
  } else if (seriesTokens.length > 0) {
    parts.push(`Line "${seriesTokens.slice(0, 2).join(" ")}"`);
  }
  if (trimmedCoreTypes.length > 0 && strongSkus.length === 0) {
    parts.push(`Type "${trimmedCoreTypes[0]}"`);
  }
  const summaryLabel =
    parts.length > 0
      ? `Strict match: ${parts.join(" · ")}`
      : `Strict match: keyword & type filter`;

  return {
    brand,
    brandTokens,
    modelTokens,
    strongSkus,
    versionTokens,
    seriesTokens,
    coreTypeTokens: trimmedCoreTypes,
    genericOnly,
    summaryLabel,
  };
}

export interface DerivedEbayQuery {
  query: string;
  excludeKeywords: string[];
  keyTokens: string[];
}

export function deriveEbayQueryFromAmazonTitle(title: string): DerivedEbayQuery {
  const cleanedTitle = sanitizeProductTitle(title) || title;
  const tokens = tokenizeClean(cleanedTitle);
  const identity = extractProductIdentity(cleanedTitle);

  if (tokens.length === 0) {
    return {
      query: "",
      excludeKeywords: [...DEFAULT_CROSS_MARKET_EXCLUDES],
      keyTokens: [],
    };
  }

  const picked: string[] = [];
  const seenLower = new Set<string>();
  const addOriginal = (raw: string) => {
    const norm = raw.toLowerCase();
    if (!norm || seenLower.has(norm)) return;
    seenLower.add(norm);
    picked.push(raw);
  };
  const findOriginal = (lower: string): string =>
    tokens.find((t) => t.toLowerCase() === lower) ?? lower;

  // Case 1: Strong Brand + Unique Model SKU (e.g., "Casio LK-S450", "Honeywell HWC778BC", "MSI Pro MP161E6", "Kiprim LD50E")
  if (identity.brand && identity.strongSkus.length > 0) {
    for (const bt of identity.brandTokens) addOriginal(findOriginal(bt));
    if (identity.seriesTokens.includes("pro") && tokens.slice(0, 4).some((t) => t.toLowerCase() === "pro")) {
      addOriginal(findOriginal("pro"));
    }
    for (const sku of identity.strongSkus.slice(0, 2)) addOriginal(sku);
    // For shorter SKUs (<=5 chars like LD50E or MF60), append 1 core type word so eBay understands the product
    if (identity.strongSkus[0].length <= 5 && identity.coreTypeTokens.length > 0) {
      addOriginal(findOriginal(identity.coreTypeTokens[0]));
    }
  } else if (identity.brand && (identity.modelTokens.length > 0 || identity.versionTokens.length > 0)) {
    // Case 2: Brand + Series + Version/Model (e.g., "Razer Viper V3 Pro SE", "Attack Shark R85 HE", "WOLFBOX MF60")
    for (const bt of identity.brandTokens) addOriginal(findOriginal(bt));
    const ordered = new Set<string>([
      ...identity.seriesTokens,
      ...identity.versionTokens,
      ...identity.modelTokens.map((m) => m.toLowerCase()),
    ]);
    // Emit in natural title order
    for (const tok of tokens.slice(0, 12)) {
      const l = tok.toLowerCase();
      if (ordered.has(l) && picked.length < 5) {
        addOriginal(tok);
      } else if (/^(?:se|he)$/i.test(l) && picked.length < 5) {
        addOriginal(tok);
      }
    }
    if (picked.length < 3 && identity.coreTypeTokens.length > 0) {
      addOriginal(findOriginal(identity.coreTypeTokens[0]));
    }
  } else {
    // Case 3: Brand + Product Line / Core Type Nouns (no spec clutter)
    for (const bt of identity.brandTokens) addOriginal(findOriginal(bt));
    for (const st of identity.seriesTokens.slice(0, 2)) addOriginal(findOriginal(st));
    if (/easypress/i.test(cleanedTitle) && /\bse\b/i.test(cleanedTitle)) {
      addOriginal("SE");
    }
    for (const ct of identity.coreTypeTokens.slice(0, 2)) {
      if (picked.length < 5) addOriginal(findOriginal(ct));
    }
    if (picked.length < 3) {
      const primarySeg = cleanMojibakeAndNoise(cleanedTitle.split(/\s+[-–—]\s+|,\s+/)[0] || cleanedTitle);
      for (const tok of primarySeg.split(/\s+/)) {
        const l = tok.toLowerCase();
        if (picked.length >= 4) break;
        if (l.length < 3 || STOP_WORDS.has(l) || isTrueSpecToken(tok)) continue;
        addOriginal(tok);
      }
    }
  }

  let query = picked.join(" ").trim();
  if (query.length > 56) {
    query = query.slice(0, 56).replace(/\s+\S*$/, "").trim();
  }

  const keyTokens = picked.map((t) => t.toLowerCase()).filter((t) => t.length >= 2);
  return {
    query: query || tokens.slice(0, 4).join(" "),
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

function hasDefectWarningNotInAmazon(amazonLower: string, listingLower: string): boolean {
  for (const phrase of DEFECT_WARNING_PHRASES) {
    if (listingLower.includes(phrase) && !amazonLower.includes(phrase)) {
      return true;
    }
  }
  return false;
}

function hasAccessoryMismatchNotInAmazon(amazonLower: string, listingLower: string): boolean {
  for (const phrase of ACCESSORY_OR_SUBPRODUCT_PHRASES) {
    const matched = phrase.includes(" ")
      ? listingLower.includes(phrase)
      : hasWordMatch(listingLower, phrase);
    if (!matched) continue;
    const inAmazon = phrase.includes(" ")
      ? amazonLower.includes(phrase)
      : hasWordMatch(amazonLower, phrase);
    if (!inAmazon) return true;
  }
  return false;
}

function extractCandidateStrongSkus(title: string): string[] {
  const out: string[] = [];
  for (const tok of tokenizeClean(title)) {
    if (isStrongModelSku(tok)) {
      out.push(normalizeAlnum(tok));
    }
  }
  return out;
}

function evaluateIdentityGate(
  identity: ProductIdentity,
  amazonTitle: string,
  amazonPrice: number | null,
  listingTitle: string,
  listingPrice: number,
): { accepted: boolean; relevanceScore: number; rejectReason?: string } {
  const amazonLower = cleanMojibakeAndNoise(amazonTitle).toLowerCase();
  const listingLower = cleanMojibakeAndNoise(listingTitle).toLowerCase();

  // Rule A: Defect & missing component ban
  if (hasDefectWarningNotInAmazon(amazonLower, listingLower)) {
    return { accepted: false, relevanceScore: 0, rejectReason: "defect_or_missing_parts" };
  }

  // Rule B: Universal accessory / consumable / wrong-subproduct ban
  if (hasAccessoryMismatchNotInAmazon(amazonLower, listingLower)) {
    return { accepted: false, relevanceScore: 0, rejectReason: "accessory_or_consumable" };
  }

  // Rule C: Mandatory brand match
  if (identity.brand) {
    const allBrandPresent = identity.brandTokens.every((bt) => hasWordMatch(listingLower, bt));
    if (!allBrandPresent) {
      return { accepted: false, relevanceScore: 0, rejectReason: "brand_mismatch" };
    }
  }

  // Rule D: Mandatory Model/SKU match + conflicting SKU rejection
  const matchedStrongSku =
    identity.strongSkus.length > 0 &&
    identity.strongSkus.some((sku) => hasSkuMatch(listingLower, sku));

  if (identity.strongSkus.length > 0) {
    const allStrongMatch = identity.strongSkus.every((sku) => hasSkuMatch(listingLower, sku));
    if (!allStrongMatch) {
      return { accepted: false, relevanceScore: 15, rejectReason: "missing_model_sku" };
    }
  } else if (identity.modelTokens.length > 0) {
    const allModelMatch = identity.modelTokens.every((tok) => hasSkuMatch(listingLower, tok));
    if (!allModelMatch) {
      return { accepted: false, relevanceScore: 20, rejectReason: "missing_model_token" };
    }
  }

  // Conflicting strong SKU guard: if Amazon has a SKU and eBay has a different model SKU without ours
  if (identity.strongSkus.length > 0) {
    const amzSkuNorms = new Set(identity.strongSkus.map(normalizeAlnum));
    const candSkus = extractCandidateStrongSkus(listingTitle);
    const hasOurs = candSkus.some((s) => amzSkuNorms.has(s));
    const hasForeign = candSkus.some((s) => !amzSkuNorms.has(s));
    if (!hasOurs && hasForeign) {
      return { accepted: false, relevanceScore: 10, rejectReason: "conflicting_sku" };
    }
  }

  // Conflicting version guard (e.g. Amazon V3 vs listing V2 or V1 without V3)
  if (identity.versionTokens.length > 0) {
    const missingVer = identity.versionTokens.some((v) => !hasWordMatch(listingLower, v));
    if (missingVer) {
      return { accepted: false, relevanceScore: 25, rejectReason: "version_mismatch" };
    }
  }

  // Rule E: Mandatory distinctive series / product-line match
  if (identity.seriesTokens.length > 0) {
    const requiredSeries = identity.seriesTokens.filter((s) => {
      // Allow "pro" to be optional ONLY when a unique strong SKU like "MP161E6" already matched verbatim
      if (s === "pro" && matchedStrongSku) return false;
      return true;
    });
    const missingSeries = requiredSeries.some((s) => !hasWordMatch(listingLower, s));
    if (missingSeries) {
      return { accepted: false, relevanceScore: 30, rejectReason: "series_mismatch" };
    }
  }

  // Rule E2: Variant edition guard (reject "Mini"/"Lite" when Amazon is full-size, and require "SE" when Amazon specifies an SE edition)
  for (const variant of CONFLICTING_VARIANT_WORDS) {
    if (hasWordMatch(listingLower, variant) && !hasWordMatch(amazonLower, variant)) {
      return { accepted: false, relevanceScore: 25, rejectReason: `conflicting_variant_${variant}` };
    }
  }
  if (
    hasWordMatch(amazonLower, "easypress") &&
    hasWordMatch(amazonLower, "se") &&
    !hasWordMatch(listingLower, "se")
  ) {
    return { accepted: false, relevanceScore: 30, rejectReason: "missing_edition_se" };
  }
  if (hasWordMatch(amazonLower, "gillettelabs") && !hasWordMatch(listingLower, "gillettelabs")) {
    return { accepted: false, relevanceScore: 25, rejectReason: "subbrand_mismatch" };
  }

  // Rule F: Core product type match (relaxed when unique >=4 char SKU already matched)
  let coreTypeMatched = identity.coreTypeTokens.length === 0;
  if (identity.coreTypeTokens.length > 0) {
    coreTypeMatched = identity.coreTypeTokens.some((t) => hasWordMatch(listingLower, t));
    if (!coreTypeMatched && !matchedStrongSku) {
      return { accepted: false, relevanceScore: 35, rejectReason: "type_mismatch" };
    }
  }

  // Rule G: Plausible price floor (stops cheap parts slipping past when missing a unique SKU)
  if (amazonPrice !== null && amazonPrice >= 35 && listingPrice < amazonPrice * 0.25 && !matchedStrongSku) {
    return { accepted: false, relevanceScore: 20, rejectReason: "price_too_low_likely_part" };
  }

  // Compute strict 70..100 relevance score
  let score = 70;
  if (identity.brand) score += 10;
  if (matchedStrongSku) score += 15;
  else if (identity.modelTokens.length > 0 || identity.versionTokens.length > 0) score += 10;
  if (identity.seriesTokens.length > 0) score += 5;
  if (coreTypeMatched) score += 5;

  return { accepted: true, relevanceScore: Math.min(100, score) };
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
  const amazonPriceForRatio =
    amazonItem.effectivePrice !== null && amazonItem.effectivePrice > 0
      ? amazonItem.effectivePrice
      : amazonItem.listedPrice !== null && amazonItem.listedPrice > 0
        ? amazonItem.listedPrice
        : null;
  const identity = extractProductIdentity(amazonItem.title);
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

    const gate = evaluateIdentityGate(
      identity,
      amazonItem.title,
      amazonPriceForRatio,
      cleanTitle,
      raw.listedPrice,
    );
    if (!gate.accepted || gate.relevanceScore < 70) continue;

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
      relevanceScore: gate.relevanceScore,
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
    m.reasons = reasons.length > 0 ? reasons : ["Exact model match"];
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
    if (amazonAllIn !== null) {
      winner = "amazon";
      verdict = `No exact eBay Canada match found for "${link.query}". Amazon.ca wins by default.`;
    } else {
      winner = "pending";
      verdict = `No exact eBay Canada match found for "${link.query}".`;
    }
  } else if (amazonAllIn === null) {
    winner = "ebay";
    verdict = `Best exact eBay match CA$${best.allInPrice.toFixed(2)} all-in. Waiting for Amazon price.`;
  } else {
    const diff = roundMoney(amazonAllIn - best.allInPrice);
    if (diff > 0.01) {
      winner = "ebay";
      savingsCad = diff;
      savingsPct = amazonAllIn > 0 ? roundMoney((diff / amazonAllIn) * 100) : null;
      verdict =
        best.dealTier === "steal"
          ? `Exact eBay steal! CA$${best.allInPrice.toFixed(2)} all-in beats Amazon by CA$${diff.toFixed(2)} (${(savingsPct ?? 0).toFixed(0)}%)`
          : `Exact eBay match cheaper at CA$${best.allInPrice.toFixed(2)} all-in (saves CA$${diff.toFixed(2)} vs Amazon)`;
    } else if (diff < -0.01) {
      winner = "amazon";
      savingsCad = roundMoney(Math.abs(diff));
      savingsPct = best.allInPrice > 0 ? roundMoney((Math.abs(diff) / best.allInPrice) * 100) : null;
      verdict = `Amazon wins at CA$${amazonAllIn.toFixed(2)} all-in (CA$${Math.abs(diff).toFixed(2)} less than best exact eBay)`;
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
