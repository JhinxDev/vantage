import { useEffect, useState } from "react";
import {
  CheckCircle2,
  ExternalLink,
  Flame,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Scale,
  Search,
  ShoppingBag,
  SlidersHorizontal,
  TrendingDown,
  X,
} from "lucide-react";
import { api } from "../api";
import { bucketLabel, formatCurrency, formatRelativeTime } from "../format";
import type {
  CanadianProvinceCode,
  CrossMarketComparisonDetail,
  CrossMarketComparisonSummary,
  CrossMarketMatchTier,
  CrossMarketWinner,
  EbayBuyingFormat,
  EbayConditionFilter,
  TaxFeeSummary,
} from "../types";

interface CompareViewProps {
  selectedAmazonItemId: number | null;
  onSelectAmazonItem: (id: number | null) => void;
  onChanged: () => void;
  onTrackPromoted?: (itemId: number) => void;
}

const PROVINCE_OPTIONS: Array<{ code: CanadianProvinceCode; label: string }> = [
  { code: "QC", label: "Quebec (14.975% GST+QST)" },
  { code: "ON", label: "Ontario (13% HST)" },
  { code: "BC", label: "British Columbia (12% GST+PST)" },
  { code: "AB", label: "Alberta (5% GST)" },
  { code: "MB", label: "Manitoba (12% GST+RST)" },
  { code: "SK", label: "Saskatchewan (11% GST+PST)" },
  { code: "NB", label: "New Brunswick (15% HST)" },
  { code: "NL", label: "Newfoundland & Labrador (15% HST)" },
  { code: "NS", label: "Nova Scotia (14% HST)" },
  { code: "PE", label: "Prince Edward Island (15% HST)" },
  { code: "NT", label: "Northwest Territories (5% GST)" },
  { code: "NU", label: "Nunavut (5% GST)" },
  { code: "YT", label: "Yukon (5% GST)" },
  { code: "CUSTOM", label: "Custom Tax %" },
];

function matchTierBadge(tier: CrossMarketMatchTier): { bg: string; color: string; label: string } {
  switch (tier) {
    case "steal":
      return { bg: "var(--emerald-soft)", color: "var(--emerald)", label: "eBay Steal" };
    case "strong":
      return { bg: "var(--accent-soft)", color: "var(--accent-hover)", label: "Strong Deal" };
    case "cheaper":
      return { bg: "var(--amber-soft)", color: "var(--amber)", label: "Cheaper" };
    default:
      return { bg: "var(--bg-elevated)", color: "var(--text-muted)", label: "Amazon Wins" };
  }
}

function winnerPill(summary: CrossMarketComparisonSummary): { bg: string; color: string; label: string } {
  const { winner, bestMatchTier, savingsCad } = summary.link;
  if (winner === "ebay" && bestMatchTier === "steal") {
    return {
      bg: "var(--emerald-soft)",
      color: "var(--emerald)",
      label: savingsCad ? `eBay Steal -${formatCurrency(savingsCad, "CAD")}` : "eBay Steal",
    };
  }
  if (winner === "ebay" && bestMatchTier === "strong") {
    return {
      bg: "var(--accent-soft)",
      color: "var(--accent-hover)",
      label: savingsCad ? `eBay -${formatCurrency(savingsCad, "CAD")}` : "eBay Strong",
    };
  }
  if (winner === "ebay") {
    return {
      bg: "var(--amber-soft)",
      color: "var(--amber)",
      label: savingsCad ? `eBay -${formatCurrency(savingsCad, "CAD")}` : "eBay Cheaper",
    };
  }
  if (winner === "amazon") {
    return { bg: "var(--bg-surface)", color: "var(--text-secondary)", label: "Amazon Wins" };
  }
  if (winner === "tie") {
    return { bg: "var(--bg-surface)", color: "var(--text-secondary)", label: "Tie" };
  }
  return { bg: "var(--bg-surface)", color: "var(--text-muted)", label: "Pending Scan" };
}

type WinnerFilter = "all" | "deals" | CrossMarketWinner;

