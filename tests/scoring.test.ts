import assert from "node:assert/strict";
import test from "node:test";
import {
  computeEffectivePrice,
  computeHistoricalStats,
  evaluateAlertDecision,
  isWithinQuietHours,
  parseCouponText,
  parsePriceText,
  scoreItemDeal,
} from "../src/scoring.js";

test("parsePriceText and parseCouponText handle CAD/USD/EUR and percentage coupons", () => {
  assert.equal(parsePriceText("CDN$ 189.99"), 189.99);
  assert.equal(parsePriceText("CA $1,249.50"), 1249.5);
  assert.equal(parsePriceText("129,99 €"), 129.99);
  assert.equal(parsePriceText("Free shipping"), 0);

  assert.equal(parseCouponText("Apply $25.00 coupon", 189.99), 25);
  assert.equal(parseCouponText("Save 15% with coupon", 200), 30);
  assert.equal(computeEffectivePrice(200, 30, 12.5), 182.5);
});

test("anti-mediocre scoring ignores fake MSRP and rewards real ATL / 90d median drops", () => {
  // Mediocre item near its 90-day median
  const mediocre = scoreItemDeal({
    effectivePrice: 185,
    listedPrice: 185,
    couponDiscount: 0,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: 120,
    camelAvg90d: 190,
    median90d: 190,
    lowestObserved: 175,
  });
  assert.equal(mediocre.tier, "mediocre");
  assert.ok(mediocre.score < 35);

  // Real steal: new ATL and 32% below 90-day median with coupon
  const steal = scoreItemDeal({
    effectivePrice: 125,
    listedPrice: 145,
    couponDiscount: 20,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: 135,
    camelAvg90d: 185,
    median90d: 185,
    lowestObserved: 140,
  });
  assert.equal(steal.tier, "steal");
  assert.equal(steal.isNewAtl, true);
  assert.ok(steal.score >= 80);
});

test("evaluateAlertDecision enforces strict gating, 7-day cooldown, and additional drop bypass", () => {
  const baseSettings = {
    defaultSensitivity: "strict" as const,
    cooldownHours: 168,
    quietHoursEnabled: false,
    quietHoursStart: "23:00",
    quietHoursEnd: "07:30",
  };

  const stealScore = scoreItemDeal({
    effectivePrice: 120,
    listedPrice: 120,
    couponDiscount: 0,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: 125,
    camelAvg90d: 180,
    median90d: 180,
    lowestObserved: 130,
  });

  const now = new Date("2026-12-16T15:00:00Z");

  // First alert sends
  const first = evaluateAlertDecision(
    {
      status: "active",
      inStock: true,
      effectivePrice: 120,
      sensitivity: null,
      snoozedUntil: null,
      dismissedDealAt: null,
      lastAlertedAt: null,
      lastAlertedPrice: null,
    },
    stealScore,
    baseSettings,
    "UTC",
    now,
  );
  assert.equal(first.shouldSend, true);

  // Within 7-day cooldown at same price -> suppressed
  const samePriceCooldown = evaluateAlertDecision(
    {
      status: "active",
      inStock: true,
      effectivePrice: 120,
      sensitivity: null,
      snoozedUntil: null,
      dismissedDealAt: null,
      lastAlertedAt: "2026-12-15T15:00:00Z",
      lastAlertedPrice: 120,
    },
    stealScore,
    baseSettings,
    "UTC",
    now,
  );
  assert.equal(samePriceCooldown.shouldSend, false);
  assert.match(samePriceCooldown.reason, /cooldown/i);

  // Within cooldown, but dropped $10 more -> bypasses cooldown
  const deeperDrop = evaluateAlertDecision(
    {
      status: "active",
      inStock: true,
      effectivePrice: 110,
      sensitivity: null,
      snoozedUntil: null,
      dismissedDealAt: null,
      lastAlertedAt: "2026-12-15T15:00:00Z",
      lastAlertedPrice: 120,
    },
    stealScore,
    baseSettings,
    "UTC",
    now,
  );
  assert.equal(deeperDrop.shouldSend, true);
});

test("quiet hours wrap cleanly across midnight", () => {
  const settings = {
    quietHoursEnabled: true,
    quietHoursStart: "23:00",
    quietHoursEnd: "07:00",
  };
  assert.equal(isWithinQuietHours(settings, new Date("2026-12-16T23:30:00Z"), "UTC"), true);
  assert.equal(isWithinQuietHours(settings, new Date("2026-12-16T03:00:00Z"), "UTC"), true);
  assert.equal(isWithinQuietHours(settings, new Date("2026-12-16T14:00:00Z"), "UTC"), false);
});

