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
  if (listedPrice === null || !Number.isFinite(listedPrice) || listedPrice < 0) {
    return null;
  }
  const safeCoupon = Number.isFinite(couponDiscount) && couponDiscount > 0 ? couponDiscount : 0;
  const safeShipping = Number.isFinite(shippingCost) && shippingCost > 0 ? shippingCost : 0;
  return roundMoney(Math.max(0, listedPrice - safeCoupon) + safeShipping);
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
  observedDays: number;
}

export function computeHistoricalStats(
  snapshots: Pick<PriceSnapshot, "effectivePrice" | "recordedAt">[],
  nowMs = Date.now(),
): HistoricalStats {
  const validSnaps = snapshots.filter(
    (s): s is Pick<PriceSnapshot, "effectivePrice" | "recordedAt"> & { effectivePrice: number } =>
      s.effectivePrice !== null && Number.isFinite(s.effectivePrice) && s.effectivePrice > 0,
  );

  if (validSnaps.length === 0) {
    return {
      median90d: null,
      lowestObserved: null,
      priorLowestObserved: null,
      highestObserved: null,
      observedDays: 0,
    };
  }

  const allPrices = validSnaps.map((s) => s.effectivePrice);
  const cutoffMs = nowMs - 90 * 24 * 60 * 60 * 1000;
  const recentSnaps = validSnaps.filter((s) => {
    const ts = Date.parse(s.recordedAt);
    return Number.isFinite(ts) && ts >= cutoffMs;
  });
  const recentPrices = recentSnaps.map((s) => s.effectivePrice);
  const observedDays = new Set(recentSnaps.map((s) => s.recordedAt.slice(0, 10))).size;

  const medianPool = (recentPrices.length > 0 ? recentPrices : allPrices).slice().sort((a, b) => a - b);
  const mid = Math.floor(medianPool.length / 2);
  const median90d =
    medianPool.length % 2 === 0
      ? roundMoney((medianPool[mid - 1] + medianPool[mid]) / 2)
      : roundMoney(medianPool[mid]);

  const priorPool = validSnaps.length > 1 ? validSnaps.slice(0, -1).map((s) => s.effectivePrice) : [];

  return {
    median90d,
    lowestObserved: roundMoney(Math.min(...allPrices)),
    priorLowestObserved: priorPool.length > 0 ? roundMoney(Math.min(...priorPool)) : null,
    highestObserved: roundMoney(Math.max(...allPrices)),
    observedDays,
  };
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
  lowestObserved: number | null;
  observedDays?: number;
  listingType?: "fixed" | "auction" | "unknown";
  auctionEndsAt?: string | null;
  nowMs?: number;
}

