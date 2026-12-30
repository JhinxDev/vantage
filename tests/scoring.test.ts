import assert from "node:assert/strict";
import test from "node:test";
import {
  computeEffectivePrice,
  computeHistoricalStats,
  evaluateAlertDecision,
  isDealHidden,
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
  assert.match(day1Unknown.reasons[0] ?? "", /Building price history/i);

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
    camelAtlPrice: 85.99,
    camelAvg90d: null,
    median90d: 85.99,
    lowestObserved: 85.99,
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
    camelAtlPrice: 219.99,
    camelAvg90d: null,
    median90d: 219.99,
    lowestObserved: 219.99,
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

const ownData = {
  effectivePrice: 179.54,
  listedPrice: 179.54,
  couponDiscount: 0,
  targetPrice: null,
  inStock: true,
  camelAtlPrice: null,
  camelAvg90d: null,
  median90d: 219.99,
  lowestObserved: 219.99,
  observedDays: 3,
  priceChangeCount: 1,
};

test("our own readings are never called all-time and count in full only after 60 days", () => {
  const month = scoreItemDeal({ ...ownData, trackingDays: 30, knownDays: 31 });
  assert.deepEqual(month.reasons, ["Lowest price in 30 days of tracking", "18% below its usual price (30 days)"]);
  assert.equal(month.score, 23 + 24);
  assert.equal(month.isNewAtl, false);
  assert.equal(month.effectiveAtl, null);

  const long = scoreItemDeal({ ...ownData, trackingDays: 90, knownDays: 90 });
  assert.equal(long.score, 69);
  assert.equal(long.tier, "strong");
  assert.equal(long.reasons[1], "18% below its usual price");

  const week = scoreItemDeal({ ...ownData, trackingDays: 10, knownDays: 11 });
  assert.equal(week.score, 15 + 24);

  const tooShort = scoreItemDeal({ ...ownData, trackingDays: 3, knownDays: 4 });
  assert.equal(tooShort.score, 24);
  assert.ok(!tooShort.reasons.some((r) => /lowest/i.test(r)));

  const matches = scoreItemDeal({ ...ownData, lowestObserved: 179.54, trackingDays: 60, knownDays: 61 });
  assert.equal(matches.reasons[0], "Matches the lowest price in 60 days of tracking");
  const near = scoreItemDeal({ ...ownData, lowestObserved: 175, trackingDays: 60, knownDays: 61 });
  assert.equal(near.reasons[0], "Within 2.6% of the lowest price in 60 days");
});

test("a price that never moved earns no low-price points", () => {
  const still = {
    ...ownData,
    effectivePrice: 50,
    listedPrice: 50,
    median90d: 50,
    lowestObserved: 50,
    priceChangeCount: 0,
  };
  const young = scoreItemDeal({ ...still, trackingDays: 3, knownDays: 4 });
  assert.equal(young.score, 0);
  assert.equal(young.tier, "unknown");
  assert.deepEqual(young.reasons, ["Building price history"]);

  const older = scoreItemDeal({ ...still, trackingDays: 12, knownDays: 13 });
  assert.equal(older.score, 0);
  assert.equal(older.tier, "mediocre");
  assert.deepEqual(older.reasons, ["Price has not moved in 12 days of tracking"]);
});

test("the usual price comes from one value per day, however often it was read", () => {
  const nowMs = Date.parse("2026-12-16T12:00:00Z");
  const busyDay = Array.from({ length: 30 }, (_, i) => ({
    effectivePrice: 40,
    recordedAt: `2026-12-16T00:${String(i).padStart(2, "0")}:00Z`,
  }));
  const stats = computeHistoricalStats([{ effectivePrice: 100, recordedAt: "2026-11-17T12:00:00Z" }, ...busyDay], nowMs);
  assert.equal(stats.median90d, 100);
  assert.equal(stats.knownDays, 30);
  assert.equal(stats.observedDays, 2);

  const older = computeHistoricalStats([{ effectivePrice: 80, recordedAt: "2026-01-01T12:00:00Z" }], nowMs);
  assert.equal(older.median90d, 80);
  assert.equal(older.knownDays, 90);
  assert.equal(older.observedDays, 0);
});

test("zero is never a price", () => {
  assert.equal(computeEffectivePrice(0), null);
  assert.equal(computeEffectivePrice(-5), null);
  assert.equal(computeEffectivePrice(10, 10), null);
});

test("a hidden deal stays hidden until the price drops below the hidden one", () => {
  const hidden = { snoozedUntil: null, dismissedDealAt: "2026-12-01T00:00:00Z", dismissedDealPrice: 100 };
  assert.equal(isDealHidden({ ...hidden, effectivePrice: 100 }), true);
  assert.equal(isDealHidden({ ...hidden, effectivePrice: 120 }), true);
  assert.equal(isDealHidden({ ...hidden, effectivePrice: 99.99 }), true);
  assert.equal(isDealHidden({ ...hidden, effectivePrice: 99.98 }), false);

  const score = scoreItemDeal({ ...ownData, effectivePrice: 100, targetPrice: 110, trackingDays: 90 });
  const settings = {
    defaultSensitivity: "strict" as const,
    cooldownHours: 168,
    quietHoursEnabled: false,
    quietHoursStart: "23:00",
    quietHoursEnd: "07:30",
  };
  const item = {
    status: "active" as const,
    inStock: true,
    sensitivity: null,
    lastAlertedAt: null,
    lastAlertedPrice: null,
    ...hidden,
  };
  const held = evaluateAlertDecision({ ...item, effectivePrice: 100 }, score, settings);
  assert.equal(held.shouldSend, false);
  assert.equal(held.reason, "Hidden by you until the price drops below 100.00");
  assert.equal(evaluateAlertDecision({ ...item, effectivePrice: 90 }, score, settings).shouldSend, true);
});