test("computeHistoricalStats computes 90-day median and min/max accurately", () => {
  const nowMs = Date.parse("2026-12-16T12:00:00Z");
  const stats = computeHistoricalStats(
    [
      { effectivePrice: 100, recordedAt: "2026-12-01T12:00:00Z" },
      { effectivePrice: 150, recordedAt: "2026-12-05T12:00:00Z" },
      { effectivePrice: 200, recordedAt: "2026-12-10T12:00:00Z" },
    ],
    nowMs,
  );
  assert.equal(stats.median90d, 150);
  assert.equal(stats.lowestObserved, 100);
  assert.equal(stats.priorLowestObserved, 100);
  assert.equal(stats.highestObserved, 200);
  assert.equal(stats.observedDays, 3);
});

test("day-1 items without external baseline stay unknown instead of mediocre, unless targetPrice is hit", () => {
  const day1Unknown = scoreItemDeal({
    effectivePrice: 49.99,
    listedPrice: 49.99,
    couponDiscount: 0,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: null,
    camelAvg90d: null,
    median90d: 49.99,
    lowestObserved: null,
    observedDays: 1,
  });
  assert.equal(day1Unknown.tier, "unknown");
  assert.equal(day1Unknown.effectiveMedian90d, null);
  assert.match(day1Unknown.reasons[0] ?? "", /Building price history baseline/i);

  const day1TargetHit = scoreItemDeal({
    effectivePrice: 39.99,
    listedPrice: 39.99,
    couponDiscount: 0,
    targetPrice: 45,
    inStock: true,
    camelAtlPrice: null,
    camelAvg90d: null,
    median90d: 39.99,
    lowestObserved: null,
    observedDays: 1,
  });
  assert.equal(day1TargetHit.tier, "steal");
  assert.equal(day1TargetHit.targetHit, true);
});

test("strict steal alerts require Deal Score 80/100+ (or explicit target price hit)", () => {
  const strictSettings = {
    defaultSensitivity: "strict" as const,
    cooldownHours: 168,
    quietHoursEnabled: false,
    quietHoursStart: "23:00",
    quietHoursEnd: "07:30",
  };
  const strongSettings = {
    ...strictSettings,
    defaultSensitivity: "strong" as const,
  };
  const baseItem = {
    status: "active" as const,
    inStock: true,
    sensitivity: null,
    snoozedUntil: null,
    dismissedDealAt: null,
    lastAlertedAt: null,
    lastAlertedPrice: null,
  };
  const now = new Date("2026-12-18T15:00:00Z");

  // Case 1: $85.99 -> $83.99 (New ATL by $2, 2.3% below median) => 45/100 watch, no strict alert
  const shallowAtl = scoreItemDeal({
    effectivePrice: 83.99,
    listedPrice: 83.99,
    couponDiscount: 0,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: null,
    camelAvg90d: null,
    median90d: 85.99,
    lowestObserved: 85.99,
    priorLowestObserved: 85.99,
    observedDays: 3,
  });
  assert.equal(shallowAtl.isNewAtl, true);
  assert.equal(shallowAtl.score, 45);
  assert.equal(shallowAtl.tier, "watch");
  assert.equal(
    evaluateAlertDecision({ ...baseItem, effectivePrice: 83.99 }, shallowAtl, strictSettings, "UTC", now)
      .shouldSend,
    false,
  );

  // Case 2: $219.99 -> $179.54 (New ATL, 18.4% below median) => 69/100 strong, no strict alert, sends on strong
  const moderateDrop = scoreItemDeal({
    effectivePrice: 179.54,
    listedPrice: 179.54,
    couponDiscount: 0,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: null,
    camelAvg90d: null,
    median90d: 219.99,
    lowestObserved: 219.99,
    priorLowestObserved: 219.99,
    observedDays: 3,
  });
  assert.equal(moderateDrop.isNewAtl, true);
  assert.equal(moderateDrop.score, 69);
  assert.equal(moderateDrop.tier, "strong");
  assert.equal(
    evaluateAlertDecision({ ...baseItem, effectivePrice: 179.54 }, moderateDrop, strictSettings, "UTC", now)
      .shouldSend,
    false,
  );
  assert.equal(
    evaluateAlertDecision({ ...baseItem, effectivePrice: 179.54 }, moderateDrop, strongSettings, "UTC", now)
      .shouldSend,
    true,
  );

  // Case 3: $104.49 - $31.35 coupon = $73.14 (Matches ATL, 30% below median) => 92/100 steal, sends on strict
  const genuineSteal = scoreItemDeal({
    effectivePrice: 73.14,
    listedPrice: 104.49,
    couponDiscount: 31.35,
    targetPrice: null,
    inStock: true,
    camelAtlPrice: 73.14,
    camelAvg90d: 104.49,
    median90d: 104.49,
    lowestObserved: 73.14,
    priorLowestObserved: 73.14,
    observedDays: 3,
  });
  assert.ok(genuineSteal.score >= 80);
  assert.equal(genuineSteal.tier, "steal");
  assert.equal(
    evaluateAlertDecision({ ...baseItem, effectivePrice: 73.14 }, genuineSteal, strictSettings, "UTC", now)
      .shouldSend,
    true,
  );
});