export function scoreItemDeal(input: ScoreInput): DealScoreResult {
  const nowMs = input.nowMs ?? Date.now();
  const effective = input.effectivePrice;

  const hasExternalMedian =
    input.camelAvg90d !== null &&
    Number.isFinite(input.camelAvg90d) &&
    input.camelAvg90d > 0;
  const hasExternalAtl =
    input.camelAtlPrice !== null &&
    Number.isFinite(input.camelAtlPrice) &&
    input.camelAtlPrice > 0;
  const hasExternalBaseline = hasExternalMedian || hasExternalAtl;

  const hasObservedHistory =
    input.observedDays === undefined
      ? (input.median90d !== null && Number.isFinite(input.median90d) && input.median90d > 0) ||
        (input.lowestObserved !== null && Number.isFinite(input.lowestObserved) && input.lowestObserved > 0)
      : input.observedDays >= 2;
  const hasBaseline = hasExternalBaseline || hasObservedHistory;

  const useExternalMedian =
    input.observedDays !== undefined && input.observedDays < 5 && hasExternalMedian;

  const rawMedian = useExternalMedian
    ? input.camelAvg90d
    : hasObservedHistory
      ? (input.median90d ?? input.camelAvg90d)
      : hasExternalMedian
        ? input.camelAvg90d
        : null;
  const effectiveMedian90d =
    rawMedian !== null && Number.isFinite(rawMedian) && rawMedian > 0 ? roundMoney(rawMedian) : null;

  const atlCandidates = [
    hasExternalAtl ? input.camelAtlPrice : null,
    hasObservedHistory ? input.lowestObserved : null,
  ].filter((v): v is number => v !== null && Number.isFinite(v) && v > 0);
  const priorAtl = atlCandidates.length > 0 ? roundMoney(Math.min(...atlCandidates)) : null;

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
      effectiveAtl: priorAtl,
      effectiveMedian90d,
    };
  }

  let score = 0;
  const reasons: string[] = [];

  const targetHit =
    input.targetPrice !== null && Number.isFinite(input.targetPrice) && effective <= input.targetPrice;

  const dropBelowMedianPct =
    effectiveMedian90d !== null && effectiveMedian90d > 0
      ? roundMoney(((effectiveMedian90d - effective) / effectiveMedian90d) * 100)
      : null;

  const atlDeltaPct =
    priorAtl !== null && priorAtl > 0
      ? roundMoney(((effective - priorAtl) / priorAtl) * 100)
      : null;

  const isNewAtl = priorAtl !== null && effective < priorAtl - 0.01;
  const within3PctAtl = priorAtl !== null && atlDeltaPct !== null && atlDeltaPct <= 3;

  // 1. Proximity to All-Time Low (up to 45 pts)
  if (isNewAtl) {
    score += 45;
    reasons.push("New All-Time Low");
  } else if (atlDeltaPct !== null && atlDeltaPct <= 0.5) {
    score += 42;
    reasons.push("Matches All-Time Low");
  } else if (within3PctAtl) {
    score += 36;
    reasons.push(`Within ${Math.max(0, atlDeltaPct ?? 0).toFixed(1)}% of All-Time Low`);
  } else if (atlDeltaPct !== null && atlDeltaPct <= 8) {
    score += 24;
    reasons.push(`Within ${atlDeltaPct.toFixed(1)}% of All-Time Low`);
  } else if (atlDeltaPct !== null && atlDeltaPct <= 15) {
    score += 12;
  }

  // 2. Real Drop Below 90-Day Median (up to 40 pts; ignores fake MSRP strike-through)
  if (dropBelowMedianPct !== null && dropBelowMedianPct > 0) {
    if (dropBelowMedianPct >= 30) {
      score += 40;
      reasons.push(`${dropBelowMedianPct.toFixed(0)}% below 90-day median`);
    } else if (dropBelowMedianPct >= 20) {
      score += 32;
      reasons.push(`${dropBelowMedianPct.toFixed(0)}% below 90-day median`);
    } else if (dropBelowMedianPct >= 15) {
      score += 24;
      reasons.push(`${dropBelowMedianPct.toFixed(0)}% below 90-day median`);
    } else if (dropBelowMedianPct >= 8) {
      score += 14;
      reasons.push(`${dropBelowMedianPct.toFixed(0)}% below 90-day median`);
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
  const strictStealQualified =
    targetHit ||
    isNewAtl ||
    (within3PctAtl && (dropBelowMedianPct ?? 0) >= 15) ||
    (dropBelowMedianPct ?? 0) >= 25 ||
    clampedScore >= 80;

  if (strictStealQualified) {
    tier = "steal";
  } else if (clampedScore >= 65 || (dropBelowMedianPct ?? 0) >= 18 || (atlDeltaPct !== null && atlDeltaPct <= 8)) {
    tier = "strong";
  } else if (clampedScore >= 35 || (dropBelowMedianPct ?? 0) >= 8) {
    tier = "watch";
  }

  if (!hasBaseline && !targetHit) {
    tier = "unknown";
    if (!reasons.includes("Building price history baseline")) {
      reasons.push("Building price history baseline");
    }
  } else if (reasons.length === 0) {
    if (effectiveMedian90d === null && priorAtl === null) {
      reasons.push("Building price history baseline");
      tier = "unknown";
    } else {
      reasons.push("Near typical 90-day price");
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
    effectiveAtl: priorAtl !== null ? roundMoney(Math.min(priorAtl, effective)) : effective,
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
  >,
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

  if (item.snoozedUntil) {
    const snoozeMs = Date.parse(item.snoozedUntil);
    if (Number.isFinite(snoozeMs) && snoozeMs > now.getTime()) {
      return { shouldSend: false, status: "suppressed", reason: `Snoozed until ${item.snoozedUntil.slice(0, 10)}`, triggerSummary };
    }
  }

  let thresholdMet = false;
  if (preset === "target_only") {
    thresholdMet = scoreResult.targetHit;
  } else if (preset === "strong") {
    thresholdMet = scoreResult.tier === "steal" || scoreResult.tier === "strong";
  } else {
    thresholdMet = scoreResult.tier === "steal";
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
      reason: `Quiet hours active (${settings.quietHoursStart}–${settings.quietHoursEnd})`,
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
