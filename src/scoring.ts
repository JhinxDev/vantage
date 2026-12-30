import type {
  AlertDecision,
  AppSettings,
  DealScoreResult,
  DealTier,
  PriceSnapshot,
  SensitivityPreset,
  TrackedItem,
} from "./types.js";

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function computeEffectivePrice(
  listedPrice: number | null,
  couponDiscount = 0,
  shippingCost = 0,
): number | null {
  // A price of zero or less is no price.
  if (listedPrice === null || !Number.isFinite(listedPrice) || listedPrice <= 0) {
    return null;
  }
  const safeCoupon = Number.isFinite(couponDiscount) && couponDiscount > 0 ? couponDiscount : 0;
  const safeShipping = Number.isFinite(shippingCost) && shippingCost > 0 ? shippingCost : 0;
  const total = roundMoney(Math.max(0, listedPrice - safeCoupon) + safeShipping);
  return total > 0 ? total : null;
}

export function parsePriceText(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw >= 0 ? roundMoney(raw) : null;
  }
  const text = String(raw ?? "").trim();
  if (!text) return null;
  if (/^free\b/i.test(text)) return 0;

  // Handle European comma decimal e.g. "129,99 €" when no dot decimal exists
  const cleaned = text.replace(/\s+/g, " ");
  const dotMatch = cleaned.match(/(\d{1,3}(?:,\d{3})*(?:\.\d{1,2})|\d+\.\d{1,2}|\d{1,3}(?:,\d{3})+|\d+)/);
  if (!dotMatch) {
    const euroComma = cleaned.match(/(\d+(?:\.\d{3})*,\d{2})/);
    if (!euroComma) return null;
    const normalized = euroComma[1].replace(/\./g, "").replace(",", ".");
    const num = Number.parseFloat(normalized);
    return Number.isFinite(num) && num >= 0 ? roundMoney(num) : null;
  }

  // Check if the matched string actually looks like European 129,99 (single comma followed by 2 digits, no dot)
  const rawMatch = cleaned.match(/(\d+,\d{2})(?!\d)/);
  if (rawMatch && !cleaned.includes(".")) {
    const num = Number.parseFloat(rawMatch[1].replace(",", "."));
    return Number.isFinite(num) && num >= 0 ? roundMoney(num) : null;
  }

  const num = Number.parseFloat(dotMatch[1].replace(/,/g, ""));
  return Number.isFinite(num) && num >= 0 ? roundMoney(num) : null;
}

export function parseCouponText(
  raw: string | null | undefined,
  listedPrice: number | null,
): number {
  const text = String(raw ?? "").trim();
  if (!text) return 0;

  // Percentage coupon: e.g. "Apply 15% coupon", "Save 20% with coupon"
  const pctMatch = text.match(/(\d{1,2}(?:\.\d+)?)\s*%/);
  if (pctMatch) {
    const pct = Number.parseFloat(pctMatch[1]);
    if (Number.isFinite(pct) && pct > 0 && pct <= 95 && listedPrice !== null && listedPrice > 0) {
      return roundMoney((listedPrice * pct) / 100);
    }
    return 0;
  }

  // Fixed amount coupon: e.g. "Apply $25.00 coupon", "Save CA$15 with coupon"
  const amtMatch = text.match(/(?:CA\$|CDN\$|US\$|\$|£|€)\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)/i);
  if (amtMatch) {
    const val = Number.parseFloat(amtMatch[1].replace(/,/g, ""));
    if (Number.isFinite(val) && val > 0) {
      if (listedPrice !== null && val >= listedPrice) {
        return roundMoney(listedPrice * 0.95);
      }
      return roundMoney(val);
    }
  }

  return 0;
}

export interface HistoricalStats {
  median90d: number | null;
  lowestObserved: number | null;
  priorLowestObserved: number | null;
  highestObserved: number | null;
  /** Days with a reading of their own in the last 90 days. */
  observedDays: number;
  /** Days in the last 90 for which a price is known, read or carried forward. */
  knownDays: number;
}

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 90;

function dayOf(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function medianOf(prices: number[]): number {
  const sorted = prices.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return roundMoney(sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]);
}

/**
 * One price per calendar day, the last one known by then. How often a price was
 * read must not decide what its usual price is.
 */
