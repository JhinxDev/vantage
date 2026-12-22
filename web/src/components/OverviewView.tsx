import {
  BellOff,
  CheckCircle2,
  ExternalLink,
  Flame,
  Package,
  RefreshCw,
  Scale,
  ShoppingCart,
  Tag,
  TrendingDown,
} from "lucide-react";
import { bucketLabel, formatCurrency, formatRelativeTime, tierBadgeStyle } from "../format";
import type { OverviewData, TrackedItem } from "../types";
import { CartValueChart } from "./PriceChart";

interface OverviewViewProps {
  overview: OverviewData | null;
  loading: boolean;
  onInspectItem: (itemId: number) => void;
  onInspectCompare: (amazonItemId: number) => void;
  onSnoozeItem: (itemId: number) => void;
  onDismissSteal: (itemId: number) => void;
  onOpenExtensionSetup: () => void;
  onOpenAddModal: () => void;
}

export function OverviewView({
  overview,
  loading,
  onInspectItem,
  onInspectCompare,
  onSnoozeItem,
  onDismissSteal,
  onOpenExtensionSetup,
  onOpenAddModal,
}: OverviewViewProps) {
  if (loading && !overview) {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="v-card h-28 animate-pulse" />
        ))}
      </div>
    );
  }

  const data = overview ?? {
    counts: {
      active: 0,
      amazonCart: 0,
      amazonSaved: 0,
      ebayWatchlist: 0,
      manual: 0,
      steals: 0,
      strong: 0,
      radarNew: 0,
    },
    cartTotals: {
      currentEffectiveTotal: 0,
      baselineMedianTotal: 0,
      potentialSavings: 0,
      currency: "CAD",
    },
    stealsRightNow: [],
    notableDrops: [],
    cartValueSeries: [],
    lastSyncAt: null,
    recentAlertsCount: 0,
  };

  return (
    <div className="flex w-full flex-col gap-5">
      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="v-card flex flex-col justify-between gap-3 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Tracked Items
            </span>
            <Package className="h-4 w-4" style={{ color: "var(--accent-primary)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums">{data.counts.active}</div>
          <div className="flex flex-wrap gap-2 text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
            <span>{data.counts.amazonCart} cart</span>
            <span>·</span>
            <span>{data.counts.amazonSaved} saved</span>
            <span>·</span>
            <span>{data.counts.ebayWatchlist} eBay</span>
          </div>
        </div>

        <div className="v-card flex flex-col justify-between gap-3 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Steals Right Now
            </span>
            <Flame className="h-4 w-4" style={{ color: "var(--emerald)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums" style={{ color: "var(--emerald)" }}>
            {data.counts.steals}
          </div>
          <div className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
            {data.counts.strong} strong deal{data.counts.strong === 1 ? "" : "s"} watching
            {(data.counts.crossMarketEbayDeals ?? 0) > 0
              ? ` · ${data.counts.crossMarketEbayDeals} eBay win${data.counts.crossMarketEbayDeals === 1 ? "" : "s"}`
              : ""}
          </div>
        </div>

        <div className="v-card flex flex-col justify-between gap-3 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Cart Savings vs 90d Median
            </span>
            <TrendingDown className="h-4 w-4" style={{ color: "var(--emerald)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums">
            {formatCurrency(data.cartTotals.potentialSavings, data.cartTotals.currency)}
          </div>
          <div className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
            Cart total: {formatCurrency(data.cartTotals.currentEffectiveTotal, data.cartTotals.currency)}
          </div>
        </div>

        <div className="v-card flex flex-col justify-between gap-3 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Last Extension / Feed Sync
            </span>
            <RefreshCw className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums">
            {formatRelativeTime(data.lastSyncAt)}
          </div>
          <div className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
            {data.recentAlertsCount} Discord alert{data.recentAlertsCount === 1 ? "" : "s"} in 24h ·{" "}
            {data.counts.radarNew} radar match{data.counts.radarNew === 1 ? "" : "es"}
          </div>
        </div>
      </div>

      {/* Hero Steals Right Now */}
      <section className="v-card p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Steals Right Now</h2>
            <p className="mt-0.5 text-sm" style={{ color: "var(--text-secondary)" }}>
              Only items hitting a Deal Score of 80/100+ or your custom target price.
            </p>
          </div>
        </div>

        {data.stealsRightNow.length === 0 ? (
          <div className="v-subcard flex flex-col items-start justify-between gap-4 p-5 sm:flex-row sm:items-center">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" style={{ color: "var(--emerald)" }} />
              <div>
                <div className="text-sm font-medium">No mediocre alerts: nothing is at 80/100+ steal territory yet</div>
                <p className="mt-1 text-sm" style={{ color: "var(--text-secondary)" }}>
                  {data.counts.active === 0
                    ? "Connect the browser extension or paste a product URL to start tracking your Amazon Cart and eBay Watchlist."
                    : `Monitoring ${data.counts.active} item(s). You will get a Discord ping only when a real deal drops.`}
                </p>
              </div>
            </div>
            {data.counts.active === 0 && (
              <button
                type="button"
                onClick={onOpenExtensionSetup}
                className="v-btn shrink-0 rounded-lg px-3.5 py-2 text-xs font-semibold text-white"
                style={{ background: "var(--accent-primary)" }}
              >
                Connect Browser Extension
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {data.stealsRightNow.map((item: TrackedItem) => {
              const badge = tierBadgeStyle(item.dealTier);
              const median = item.median90d ?? item.camelAvg90d;
              return (
                <article
                  key={item.id}
                  className="v-subcard flex flex-col justify-between gap-3 p-4 transition-colors"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-start gap-3">
                      {item.imageUrl ? (
                        <img
                          src={item.imageUrl}
                          alt=""
                          className="h-14 w-14 shrink-0 rounded-lg bg-white object-contain p-1"
                        />
                      ) : (
                        <div
                          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg"
                          style={{ background: "var(--bg-surface)" }}
                        >
                          <ShoppingCart className="h-5 w-5" style={{ color: "var(--text-muted)" }} />
                        </div>
                      )}
                      <div className="min-w-0">
                        <button
                          type="button"
                          onClick={() => onInspectItem(item.id)}
                          className="line-clamp-2 text-left text-sm font-semibold hover:underline"
                          style={{ color: "var(--text-primary)" }}
                        >
                          {item.title}
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                          <span>{bucketLabel(item.bucket)}</span>
                          <span
                            className="rounded-full px-2 py-0.5 font-semibold tabular-nums"
                            style={{ background: badge.bg, color: badge.color }}
                          >
                            Score {item.dealScore}
                          </span>
                          {item.couponDiscount > 0 && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium tabular-nums"
                              style={{ background: "var(--amber-soft)", color: "var(--amber)" }}
                            >
                              <Tag className="h-3 w-3" />
                              -{formatCurrency(item.couponDiscount, item.currency)} coupon
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="shrink-0 text-right">
                      <div className="text-lg font-semibold tabular-nums" style={{ color: "var(--emerald)" }}>
                        {formatCurrency(item.effectivePrice, item.currency)}
                      </div>
                      {median !== null && (
                        <div className="text-xs line-through tabular-nums" style={{ color: "var(--text-muted)" }}>
                          {formatCurrency(median, item.currency)}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-xs font-medium" style={{ color: "var(--emerald)" }}>
                      {item.scoreReasons.slice(0, 2).join(" · ")}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="v-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
                        style={{ background: "var(--accent-primary)" }}
                      >
                        Buy <ExternalLink className="h-3 w-3" />
                      </a>
                      <button
                        type="button"
                        onClick={() => onSnoozeItem(item.id)}
                        className="v-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        <BellOff className="h-3 w-3" /> Snooze 7d
                      </button>
                      <button
                        type="button"
                        onClick={() => onDismissSteal(item.id)}
                        className="v-btn rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-secondary)",
                        }}
                      >
                        Dismiss
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* eBay Beats Amazon Right Now */}
      {data.crossMarketSteals && data.crossMarketSteals.length > 0 && (
        <section className="v-card p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold tracking-tight">eBay Beats Amazon Right Now</h2>
              <p className="mt-0.5 text-sm" style={{ color: "var(--text-secondary)" }}>
                Parallel eBay Canada matches beating your Amazon all-in price and normal baseline.
              </p>
            </div>
            <Scale className="h-5 w-5" style={{ color: "var(--emerald)" }} />
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {data.crossMarketSteals.map((entry) => (
              <div
                key={entry.amazonItem.id}
                className="v-subcard flex items-center justify-between gap-3 p-3.5"
              >
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => onInspectCompare(entry.amazonItem.id)}
                    className="line-clamp-1 text-left text-sm font-semibold hover:underline"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {entry.amazonItem.title}
                  </button>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                    <span>{bucketLabel(entry.amazonItem.bucket)}</span>
                    <span>·</span>
                    <span style={{ color: "var(--emerald)" }}>
                      eBay {formatCurrency(entry.link.bestEbayAllInCad, "CAD")} vs Amz{" "}
                      {formatCurrency(entry.amazonBreakdown.allInPrice, "CAD")}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onInspectCompare(entry.amazonItem.id)}
                  className="v-btn shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                  style={{ background: "var(--emerald)" }}
                >
                  Compare
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Balanced 2-Column Row: Cart Value Chart + Recent Notable Drops */}
      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        <section className="v-card p-5 xl:col-span-6">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Cart Value Over Time</h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                14-day effective total of active Amazon Cart items
              </p>
            </div>
            <span className="text-sm font-semibold tabular-nums" style={{ color: "var(--emerald)" }}>
              {formatCurrency(data.cartTotals.currentEffectiveTotal, data.cartTotals.currency)}
            </span>
          </div>
          <CartValueChart series={data.cartValueSeries} currency={data.cartTotals.currency} />
        </section>

        <section className="v-card p-5 xl:col-span-6">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Notable Drops &amp; Strong Deals</h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Highest scoring discounts across your cart, watchlist, and manual items
              </p>
            </div>
          </div>

          {data.notableDrops.length === 0 ? (
            <div
              className="v-subcard flex h-56 items-center justify-center px-4 text-center text-sm"
              style={{ color: "var(--text-muted)" }}
            >
              No strong drops detected yet. Items appear here once they beat their 90-day median.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {data.notableDrops.map((item) => {
                const badge = tierBadgeStyle(item.dealTier);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onInspectItem(item.id)}
                    className="v-subcard flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:opacity-95"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{item.title}</div>
                      <div className="mt-0.5 flex items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                        <span>{bucketLabel(item.bucket)}</span>
                        <span>·</span>
                        <span className="truncate">{item.scoreReasons[0] || "Price drop"}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2.5">
                      <span
                        className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
                        style={{ background: badge.bg, color: badge.color }}
                      >
                        {item.dealScore}
                      </span>
                      <span className="text-sm font-semibold tabular-nums">
                        {formatCurrency(item.effectivePrice, item.currency)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