export function CompareView({
  selectedAmazonItemId,
  onSelectAmazonItem,
  onChanged,
  onTrackPromoted,
}: CompareViewProps) {
  const [comparisons, setComparisons] = useState<CrossMarketComparisonSummary[]>([]);
  const [ebayApiConfigured, setEbayApiConfigured] = useState(false);
  const [taxSettings, setTaxSettings] = useState<TaxFeeSummary | null>(null);
  const [detail, setDetail] = useState<CrossMarketComparisonDetail | null>(null);
  const [loading, setLoading] = useState(true);

  const [winnerFilter, setWinnerFilter] = useState<WinnerFilter>("all");
  const [bucketFilter, setBucketFilter] = useState<"all" | "amazon_cart" | "amazon_saved">("all");
  const [search, setSearch] = useState("");

  const [showConfigPanel, setShowConfigPanel] = useState(false);
  const [taxProvince, setTaxProvince] = useState<CanadianProvinceCode>("ON");
  const [customTaxRate, setCustomTaxRate] = useState("");
  const [applyTaxOnEbay, setApplyTaxOnEbay] = useState(true);
  const [importFeePct, setImportFeePct] = useState("0");
  const [nonPrimeShipping, setNonPrimeShipping] = useState("6.99");
  const [ebayClientId, setEbayClientId] = useState("");
  const [ebayClientSecret, setEbayClientSecret] = useState("");
  const [savingTax, setSavingTax] = useState(false);

  const [editQuery, setEditQuery] = useState("");
  const [editInclude, setEditInclude] = useState("");
  const [editExclude, setEditExclude] = useState("");
  const [editCondition, setEditCondition] = useState<EbayConditionFilter>("any");
  const [editFormat, setEditFormat] = useState<EbayBuyingFormat>("bin");
  const [editCanadaOnly, setEditCanadaOnly] = useState(true);
  const [editNotify, setEditNotify] = useState(true);

  const [savingLink, setSavingLink] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanningAll, setScanningAll] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function loadComparisons(preferredId?: number | null) {
    try {
      const res = await api.listComparisons();
      setComparisons(res.comparisons);
      setEbayApiConfigured(res.ebayApiConfigured);
      setTaxSettings(res.taxSettings);
      setTaxProvince(res.taxSettings.taxProvince);
      setCustomTaxRate(
        res.taxSettings.customTaxRatePct !== null ? String(res.taxSettings.customTaxRatePct) : "",
      );
      setApplyTaxOnEbay(res.taxSettings.applyTaxOnEbay);
      setImportFeePct(String(res.taxSettings.ebayImportFeePct));
      setNonPrimeShipping(String(res.taxSettings.amazonNonPrimeShipping));

      const targetId =
        preferredId !== undefined
          ? preferredId
          : selectedAmazonItemId && res.comparisons.some((c) => c.amazonItem.id === selectedAmazonItemId)
            ? selectedAmazonItemId
            : res.comparisons[0]?.amazonItem.id ?? null;

      if (targetId !== null && res.comparisons.some((c) => c.amazonItem.id === targetId)) {
        onSelectAmazonItem(targetId);
        await loadDetail(targetId);
      } else {
        setDetail(null);
      }
    } finally {
      setLoading(false);
    }
  }

  async function loadDetail(amazonItemId: number) {
    const d = await api.getComparison(amazonItemId);
    setDetail(d);
    setEditQuery(d.link.query);
    setEditInclude(d.link.includeKeywords.join(", "));
    setEditExclude(d.link.excludeKeywords.join(", "));
    setEditCondition(d.link.conditionFilter);
    setEditFormat(d.link.buyingFormat);
    setEditCanadaOnly(d.link.canadaOnly);
    setEditNotify(d.link.notifyDiscord);
  }

  useEffect(() => {
    void loadComparisons(selectedAmazonItemId ?? undefined);
  }, []);

  const filtered = comparisons.filter((c) => {
    if (bucketFilter !== "all" && c.amazonItem.bucket !== bucketFilter) return false;
    if (winnerFilter === "deals") {
      if (
        !(
          c.link.winner === "ebay" &&
          (c.link.bestMatchTier === "steal" || c.link.bestMatchTier === "strong")
        )
      ) {
        return false;
      }
    } else if (winnerFilter !== "all" && c.link.winner !== winnerFilter) {
      return false;
    }
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      return (
        c.amazonItem.title.toLowerCase().includes(q) ||
        c.link.query.toLowerCase().includes(q) ||
        c.amazonItem.externalId.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const activeId =
    selectedAmazonItemId && filtered.some((c) => c.amazonItem.id === selectedAmazonItemId)
      ? selectedAmazonItemId
      : filtered[0]?.amazonItem.id ?? null;

  useEffect(() => {
    if (activeId !== null && (!detail || detail.amazonItem.id !== activeId)) {
      void loadDetail(activeId);
    }
  }, [activeId]);

  const ebayDealsCount = comparisons.filter(
    (c) =>
      c.link.winner === "ebay" &&
      (c.link.bestMatchTier === "steal" || c.link.bestMatchTier === "strong"),
  ).length;
  const ebayStealsCount = comparisons.filter(
    (c) => c.link.winner === "ebay" && c.link.bestMatchTier === "steal",
  ).length;
  const totalSavings = comparisons.reduce((sum, c) => {
    if (c.link.winner === "ebay" && c.link.savingsCad && c.link.savingsCad > 0) {
      return sum + c.link.savingsCad;
    }
    return sum;
  }, 0);

  async function handleSaveLink(e: React.FormEvent) {
    e.preventDefault();
    if (!detail) return;
    setSavingLink(true);
    setFeedback(null);
    try {
      const res = await api.patchComparison(detail.amazonItem.id, {
        query: editQuery.trim(),
        includeKeywords: editInclude
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        excludeKeywords: editExclude
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        conditionFilter: editCondition,
        buyingFormat: editFormat,
        canadaOnly: editCanadaOnly,
        notifyDiscord: editNotify,
      });
      setDetail(res.comparison);
      await loadComparisons(detail.amazonItem.id);
      onChanged();
      setFeedback("Search filters saved and existing matches recalculated.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save comparison settings");
    } finally {
      setSavingLink(false);
    }
  }

  async function handleResetQuery() {
    if (!detail) return;
    setSavingLink(true);
    setFeedback(null);
    try {
      const res = await api.patchComparison(detail.amazonItem.id, { resetQuery: true });
      setDetail(res.comparison);
      setEditQuery(res.comparison.link.query);
      setEditExclude(res.comparison.link.excludeKeywords.join(", "));
      await loadComparisons(detail.amazonItem.id);
      setFeedback("Query reset from Amazon title.");
    } finally {
      setSavingLink(false);
    }
  }

  async function handleScanSingle() {
    if (!detail) return;
    setScanning(true);
    setFeedback(null);
    try {
      const res = await api.scanComparison(detail.amazonItem.id);
      await loadComparisons(detail.amazonItem.id);
      onChanged();
      if (res.error) {
        setFeedback(`eBay API error: ${res.error}`);
      } else if (res.mode === "extension_research") {
        setFeedback(
          "Zero-API mode active: click 'Scan on eBay.ca' or use 'Sweep Amazon vs eBay' in your browser extension.",
        );
      } else {
        setFeedback(res.link.verdict || "Comparison updated via eBay Browse API.");
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setScanning(false);
    }
  }

  async function handleScanAll() {
    setScanningAll(true);
    setFeedback(null);
    try {
      const res = await api.scanAllComparisons();
      await loadComparisons(selectedAmazonItemId ?? undefined);
      onChanged();
      if (res.mode === "extension_research") {
        setFeedback(
          `${res.queueLength} Amazon item(s) queued. Open Vantage Companion popup and click 'Sweep Amazon vs eBay' (or add free eBay API keys below).`,
        );
        setShowConfigPanel(true);
      } else {
        setFeedback(`Scanned ${res.scanned} item(s) via eBay Browse API (${res.alertsSent} alert(s) sent).`);
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Scan all failed");
    } finally {
      setScanningAll(false);
    }
  }

  async function handleSaveTaxAndApi(e: React.FormEvent) {
    e.preventDefault();
    setSavingTax(true);
    setFeedback(null);
    try {
      const payload: Parameters<typeof api.updateSettings>[0] = {
        taxProvince,
        customTaxRatePct:
          taxProvince === "CUSTOM" && customTaxRate.trim()
            ? Number.parseFloat(customTaxRate)
            : null,
        applyTaxOnEbay,
        ebayImportFeePct: Number.parseFloat(importFeePct) || 0,
        amazonNonPrimeShipping: Number.parseFloat(nonPrimeShipping) || 0,
      };
      if (ebayClientId.trim() && ebayClientSecret.trim()) {
        payload.ebayClientId = ebayClientId.trim();
        payload.ebayClientSecret = ebayClientSecret.trim();
      }
      await api.updateSettings(payload);
      setEbayClientId("");
      setEbayClientSecret("");
      await loadComparisons(selectedAmazonItemId ?? undefined);
      onChanged();
      setFeedback("Tax, fee, and API settings saved. All comparisons recalculated.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSavingTax(false);
    }
  }

  async function handleTrackMatch(matchId: number) {
    const res = await api.patchComparisonMatch(matchId, "tracked");
    if (detail) await loadComparisons(detail.amazonItem.id);
    onChanged();
    if (res.trackedItem && onTrackPromoted) {
      onTrackPromoted(res.trackedItem.id);
    }
  }

  async function handleDismissMatch(matchId: number) {
    await api.patchComparisonMatch(matchId, "dismissed");
    if (detail) await loadComparisons(detail.amazonItem.id);
    onChanged();
  }

  if (loading) {
    return (
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="v-card h-28 animate-pulse" />
        ))}
      </div>
    );
  }

  const bestMatch = detail?.matches[0] ?? null;

  return (
    <div className="flex w-full flex-col gap-5">
      {/* Top KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="v-card flex flex-col justify-between gap-2.5 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Linked Amazon Items
            </span>
            <Scale className="h-4 w-4" style={{ color: "var(--accent-primary)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums">{comparisons.length}</div>
          <div className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
            {comparisons.filter((c) => c.link.lastComparedAt).length} scanned on eBay Canada
          </div>
        </div>

        <div className="v-card flex flex-col justify-between gap-2.5 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              eBay Better Deals
            </span>
            <Flame className="h-4 w-4" style={{ color: "var(--emerald)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums" style={{ color: "var(--emerald)" }}>
            {ebayDealsCount}
          </div>
          <div className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
            {ebayStealsCount} steal{ebayStealsCount === 1 ? "" : "s"} meeting 80+ alert bar
          </div>
        </div>

        <div className="v-card flex flex-col justify-between gap-2.5 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Potential All-In Savings
            </span>
            <TrendingDown className="h-4 w-4" style={{ color: "var(--emerald)" }} />
          </div>
          <div className="text-2xl font-semibold tabular-nums">
            {formatCurrency(totalSavings, "CAD")}
          </div>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>
            Across all items where eBay beats Amazon
          </div>
        </div>

        <div className="v-card flex flex-col justify-between gap-2.5 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
              Tax &amp; Scan Mode
            </span>
            <SlidersHorizontal className="h-4 w-4" style={{ color: "var(--text-secondary)" }} />
          </div>
          <div className="text-lg font-semibold leading-tight tabular-nums">
            {taxSettings?.taxLabel || "ON 13% HST"}
          </div>
          <div className="text-xs" style={{ color: "var(--text-muted)" }}>
            {ebayApiConfigured ? "eBay Browse API active" : "Extension Queue Sweep ready"}
          </div>
        </div>
      </div>

      {/* Filter & Actions Bar */}
      <div className="v-card flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Comparison filters">
          {(
            [
              { id: "all", label: "All Linked" },
              { id: "deals", label: "eBay Steals & Deals" },
              { id: "ebay", label: "eBay Cheaper" },
              { id: "amazon", label: "Amazon Wins" },
              { id: "pending", label: "Pending Scan" },
            ] as Array<{ id: WinnerFilter; label: string }>
          ).map((f) => {
            const active = winnerFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setWinnerFilter(f.id)}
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
          <select
            aria-label="Filter by Amazon bucket"
            value={bucketFilter}
            onChange={(e) => setBucketFilter(e.target.value as "all" | "amazon_cart" | "amazon_saved")}
            className="v-input ml-1 px-2.5 py-1.5 text-xs"
          >
            <option value="all">Cart + Saved</option>
            <option value="amazon_cart">Cart Only</option>
            <option value="amazon_saved">Saved Only</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full sm:w-56">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter items or query..."
              className="v-input w-full py-1.5 pl-9 pr-3 text-sm"
            />
          </div>

          <button
            type="button"
            onClick={() => setShowConfigPanel((v) => !v)}
            className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
            style={{
              background: showConfigPanel ? "var(--accent-soft)" : "var(--bg-elevated)",
              borderColor: showConfigPanel ? "var(--accent-primary)" : "var(--border-subtle)",
              color: showConfigPanel ? "var(--accent-hover)" : "var(--text-primary)",
            }}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Tax &amp; API
          </button>

          <button
            type="button"
            onClick={() => void handleScanAll()}
            disabled={scanningAll}
            className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanningAll ? "animate-spin" : ""}`} />
            {scanningAll ? "Scanning..." : "Scan All"}
          </button>
        </div>
      </div>

      {/* Collapsible Tax, Fee & eBay API Panel */}
      {showConfigPanel && (
        <form onSubmit={handleSaveTaxAndApi} className="v-card flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">Canadian Taxes, Landed Fees &amp; eBay API</h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Applied consistently to both Amazon.ca and eBay Canada so every winner reflects real checkout totals.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowConfigPanel(false)}
              aria-label="Close tax and API settings"
              className="rounded-lg p-1"
              style={{ color: "var(--text-muted)" }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
              Province / Tax Rate
              <select
                value={taxProvince}
                onChange={(e) => setTaxProvince(e.target.value as CanadianProvinceCode)}
                className="v-input px-3 py-1.5 text-sm"
              >
                {PROVINCE_OPTIONS.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>

            {taxProvince === "CUSTOM" && (
              <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
                Custom Tax %
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  max="35"
                  value={customTaxRate}
                  onChange={(e) => setCustomTaxRate(e.target.value)}
                  className="v-input px-3 py-1.5 text-sm tabular-nums"
                />
              </label>
            )}

            <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
              Cross-Border Import Buffer (%)
              <input
                type="number"
                step="0.5"
                min="0"
                max="35"
                value={importFeePct}
                onChange={(e) => setImportFeePct(e.target.value)}
                className="v-input px-3 py-1.5 text-sm tabular-nums"
              />
            </label>

            <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
              Amazon Non-Prime Ship (&lt;$35 CAD)
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={nonPrimeShipping}
                onChange={(e) => setNonPrimeShipping(e.target.value)}
                className="v-input px-3 py-1.5 text-sm tabular-nums"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
              <input
                type="checkbox"
                checked={applyTaxOnEbay}
                onChange={(e) => setApplyTaxOnEbay(e.target.checked)}
              />
              Apply province tax to eBay Canada listings (uncheck for tax-exempt private sellers)
            </label>
          </div>

          <div className="v-subcard grid grid-cols-1 gap-3 p-3.5 sm:grid-cols-3">
            <div className="sm:col-span-3 flex items-center gap-2 text-xs font-semibold">
              <KeyRound className="h-3.5 w-3.5" style={{ color: "var(--accent-primary)" }} />
              {ebayApiConfigured
                ? "eBay Browse API Connected (24/7 automatic polling active)"
                : "Optional: Add eBay Developer Browse API keys for unattended 24/7 polling"}
            </div>
            <input
              type="text"
              value={ebayClientId}
              onChange={(e) => setEbayClientId(e.target.value)}
              placeholder="eBay App Client ID"
              className="v-input px-3 py-1.5 text-xs"
            />
            <input
              type="password"
              value={ebayClientSecret}
              onChange={(e) => setEbayClientSecret(e.target.value)}
              placeholder="eBay Client Secret"
              className="v-input px-3 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={savingTax}
              className="v-btn rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white"
              style={{ background: "var(--accent-primary)" }}
            >
              {savingTax ? "Saving..." : "Save Tax & API Settings"}
            </button>
          </div>
        </form>
      )}

      {feedback && (
        <div
          className="v-subcard flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-medium"
          style={{ color: "var(--emerald)" }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Dismiss message"
            style={{ color: "var(--text-muted)" }}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Master-Detail Split Pane */}
      {filtered.length === 0 ? (
        <div className="v-card flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
          <Scale className="h-8 w-8" style={{ color: "var(--text-muted)" }} />
          <div className="text-base font-semibold">No matching Amazon comparisons</div>
          <p className="max-w-md text-sm" style={{ color: "var(--text-secondary)" }}>
            Sync your Amazon Cart or Saved for Later items with the companion extension, or widen the filter above.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Scannable Queue */}
          <div className="v-card flex max-h-[820px] flex-col gap-1.5 overflow-y-auto p-3 lg:col-span-5">
            {filtered.map((summary) => {
              const selected = summary.amazonItem.id === activeId;
              const pill = winnerPill(summary);
              return (
                <button
                  key={summary.amazonItem.id}
                  type="button"
                  onClick={() => onSelectAmazonItem(summary.amazonItem.id)}
                  className="flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors"
                  style={{
                    background: selected ? "var(--bg-hover)" : "transparent",
                    borderColor: selected ? "var(--accent-primary)" : "transparent",
                  }}
                >
                  {summary.amazonItem.imageUrl ? (
                    <img
                      src={summary.amazonItem.imageUrl}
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
                    <div className="line-clamp-1 text-sm font-medium">{summary.amazonItem.title}</div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <span style={{ color: "var(--text-muted)" }}>
                        {bucketLabel(summary.amazonItem.bucket)}
                      </span>
                      <span
                        className="rounded-full px-2 py-0.5 font-semibold tabular-nums"
                        style={{ background: pill.bg, color: pill.color }}
                      >
                        {pill.label}
                      </span>
                    </div>
                  </div>

                  <div className="shrink-0 text-right tabular-nums">
                    <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                      Amz {formatCurrency(summary.amazonBreakdown.allInPrice, "CAD")}
                    </div>
                    <div
                      className="text-sm font-semibold"
                      style={{
                        color:
                          summary.link.winner === "ebay"
                            ? "var(--emerald)"
                            : "var(--text-primary)",
                      }}
                    >
                      {summary.link.bestEbayAllInCad !== null
                        ? formatCurrency(summary.link.bestEbayAllInCad, "CAD")
                        : "—"}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Right Head-to-Head Inspector */}
          <div className="v-card flex flex-col gap-5 p-5 lg:col-span-7">
            {detail ? (
              <>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex w-full min-w-0 flex-1 items-start gap-3">
                    {detail.amazonItem.imageUrl && (
                      <img
                        src={detail.amazonItem.imageUrl}
                        alt=""
                        className="h-14 w-14 shrink-0 rounded-xl bg-white object-contain p-1"
                      />
                    )}
                    <div className="min-w-0">
                      <h2 className="text-base font-semibold leading-snug">
                        {detail.amazonItem.title}
                      </h2>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                        <span>{bucketLabel(detail.amazonItem.bucket)}</span>
                        <span>·</span>
                        <span>{detail.taxProfile.label}</span>
                        {detail.link.lastComparedAt && (
                          <>
                            <span>·</span>
                            <span className="tabular-nums">
                              Checked {formatRelativeTime(detail.link.lastComparedAt)}
                            </span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={detail.searchUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                      style={{ background: "var(--accent-primary)" }}
                    >
                      Scan on eBay.ca <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    <a
                      href={detail.soldCompsUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--bg-elevated)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      Sold Comps <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                    {ebayApiConfigured && (
                      <button
                        type="button"
                        onClick={() => void handleScanSingle()}
                        disabled={scanning}
                        className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                        style={{
                          background: "var(--bg-elevated)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--text-primary)",
                        }}
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
                        {scanning ? "Scanning..." : "Scan API"}
                      </button>
                    )}
                  </div>
                </div>

                {/* Head-to-Head All-In Breakdown */}
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div
                    className="rounded-xl border p-4"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor:
                        detail.link.winner === "amazon"
                          ? "var(--emerald)"
                          : "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                        Amazon.ca All-In
                      </span>
                      {detail.link.winner === "amazon" && (
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-semibold"
                          style={{ background: "var(--emerald-soft)", color: "var(--emerald)" }}
                        >
                          Winner
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 text-2xl font-semibold tabular-nums">
                      {formatCurrency(detail.amazonBreakdown.allInPrice, detail.amazonItem.currency)}
                    </div>
                    <div className="mt-2.5 flex flex-col gap-1 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                      <div className="flex justify-between">
                        <span>Item price</span>
                        <span>{formatCurrency(detail.amazonBreakdown.listedPrice, detail.amazonItem.currency)}</span>
                      </div>
                      {detail.amazonBreakdown.couponDiscount > 0 && (
                        <div className="flex justify-between" style={{ color: "var(--amber)" }}>
                          <span>Clippable coupon</span>
                          <span>-{formatCurrency(detail.amazonBreakdown.couponDiscount, detail.amazonItem.currency)}</span>
                        </div>
                      )}
                      <div className="flex justify-between">
                        <span>Shipping</span>
                        <span>
                          {detail.amazonBreakdown.shipping > 0
                            ? formatCurrency(detail.amazonBreakdown.shipping, detail.amazonItem.currency)
                            : "Free"}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Est. tax ({detail.amazonBreakdown.taxRatePct}%)</span>
                        <span>{formatCurrency(detail.amazonBreakdown.estimatedTax, detail.amazonItem.currency)}</span>
                      </div>
                    </div>
                    <a
                      href={detail.amazonItem.url}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 inline-flex items-center gap-1 text-xs font-medium"
                      style={{ color: "var(--accent-hover)" }}
                    >
                      Open Amazon listing <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>

                  <div
                    className="rounded-xl border p-4"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor:
                        detail.link.winner === "ebay"
                          ? "var(--emerald)"
                          : "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
                        Best eBay Canada All-In
                      </span>
                      {detail.link.winner === "ebay" && (
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-semibold"
                          style={{ background: "var(--emerald-soft)", color: "var(--emerald)" }}
                        >
                          {detail.link.bestMatchTier === "steal" ? "Steal Winner" : "Winner"}
                        </span>
                      )}
                    </div>
                    <div
                      className="mt-1.5 text-2xl font-semibold tabular-nums"
                      style={{
                        color:
                          detail.link.winner === "ebay" ? "var(--emerald)" : "var(--text-primary)",
                      }}
                    >
                      {bestMatch ? formatCurrency(bestMatch.allInPrice, bestMatch.currency) : "—"}
                    </div>
                    {bestMatch ? (
                      <div className="mt-2.5 flex flex-col gap-1 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                        <div className="flex justify-between">
                          <span>Item price</span>
                          <span>{formatCurrency(bestMatch.listedPrice, bestMatch.currency)}</span>
                        </div>
                        <div className="flex justify-between">
                          <span>Shipping</span>
                          <span>
                            {bestMatch.shippingCost > 0
                              ? formatCurrency(bestMatch.shippingCost, bestMatch.currency)
                              : "Free"}
                          </span>
                        </div>
                        {bestMatch.importCharges > 0 && (
                          <div className="flex justify-between" style={{ color: "var(--amber)" }}>
                            <span>Import / duties</span>
                            <span>{formatCurrency(bestMatch.importCharges, bestMatch.currency)}</span>
                          </div>
                        )}
                        <div className="flex justify-between">
                          <span>
                            {taxSettings?.applyTaxOnEbay
                              ? `Est. tax (${taxSettings.effectiveTaxRatePct}%)`
                              : "Tax (exempt toggle)"}
                          </span>
                          <span>{formatCurrency(bestMatch.estimatedTax, bestMatch.currency)}</span>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-2.5 text-xs leading-relaxed" style={{ color: "var(--text-muted)" }}>
                        No eBay Canada listings synced for this item yet. Click Scan on eBay.ca or run Sweep in Vantage Companion.
                      </p>
                    )}
                    {bestMatch && (
                      <a
                        href={bestMatch.url}
                        target="_blank"
                        rel="noreferrer"
                        className="mt-3 inline-flex items-center gap-1 text-xs font-medium"
                        style={{ color: "var(--emerald)" }}
                      >
                        Open best eBay listing <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>

                {/* Winner Verdict Banner */}
                <div className="v-subcard flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                  <div className="flex items-center gap-2 font-medium">
                    <CheckCircle2
                      className="h-4 w-4 shrink-0"
                      style={{
                        color:
                          detail.link.winner === "ebay"
                            ? "var(--emerald)"
                            : "var(--accent-primary)",
                      }}
                    />
                    <span>
                      {detail.link.verdict ||
                        `Linked query ready: "${detail.link.query}". Scan on eBay.ca to compare real all-in checkout totals.`}
                    </span>
                  </div>
                  {detail.link.normalReferenceAllInCad !== null && (
                    <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                      Normal ref: {formatCurrency(detail.link.normalReferenceAllInCad, "CAD")}
                    </span>
                  )}
                </div>

                {/* Editable Search Query & Filters */}
                <form onSubmit={handleSaveLink} className="v-subcard flex flex-col gap-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold">Parallel Search Query &amp; Filters</span>
                      {detail.matchIdentitySummary && (
                        <span
                          className="rounded-full px-2 py-0.5 text-xs font-medium"
                          style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                        >
                          {detail.matchIdentitySummary}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleResetQuery()}
                      className="inline-flex items-center gap-1 text-xs font-medium"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <RotateCcw className="h-3 w-3" /> Reset from title
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <input
                      type="text"
                      value={editQuery}
                      onChange={(e) => setEditQuery(e.target.value)}
                      placeholder="eBay Canada search query"
                      className="v-input px-3 py-1.5 text-sm sm:col-span-2"
                    />
                    <input
                      type="text"
                      value={editInclude}
                      onChange={(e) => setEditInclude(e.target.value)}
                      placeholder="Required words (comma-separated)"
                      className="v-input px-3 py-1.5 text-xs"
                    />
                    <input
                      type="text"
                      value={editExclude}
                      onChange={(e) => setEditExclude(e.target.value)}
                      placeholder="Exclude words (comma-separated)"
                      className="v-input px-3 py-1.5 text-xs"
                    />
                    <select
                      aria-label="Condition filter"
                      value={editCondition}
                      onChange={(e) => setEditCondition(e.target.value as EbayConditionFilter)}
                      className="v-input px-3 py-1.5 text-xs"
                    >
                      <option value="any">Any Working Condition</option>
                      <option value="new">Brand New Only</option>
                      <option value="open_box">Open Box</option>
                      <option value="refurbished">Refurbished</option>
                      <option value="used">Used / Pre-Owned</option>
                    </select>
                    <select
                      aria-label="Buying format"
                      value={editFormat}
                      onChange={(e) => setEditFormat(e.target.value as EbayBuyingFormat)}
                      className="v-input px-3 py-1.5 text-xs"
                    >
                      <option value="bin">Buy It Now Only</option>
                      <option value="all">Buy It Now + Auctions</option>
                      <option value="auction">Auctions Only</option>
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-4 text-xs" style={{ color: "var(--text-secondary)" }}>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={editCanadaOnly}
                          onChange={(e) => setEditCanadaOnly(e.target.checked)}
                        />
                        Canada sellers only
                      </label>
                      <label className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={editNotify}
                          onChange={(e) => setEditNotify(e.target.checked)}
                        />
                        Discord steal alerts
                      </label>
                    </div>
                    <button
                      type="submit"
                      disabled={savingLink}
                      className="v-btn rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white"
                      style={{ background: "var(--accent-primary)" }}
                    >
                      {savingLink ? "Saving..." : "Save Filters"}
                    </button>
                  </div>
                </form>

                {/* Matched eBay Canada Listings */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">Ranked eBay Canada Matches</h3>
                    <span className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
                      {detail.matches.length} listing{detail.matches.length === 1 ? "" : "s"}
                    </span>
                  </div>

                  {detail.matches.length === 0 ? (
                    <div
                      className="v-subcard flex items-center justify-center p-8 text-center text-xs"
                      style={{ color: "var(--text-muted)" }}
                    >
                      No eBay Canada listings synced yet. Click Scan on eBay.ca to pull live results automatically with your extension.
                    </div>
                  ) : (
                    <div className="flex max-h-[420px] flex-col gap-2 overflow-y-auto pr-1">
                      {detail.matches.map((m) => {
                        const badge = matchTierBadge(m.dealTier);
                        return (
                          <div
                            key={m.id}
                            className="v-subcard flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between"
                          >
                            <div className="flex w-full min-w-0 flex-1 items-center gap-3">
                              {m.imageUrl ? (
                                <img
                                  src={m.imageUrl}
                                  alt=""
                                  className="h-12 w-12 shrink-0 rounded-lg bg-white object-contain p-1"
                                />
                              ) : (
                                <div
                                  className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg"
                                  style={{ background: "var(--bg-surface)" }}
                                >
                                  <ShoppingBag className="h-4 w-4" style={{ color: "var(--text-muted)" }} />
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span
                                    className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
                                    style={{ background: badge.bg, color: badge.color }}
                                  >
                                    {badge.label} · {m.dealScore}
                                  </span>
                                  <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                                    {m.conditionLabel || "Working"}
                                  </span>
                                  {m.isCrossBorder && (
                                    <span
                                      className="rounded-full px-2 py-0.5 text-xs"
                                      style={{ background: "var(--amber-soft)", color: "var(--amber)" }}
                                    >
                                      {m.sellerLocation || "Cross-border"}
                                    </span>
                                  )}
                                </div>
                                <div className="mt-1 line-clamp-1 text-sm font-medium">{m.title}</div>
                                <div className="mt-0.5 text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
                                  {formatCurrency(m.listedPrice, m.currency)}
                                  {m.shippingCost > 0 ? ` + ${m.shippingCost.toFixed(2)} ship` : " + free ship"}
                                  {m.importCharges > 0 ? ` + ${m.importCharges.toFixed(2)} import` : ""}
                                  {m.estimatedTax > 0 ? ` + ${m.estimatedTax.toFixed(2)} tax` : ""}
                                </div>
                              </div>
                            </div>

                            <div className="flex w-full shrink-0 items-center justify-between gap-2 sm:w-auto sm:justify-end">
                              <div className="mr-1 text-left tabular-nums sm:text-right">
                                <div className="text-sm font-semibold" style={{ color: badge.color }}>
                                  {formatCurrency(m.allInPrice, m.currency)}
                                </div>
                                {m.savingsVsAmazonCad !== null && m.savingsVsAmazonCad > 0 ? (
                                  <div className="text-xs" style={{ color: "var(--emerald)" }}>
                                    -{formatCurrency(m.savingsVsAmazonCad, "CAD")} vs Amz
                                  </div>
                                ) : m.savingsVsAmazonCad !== null && m.savingsVsAmazonCad < 0 ? (
                                  <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                                    +{formatCurrency(Math.abs(m.savingsVsAmazonCad), "CAD")} vs Amz
                                  </div>
                                ) : null}
                              </div>
                                <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handleTrackMatch(m.id)}
                                className="v-btn rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
                                style={{ background: "var(--emerald)" }}
                              >
                                Track
                              </button>
                              <a
                                href={m.url}
                                target="_blank"
                                rel="noreferrer"
                                aria-label="Open eBay listing"
                                className="v-btn rounded-lg border p-1.5"
                                style={{
                                  background: "var(--bg-surface)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-secondary)",
                                }}
                              >
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                              <button
                                type="button"
                                onClick={() => void handleDismissMatch(m.id)}
                                aria-label="Dismiss match"
                                className="v-btn rounded-lg border p-1.5"
                                style={{
                                  background: "var(--bg-surface)",
                                  borderColor: "var(--border-subtle)",
                                  color: "var(--text-muted)",
                                }}
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                                </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className="flex h-64 items-center justify-center text-sm" style={{ color: "var(--text-muted)" }}>
                Select an Amazon item on the left to inspect its parallel eBay Canada comparison.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