function dailySeries(readings: Array<{ price: number; at: number }>, nowMs: number): number[] {
  const byDay = new Map<string, number>();
  for (const reading of readings) byDay.set(dayOf(reading.at), reading.price);

  const startMs = nowMs - (WINDOW_DAYS - 1) * DAY_MS;
  const firstDay = dayOf(startMs);
  let carried: number | null = null;
  for (const reading of readings) {
    if (dayOf(reading.at) < firstDay) carried = reading.price;
  }

  const lastDay = dayOf(Math.max(nowMs, readings[readings.length - 1].at));
  const series: number[] = [];
  for (let ms = startMs; dayOf(ms) <= lastDay; ms += DAY_MS) {
    carried = byDay.get(dayOf(ms)) ?? carried;
    if (carried !== null) series.push(carried);
  }
  return series.slice(-WINDOW_DAYS);
}

export function computeHistoricalStats(
  snapshots: Pick<PriceSnapshot, "effectivePrice" | "recordedAt">[],
  nowMs = Date.now(),
): HistoricalStats {
  const readings = snapshots
    .flatMap((s) => {
      const at = Date.parse(s.recordedAt);
      const price = s.effectivePrice;
      return price !== null && Number.isFinite(price) && price > 0 && Number.isFinite(at) ? [{ price, at }] : [];
    })
    .sort((a, b) => a.at - b.at);

  if (readings.length === 0) {
    return {
      median90d: null,
      lowestObserved: null,
      priorLowestObserved: null,
      highestObserved: null,
      observedDays: 0,
      knownDays: 0,
    };
  }

  const allPrices = readings.map((r) => r.price);
  const recent = readings.filter((r) => r.at >= nowMs - WINDOW_DAYS * DAY_MS);
  const series = dailySeries(readings, nowMs);
  const prior = allPrices.slice(0, -1);

  return {
    median90d: medianOf(series.length > 0 ? series : allPrices),
    lowestObserved: roundMoney(Math.min(...allPrices)),
    priorLowestObserved: prior.length > 0 ? roundMoney(Math.min(...prior)) : null,
    highestObserved: roundMoney(Math.max(...allPrices)),
    observedDays: new Set(recent.map((r) => dayOf(r.at))).size,
    knownDays: series.length,
  };
}

export function isSnoozed(item: { snoozedUntil: string | null }, nowMs = Date.now()): boolean {
  return item.snoozedUntil !== null && Date.parse(item.snoozedUntil) > nowMs;
}

/** A snoozed deal, or a hidden one that has not become cheaper since. */
export function isDealHidden(
  item: {
    snoozedUntil: string | null;
    dismissedDealAt: string | null;
    dismissedDealPrice: number | null;
    effectivePrice: number | null;
  },
  nowMs = Date.now(),
): boolean {
  if (isSnoozed(item, nowMs)) return true;
  if (!item.dismissedDealAt) return false;
  if (item.dismissedDealPrice === null || item.effectivePrice === null) return true;
  return item.effectivePrice >= item.dismissedDealPrice - 0.01;
}

export interface ScoreInput {
  effectivePrice: number | null;
  listedPrice: number | null;
  couponDiscount: number;
  targetPrice: number | null;
  inStock: boolean;
  camelAtlPrice: number | null;
  camelAvg90d: number | null;
  median90d: number | null;
  /** The lowest price of our own readings before the current one. */
  lowestObserved: number | null;
  observedDays?: number;
  knownDays?: number;
  trackingDays?: number;
  priceChangeCount?: number;
  listingType?: "fixed" | "auction" | "unknown";
  auctionEndsAt?: string | null;
  nowMs?: number;
}

/** Days of own history before a low of our own counts in full. */
const FULL_WEIGHT_DAYS = 60;
/** Days of own history before we call anything a low at all. */
const MIN_LOW_DAYS = 7;

type LowBand = "new" | "match" | "within3" | "within8" | "within15" | null;

const LOW_POINTS = { new: 45, match: 42, within3: 36, within8: 24, within15: 12 } as const;

function lowBand(effective: number, reference: number): { band: LowBand; deltaPct: number } {
  const deltaPct = roundMoney(((effective - reference) / reference) * 100);
  const band: LowBand =
    effective < reference - 0.01
      ? "new"
      : deltaPct <= 0.5
        ? "match"
        : deltaPct <= 3
          ? "within3"
          : deltaPct <= 8
            ? "within8"
            : deltaPct <= 15
              ? "within15"
              : null;
  return { band, deltaPct };
}

