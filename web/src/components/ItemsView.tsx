import { useEffect, useState } from "react";
import {
  Archive,
  BellOff,
  ExternalLink,
  RefreshCw,
  Scale,
  Search,
  ShoppingBag,
  Tag,
  Trash2,
} from "lucide-react";
import { api } from "../api";
import {
  bucketLabel,
  formatCurrency,
  formatRelativeTime,
  freshnessLabel,
  tierBadgeStyle,
} from "../format";
import type {
  AlertLog,
  CrossMarketComparisonDetail,
  ItemBucket,
  PriceSnapshot,
  SensitivityPreset,
  TrackedItem,
} from "../types";
import { PriceHistoryChart } from "./PriceChart";

interface ItemsViewProps {
  items: TrackedItem[];
  theme: "dark" | "light";
  selectedItemId: number | null;
  onSelectItem: (id: number) => void;
  onInspectCompare: (amazonItemId: number) => void;
  onItemsChanged: () => void;
  onOpenAddModal: () => void;
}

type HistoryChartMode = "all" | "365" | "90" | "snapshots";

const HISTORY_MODES: Array<{ id: HistoryChartMode; label: string }> = [
  { id: "all", label: "All-Time" },
  { id: "365", label: "1 Year" },
  { id: "90", label: "90 Days" },
  { id: "snapshots", label: "My Snapshots" },
];

const BUCKET_FILTERS: Array<{ id: ItemBucket | "all"; label: string }> = [
  { id: "all", label: "All Active" },
  { id: "amazon_cart", label: "Amazon Cart" },
  { id: "amazon_saved", label: "Saved for Later" },
  { id: "ebay_watchlist", label: "eBay Watchlist" },
  { id: "manual", label: "Manual" },
];