function positive(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

export function scoreItemDeal(input: ScoreInput): DealScoreResult {
  const nowMs = input.nowMs ?? Date.now();
  const effective = input.effectivePrice;
  const trackingDays = input.trackingDays ?? 0;

  const externalMedian = positive(input.camelAvg90d);
  const externalAtl = positive(input.camelAtlPrice);
  const hasExternalBaseline = externalMedian !== null || externalAtl !== null;

  const hasObservedHistory =
    input.observedDays === undefined
      ? positive(input.median90d) !== null || positive(input.lowestObserved) !== null
      : input.observedDays >= 2;
  const hasBaseline = hasExternalBaseline || hasObservedHistory;

  const useExternalMedian =
    input.observedDays !== undefined && input.observedDays < 5 && externalMedian !== null;
  const rawMedian = useExternalMedian
    ? externalMedian
    : hasObservedHistory
      ? positive(input.median90d ?? input.camelAvg90d)
      : externalMedian;
  const effectiveMedian90d = rawMedian !== null ? roundMoney(rawMedian) : null;

  const ownLow = hasObservedHistory ? positive(input.lowestObserved) : null;
  const externalReference =
    externalAtl !== null ? roundMoney(Math.min(externalAtl, ownLow ?? externalAtl)) : null;
  // Our own readings only name a low once the price has moved and we have watched long enough.
  const trackedLow =
    externalAtl === null && (input.priceChangeCount ?? 0) >= 1 && trackingDays >= MIN_LOW_DAYS
      ? positive(input.lowestObserved)
      : null;
  const neverMoved = externalAtl === null && input.priceChangeCount === 0;

  if (effective === null || !Number.isFinite(effective) || effective <= 0 || !input.inStock) {
    return {
      score: 0,
      tier: input.inStock ? "unknown" : "mediocre",
      reasons: input.inStock ? ["Awaiting initial price reading"] : ["Currently out of stock"],
      dropBelowMedianPct: null,
      atlDeltaPct: null,
      isNewAtl: false,
      within3PctAtl: false,
      targetHit: false,
      effectiveAtl: externalReference,
      effectiveMedian90d,
    };
  }

  let score = 0;
  const reasons: string[] = [];

  const targetHit =
    input.targetPrice !== null && Number.isFinite(input.targetPrice) && effective <= input.targetPrice;

  const dropBelowMedianPct =
    effectiveMedian90d !== null ? roundMoney(((effectiveMedian90d - effective) / effectiveMedian90d) * 100) : null;

  // 1. Proximity to the low (up to 45 pts)
  let atlDeltaPct: number | null = null;
  let isNewAtl = false;
  let within3PctAtl = false;
  if (externalReference !== null) {
    const { band, deltaPct } = lowBand(effective, externalReference);
    atlDeltaPct = deltaPct;
    isNewAtl = band === "new";
    within3PctAtl = deltaPct <= 3;
    if (band) score += LOW_POINTS[band];
    if (band === "new") reasons.push("New all-time low");
    else if (band === "match") reasons.push("Matches the all-time low");
    else if (band === "within3") reasons.push(`Within ${Math.max(0, deltaPct).toFixed(1)}% of the all-time low`);
    else if (band === "within8") reasons.push(`Within ${deltaPct.toFixed(1)}% of the all-time low`);
  } else if (trackedLow !== null) {
    const { band, deltaPct } = lowBand(effective, trackedLow);
    const weight = Math.max(1 / 3, Math.min(1, trackingDays / FULL_WEIGHT_DAYS));
    if (band) score += Math.round(LOW_POINTS[band] * weight);
    if (band === "new") reasons.push(`Lowest price in ${trackingDays} days of tracking`);
    else if (band === "match") reasons.push(`Matches the lowest price in ${trackingDays} days of tracking`);
    else if (band === "within3" || band === "within8") {
      reasons.push(`Within ${Math.max(0, deltaPct).toFixed(1)}% of the lowest price in ${trackingDays} days`);
    }
  }

  // Say how much history a claim rests on until it is long enough to stand alone.
  const knownDays = input.knownDays;
  const shortHistory = externalMedian === null && knownDays !== undefined && knownDays < FULL_WEIGHT_DAYS;
  const historyDays = shortHistory ? Math.max(1, Math.min(knownDays, trackingDays || knownDays)) : 0;
  const dropReason = (pct: number) =>
    shortHistory
      ? `${pct.toFixed(0)}% below its usual price (${historyDays} days)`
      : `${pct.toFixed(0)}% below its usual price`;

  // 2. Real Drop Below 90-Day Median (up to 40 pts; ignores fake MSRP strike-through)
  if (dropBelowMedianPct !== null && dropBelowMedianPct > 0) {
    if (dropBelowMedianPct >= 30) {
      score += 40;
      reasons.push(dropReason(dropBelowMedianPct));
    } else if (dropBelowMedianPct >= 20) {
      score += 32;
      reasons.push(dropReason(dropBelowMedianPct));
    } else if (dropBelowMedianPct >= 15) {
      score += 24;
      reasons.push(dropReason(dropBelowMedianPct));
    } else if (dropBelowMedianPct >= 8) {
      score += 14;
      reasons.push(dropReason(dropBelowMedianPct));
    } else if (dropBelowMedianPct >= 3) {
      score += 5;
    }
  }

  // 3. Clippable Coupon Stack & Target Price (up to 25 pts)
  if (input.couponDiscount > 0 && input.listedPrice && input.listedPrice > 0) {
    const couponPct = (input.couponDiscount / input.listedPrice) * 100;
    if (couponPct >= 10) {
      score += 10;
      reasons.push(`Includes ${couponPct.toFixed(0)}% clippable coupon`);
    } else {
      score += 5;
      reasons.push(`Includes $${input.couponDiscount.toFixed(2)} coupon`);
    }
  }

  if (targetHit && input.targetPrice !== null) {
    score += 20;
    reasons.unshift(`Below your ${input.targetPrice.toFixed(2)} target`);
  }

  // 4. eBay Auction Ending Soon Opportunity (up to 15 pts)
  if (input.listingType === "auction" && input.auctionEndsAt) {
    const endMs = Date.parse(input.auctionEndsAt);
    const hoursLeft = (endMs - nowMs) / (1000 * 60 * 60);
    if (Number.isFinite(hoursLeft) && hoursLeft > 0 && hoursLeft <= 6) {
      if (dropBelowMedianPct === null || dropBelowMedianPct >= 15) {
        score += 15;
        reasons.push(`Auction ending in ${Math.max(1, Math.round(hoursLeft))}h`);
      }
    }
  }

  const clampedScore = Math.max(0, Math.min(100, Math.round(score)));

  let tier: DealTier = "mediocre";
  const strictStealQualified = clampedScore >= 80 || targetHit;

  if (strictStealQualified) {
    tier = "steal";
  } else if (clampedScore >= 65) {
    tier = "strong";
  } else if (clampedScore >= 35 || (dropBelowMedianPct ?? 0) >= 8) {
    tier = "watch";
  }

  const stillBuilding = !targetHit && (!hasBaseline || (neverMoved && !hasExternalBaseline && trackingDays < MIN_LOW_DAYS));
  if (stillBuilding) {
    tier = "unknown";
    reasons.push("Building price history");
  } else if (neverMoved && trackingDays >= MIN_LOW_DAYS) {
    reasons.push(`Price has not moved in ${trackingDays} days of tracking`);
  } else if (reasons.length === 0) {
    if (effectiveMedian90d === null && externalReference === null && trackedLow === null) {
      reasons.push("Building price history");
      tier = "unknown";
    } else {
      reasons.push(shortHistory ? `Near its usual price (${historyDays} days)` : "Near its usual price");
    }
  }

  return {
    score: clampedScore,
    tier,
    reasons,
    dropBelowMedianPct,
    atlDeltaPct,
    isNewAtl,
    within3PctAtl,
    targetHit,
    effectiveAtl: externalReference !== null ? roundMoney(Math.min(externalReference, effective)) : null,
    effectiveMedian90d,
  };
}

function parseClockMinutes(hhmm: string): number | null {
  const m = String(hhmm).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

/** Starts the reason of an alert about an eBay deal for an Amazon item. */
export const EBAY_DEAL_TRIGGER = "Parallel eBay Canada Deal";

const SENT_LATER = "Sent afterwards if the deal is still there.";
export const HELD_BY_QUIET_HOURS = `Quiet hours. ${SENT_LATER}`;
export const HELD_BY_DISCORD = `Discord did not take it. ${SENT_LATER}`;

/** Version 0.5.2 wrote the hours into the line, so only its start is compared. */
export function isHeldReason(detail: string | null): boolean {
  return detail !== null && (detail.startsWith("Quiet hours") || detail === HELD_BY_DISCORD);
}

export function isWithinQuietHours(settings: Pick<AppSettings, "quietHoursEnabled" | "quietHoursStart" | "quietHoursEnd">, now: Date, timezone: string): boolean {
  if (!settings.quietHoursEnabled) return false;
  const start = parseClockMinutes(settings.quietHoursStart);
  const end = parseClockMinutes(settings.quietHoursEnd);
  if (start === null || end === null || start === end) return false;

  let currentMinutes: number;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone || "UTC",
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(now);
    const h = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "0", 10) % 24;
    const m = Number.parseInt(parts.find((p) => p.type === "minute")?.value ?? "0", 10);
    currentMinutes = h * 60 + m;
  } catch {
    currentMinutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  }

  if (start < end) {
    return currentMinutes >= start && currentMinutes < end;
  }
  return currentMinutes >= start || currentMinutes < end;
}

export function evaluateAlertDecision(
  item: Pick<
    TrackedItem,
    | "status"
    | "inStock"
    | "effectivePrice"
    | "sensitivity"
    | "snoozedUntil"
    | "dismissedDealAt"
    | "lastAlertedAt"
    | "lastAlertedPrice"
  > &
    Partial<Pick<TrackedItem, "dismissedDealPrice" | "priceStatus">>,
  scoreResult: DealScoreResult,
  settings: Pick<AppSettings, "defaultSensitivity" | "cooldownHours" | "quietHoursEnabled" | "quietHoursStart" | "quietHoursEnd">,
  timezone = "UTC",
  now = new Date(),
): AlertDecision {
  const triggerSummary = scoreResult.reasons.slice(0, 2).join(" · ") || "Deal threshold met";
  const preset: SensitivityPreset = item.sensitivity ?? settings.defaultSensitivity;

  if (item.status !== "active") {
    return { shouldSend: false, status: "suppressed", reason: "Item is archived or purchased", triggerSummary };
  }
  if (!item.inStock || item.effectivePrice === null) {
    return { shouldSend: false, status: "suppressed", reason: "Item is out of stock or has no price", triggerSummary };
  }
  if (preset === "muted") {
    return { shouldSend: false, status: "suppressed", reason: "Notifications muted for this item", triggerSummary };
  }

  if (isSnoozed(item, now.getTime())) {
    return { shouldSend: false, status: "suppressed", reason: `Snoozed until ${item.snoozedUntil!.slice(0, 10)}`, triggerSummary };
  }

  const dismissedDealPrice = item.dismissedDealPrice ?? null;
  if (item.dismissedDealAt && isDealHidden({ ...item, snoozedUntil: null, dismissedDealPrice }, now.getTime())) {
    const reason =
      dismissedDealPrice === null
        ? "Hidden by you"
        : `Hidden by you until the price drops below ${dismissedDealPrice.toFixed(2)}`;
    return { shouldSend: false, status: "suppressed", reason, triggerSummary };
  }

  // Shops that refuse checks leave an old price behind. It may be long gone.
  if (item.priceStatus === "stale") {
    return { shouldSend: false, status: "suppressed", reason: "The price is more than 3 days old", triggerSummary };
  }

  let thresholdMet = false;
  if (preset === "target_only") {
    thresholdMet = scoreResult.targetHit;
  } else if (preset === "strong") {
    thresholdMet =
      scoreResult.targetHit ||
      scoreResult.score >= 65 ||
      scoreResult.tier === "steal" ||
      scoreResult.tier === "strong";
  } else {
    thresholdMet =
      scoreResult.targetHit ||
      (scoreResult.tier === "steal" && scoreResult.score >= 80);
  }

  if (!thresholdMet) {
    return {
      shouldSend: false,
      status: "suppressed",
      reason: `Does not meet ${preset} threshold (Score ${scoreResult.score}, tier ${scoreResult.tier})`,
      triggerSummary,
    };
  }

  if (isWithinQuietHours(settings, now, timezone)) {
    return {
      shouldSend: false,
      status: "suppressed",
      reason: HELD_BY_QUIET_HOURS,
      triggerSummary,
    };
  }

  // Cooldown check with additional-drop bypass (>=5% or >=$5 lower than last alerted price)
  if (item.lastAlertedAt && settings.cooldownHours > 0) {
    const lastMs = Date.parse(item.lastAlertedAt);
    const cooldownMs = settings.cooldownHours * 60 * 60 * 1000;
    if (Number.isFinite(lastMs) && now.getTime() - lastMs < cooldownMs) {
      const prev = item.lastAlertedPrice;
      const droppedEnough =
        prev !== null &&
        prev > 0 &&
        (prev - item.effectivePrice >= 5 || (prev - item.effectivePrice) / prev >= 0.05);
      if (!droppedEnough) {
        return {
          shouldSend: false,
          status: "suppressed",
          reason: `Within ${settings.cooldownHours}h cooldown without additional 5% or $5 drop`,
          triggerSummary,
        };
      }
    }
  }

  return {
    shouldSend: true,
    status: "sent",
    reason: `Matched ${preset} threshold`,
    triggerSummary,
  };
}