export function ItemsView({
  items,
  theme,
  selectedItemId,
  onSelectItem,
  onInspectCompare,
  onItemsChanged,
  onOpenAddModal,
}: ItemsViewProps) {
  const [bucketFilter, setBucketFilter] = useState<ItemBucket | "all">("all");
  const [search, setSearch] = useState("");
  const [chartMode, setChartMode] = useState<HistoryChartMode>("all");
  const [chartError, setChartError] = useState(false);
  const [detail, setDetail] = useState<{
    item: TrackedItem;
    snapshots: PriceSnapshot[];
    alerts: AlertLog[];
  } | null>(null);
  const [compareDetail, setCompareDetail] = useState<CrossMarketComparisonDetail | null>(null);
  const [targetDraft, setTargetDraft] = useState("");
  const [savingPatch, setSavingPatch] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const filtered = items.filter((item) => {
    if (bucketFilter !== "all" && item.bucket !== bucketFilter) return false;
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        item.title.toLowerCase().includes(q) ||
        item.externalId.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const activeId =
    selectedItemId && filtered.some((i) => i.id === selectedItemId)
      ? selectedItemId
      : filtered[0]?.id ?? null;

  useEffect(() => {
    setChartError(false);
  }, [activeId, chartMode, theme]);

  useEffect(() => {
    if (activeId === null) {
      setDetail(null);
      setCompareDetail(null);
      return;
    }
    let cancelled = false;
    api
      .getItemDetail(activeId)
      .then((res) => {
        if (cancelled) return;
        setDetail(res);
        setTargetDraft(res.item.targetPrice !== null ? String(res.item.targetPrice) : "");
        if (res.item.marketplace === "amazon") {
          api
            .getComparison(res.item.id)
            .then((cmp) => {
              if (!cancelled) setCompareDetail(cmp);
            })
            .catch(() => {
              if (!cancelled) setCompareDetail(null);
            });
        } else {
          setCompareDetail(null);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDetail(null);
          setCompareDetail(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, items]);

  async function handleSaveTarget() {
    if (!detail) return;
    setSavingPatch(true);
    setFeedback(null);
    try {
      const targetPrice = targetDraft.trim() ? Number.parseFloat(targetDraft.trim()) : null;
      await api.patchItem(detail.item.id, {
        targetPrice: targetPrice !== null && Number.isFinite(targetPrice) ? targetPrice : null,
      });
      onItemsChanged();
      setFeedback("Target price updated.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save target");
    } finally {
      setSavingPatch(false);
    }
  }

  async function handleSensitivityChange(val: string) {
    if (!detail) return;
    setSavingPatch(true);
    try {
      await api.patchItem(detail.item.id, {
        sensitivity: val === "default" ? null : (val as SensitivityPreset),
      });
      onItemsChanged();
    } finally {
      setSavingPatch(false);
    }
  }

  async function handleRefresh() {
    if (!detail) return;
    setRefreshing(true);
    setFeedback(null);
    try {
      const res = await api.refreshItem(detail.item.id);
      onItemsChanged();
      if (res.status === "throttled") {
        setFeedback("Marketplace returned a bot-check. Preserved your last valid price.");
      } else if (res.alertSent) {
        setFeedback("Refreshed and sent a Discord deal alert.");
      } else {
        setFeedback("Price refreshed.");
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Refresh failed");
    } finally {
      setRefreshing(false);
    }
  }

  async function handleSnooze() {
    if (!detail) return;
    await api.patchItem(detail.item.id, { snoozeDays: 7 });
    onItemsChanged();
    setFeedback("Snoozed Discord alerts for 7 days.");
  }

  async function handleArchive() {
    if (!detail) return;
    await api.patchItem(detail.item.id, { status: "archived" });
    onItemsChanged();
  }

  async function handleDelete() {
    if (!detail) return;
    await api.deleteItem(detail.item.id);
    onItemsChanged();
  }

  return (
    <div className="flex w-full flex-col gap-4">
      {/* Filter Bar */}
      <div className="v-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Item source buckets">
          {BUCKET_FILTERS.map((f) => {
            const active = bucketFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setBucketFilter(f.id)}
                className="v-btn rounded-lg px-3 py-1.5 text-xs font-medium"
                style={{
                  background: active ? "var(--accent-primary)" : "var(--bg-elevated)",
                  color: active ? "#ffffff" : "var(--text-secondary)",
                }}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-1 items-center justify-end gap-2 sm:flex-initial">
          <div className="relative w-full sm:w-64">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter items or ASIN..."
              className="v-input w-full py-1.5 pl-9 pr-3 text-sm"
            />
          </div>
        </div>
      </div>

      {/* Master-Detail Split Pane */}
      {filtered.length === 0 ? (
        <div className="v-card flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <ShoppingBag className="h-8 w-8" style={{ color: "var(--text-muted)" }} />
          <div className="text-base font-semibold">No items in this view yet</div>
          <p className="max-w-md text-sm" style={{ color: "var(--text-secondary)" }}>
            Open your Amazon Cart or eBay Watchlist with the companion extension, or add any product URL manually.
          </p>
          <button
            type="button"
            onClick={onOpenAddModal}
            className="v-btn mt-1 rounded-lg px-4 py-2 text-xs font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
          >
            Track First Product
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Item List */}
          <div className="v-card flex max-h-[760px] flex-col gap-1.5 overflow-y-auto p-3 lg:col-span-5">
            {filtered.map((item) => {
              const selected = item.id === activeId;
              const badge = tierBadgeStyle(item.dealTier);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectItem(item.id)}
                  className="flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors"
                  style={{
                    background: selected ? "var(--bg-hover)" : "transparent",
                    borderColor: selected ? "var(--accent-primary)" : "transparent",
                  }}
                >
                  {item.imageUrl ? (
                    <img
                      src={item.imageUrl}
                      alt=""
                      className="h-12 w-12 shrink-0 rounded-lg bg-white object-contain p-1"
                    />
                  ) : (
                    <div
                      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg"
                      style={{ background: "var(--bg-elevated)" }}
                    >
                      <ShoppingBag className="h-5 w-5" style={{ color: "var(--text-muted)" }} />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="line-clamp-1 text-sm font-medium">{item.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                      <span>{bucketLabel(item.bucket)}</span>
                      <span
                        className="rounded-full px-2 py-0.5 font-semibold tabular-nums"
                        style={{ background: badge.bg, color: badge.color }}
                      >
                        {badge.label} · {item.dealScore}
                      </span>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <div className="text-sm font-semibold tabular-nums">
                      {formatCurrency(item.effectivePrice, item.currency)}
                    </div>
                    {item.couponDiscount > 0 && (
                      <div className="text-xs tabular-nums" style={{ color: "var(--amber)" }}>
                        -{formatCurrency(item.couponDiscount, item.currency)}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Item Inspector */}
          <div className="v-card flex flex-col gap-5 p-5 lg:col-span-7">
            {detail ? (
              <>
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="flex min-w-0 flex-1 items-start gap-3.5">
                    {detail.item.imageUrl ? (
                      <img
                        src={detail.item.imageUrl}
                        alt=""
                        className="h-16 w-16 shrink-0 rounded-xl bg-white object-contain p-1.5"
                      />
                    ) : null}
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold leading-snug">{detail.item.title}</h2>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                        <span>{bucketLabel(detail.item.bucket)}</span>
                        <span>·</span>
                        <span>{detail.item.marketplace.toUpperCase()} ({detail.item.region})</span>
                        <span>·</span>
                        <span>{freshnessLabel(detail.item.freshnessStatus)}</span>
                        <span>·</span>
                        <span className="tabular-nums">Updated {formatRelativeTime(detail.item.updatedAt)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <a
                      href={detail.item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                      style={{ background: "var(--accent-primary)" }}
                    >
                      Open Listing <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <button
                      type="button"
                      onClick={handleRefresh}
                      disabled={refreshing}
                      className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
                      Refresh
                    </button>
                  </div>
                </div>

                {/* Price Breakdown Row */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="v-subcard p-3">
                    <div className="text-xs" style={{ color: "var(--text-secondary)" }}>Effective Landed</div>
                    <div className="mt-1 text-lg font-semibold tabular-nums" style={{ color: "var(--emerald)" }}>
                      {formatCurrency(detail.item.effectivePrice, detail.item.currency)}
                    </div>
                  </div>
                  <div className="v-subcard p-3">
                    <div className="text-xs" style={{ color: "var(--text-secondary)" }}>90-Day Median</div>
                    <div className="mt-1 text-lg font-semibold tabular-nums">
                      {formatCurrency(detail.item.median90d ?? detail.item.camelAvg90d, detail.item.currency)}
                    </div>
                  </div>
                  <div className="v-subcard p-3">
                    <div className="text-xs" style={{ color: "var(--text-secondary)" }}>All-Time Low</div>
                    <div className="mt-1 text-lg font-semibold tabular-nums">
                      {formatCurrency(
                        detail.item.camelAtlPrice ?? detail.item.lowestObserved,
                        detail.item.currency,
                      )}
                    </div>
                  </div>
                  <div className="v-subcard p-3">
                    <div className="text-xs" style={{ color: "var(--text-secondary)" }}>Deal Score</div>
                    <div className="mt-1 text-lg font-semibold tabular-nums">
                      {detail.item.dealScore} / 100
                    </div>
                  </div>
                </div>

                {/* Score Explanation & Coupon */}
                <div className="v-subcard flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold" style={{ color: "var(--text-primary)" }}>
                      Why this score:
                    </span>
                    <span style={{ color: "var(--text-secondary)" }}>
                      {detail.item.scoreReasons.join(" · ")}
                    </span>
                  </div>
                  {detail.item.couponDiscount > 0 && (
                    <span
                      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium tabular-nums"
                      style={{ background: "var(--amber-soft)", color: "var(--amber)" }}
                    >
                      <Tag className="h-3 w-3" />
                      {detail.item.couponText || `-${formatCurrency(detail.item.couponDiscount, detail.item.currency)} coupon`}
                    </span>
                  )}
                </div>

                {/* Full-Lifetime Amazon Graph or Tracked Snapshot History */}
                {detail.item.marketplace === "amazon" ? (
                  <div className="v-subcard flex flex-col gap-3 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold">Amazon Price History</div>
                        <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                          {chartMode === "snapshots" || chartError
                            ? "Local Vantage extension and scheduler price snapshots"
                            : "Full listing history via Keepa · Buy Box, Amazon, and New 3P"}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        {HISTORY_MODES.map((m) => {
                          const active = chartMode === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setChartError(false);
                                setChartMode(m.id);
                              }}
                              className="v-btn rounded-lg px-2.5 py-1 text-xs font-medium"
                              style={{
                                background: active ? "var(--accent-primary)" : "var(--bg-surface)",
                                color: active ? "#ffffff" : "var(--text-secondary)",
                              }}
                            >
                              {m.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {chartMode !== "snapshots" && !chartError ? (
                      <div
                        className="overflow-hidden rounded-xl border"
                        style={{
                          borderColor: "var(--border-subtle)",
                          background: theme === "light" ? "#ffffff" : "#111622",
                        }}
                      >
                        <img
                          key={`${detail.item.id}-${chartMode}-${theme}`}
                          src={`/api/items/${detail.item.id}/history-chart?range=${chartMode}&theme=${theme}`}
                          alt={`${detail.item.title} full price history graph`}
                          onError={() => setChartError(true)}
                          className="block h-auto w-full object-contain"
                        />
                      </div>
                    ) : (
                      <PriceHistoryChart
                        snapshots={detail.snapshots}
                        currency={detail.item.currency}
                        median90d={detail.item.median90d ?? detail.item.camelAvg90d}
                        atlPrice={detail.item.camelAtlPrice ?? detail.item.lowestObserved}
                      />
                    )}
                  </div>
                ) : (
                  <PriceHistoryChart
                    snapshots={detail.snapshots}
                    currency={detail.item.currency}
                    median90d={detail.item.median90d ?? detail.item.camelAvg90d}
                    atlPrice={detail.item.camelAtlPrice ?? detail.item.lowestObserved}
                  />
                )}

                {/* Parallel eBay Canada Comparison Card */}
                {detail.item.marketplace === "amazon" && compareDetail && (
                  <div className="v-subcard flex flex-wrap items-center justify-between gap-3 p-3.5">
                    <div className="flex min-w-0 flex-1 items-start gap-2.5">
                      <Scale
                        className="mt-0.5 h-4 w-4 shrink-0"
                        style={{
                          color:
                            compareDetail.link.winner === "ebay"
                              ? "var(--emerald)"
                              : "var(--accent-primary)",
                        }}
                      />
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                          <span>Parallel eBay Canada Check</span>
                          <span
                            className="rounded-full px-2 py-0.5 tabular-nums"
                            style={{
                              background:
                                compareDetail.link.winner === "ebay"
                                  ? "var(--emerald-soft)"
                                  : "var(--bg-surface)",
                              color:
                                compareDetail.link.winner === "ebay"
                                  ? "var(--emerald)"
                                  : "var(--text-secondary)",
                            }}
                          >
                            {compareDetail.link.winner === "ebay"
                              ? `eBay saves ${formatCurrency(compareDetail.link.savingsCad, "CAD")}`
                              : compareDetail.link.winner === "amazon"
                                ? "Amazon wins all-in"
                                : compareDetail.link.winner === "tie"
                                  ? "Tie all-in"
                                  : "Pending scan"}
                          </span>
                        </div>
                        <div className="mt-0.5 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                          Amazon all-in: {formatCurrency(compareDetail.amazonBreakdown.allInPrice, detail.item.currency)}
                          {compareDetail.link.bestEbayAllInCad !== null
                            ? ` · Best eBay: ${formatCurrency(compareDetail.link.bestEbayAllInCad, "CAD")}`
                            : ` · Query: "${compareDetail.link.query}"`}
                          {` · ${compareDetail.taxProfile.label}`}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onInspectCompare(detail.item.id)}
                        className="v-btn rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        Compare
                      </button>
                      <a
                        href={compareDetail.searchUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="v-btn inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
                        style={{ background: "var(--accent-primary)" }}
                      >
                        eBay.ca <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                )}

                {/* Target Price & Alert Controls */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="v-subcard flex flex-col gap-2 p-3.5">
                    <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                      Custom Target Price ({detail.item.currency})
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={targetDraft}
                        onChange={(e) => setTargetDraft(e.target.value)}
                        placeholder="e.g. 129.99"
                        className="v-input w-full px-3 py-1.5 tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={handleSaveTarget}
                        disabled={savingPatch}
                        className="v-btn shrink-0 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                        style={{ background: "var(--accent-primary)" }}
                      >
                        Save
                      </button>
                    </div>
                  </div>

                  <div className="v-subcard flex flex-col gap-2 p-3.5">
                    <label className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                      Alert Sensitivity Override
                    </label>
                    <select
                      value={detail.item.sensitivity ?? "default"}
                      onChange={(e) => handleSensitivityChange(e.target.value)}
                      className="v-input w-full px-3 py-1.5"
                    >
                      <option value="default">Use Global Default</option>
                      <option value="strict">Strict (80+ Steals Only)</option>
                      <option value="strong">Strong Deals (65+)</option>
                      <option value="target_only">Target Price Only</option>
                      <option value="muted">Muted</option>
                    </select>
                  </div>
                </div>

                {feedback && (
                  <p className="text-xs font-medium" style={{ color: "var(--emerald)" }}>
                    {feedback}
                  </p>
                )}

                {/* Secondary Actions */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3" style={{ borderColor: "var(--border-subtle)" }}>
                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                    {detail.item.snoozedUntil
                      ? `Snoozed until ${new Date(detail.item.snoozedUntil).toLocaleDateString()}`
                      : `Quantity: ${detail.item.quantity}`}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleSnooze}
                      className="v-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <BellOff className="h-3.5 w-3.5" /> Snooze 7d
                    </button>
                    <button
                      type="button"
                      onClick={handleArchive}
                      className="v-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <Archive className="h-3.5 w-3.5" /> Archive
                    </button>
                    <button
                      type="button"
                      onClick={handleDelete}
                      aria-label="Delete item"
                      className="v-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--rose)",
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex h-64 items-center justify-center text-sm" style={{ color: "var(--text-muted)" }}>
                Select an item from the list to inspect price history.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
