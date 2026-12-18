import { useEffect, useState } from "react";
import {
  Compass,
  ExternalLink,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../api";
import { formatCurrency, formatRelativeTime } from "../format";
import type {
  EbayBuyingFormat,
  EbayConditionFilter,
  EbayHunt,
  EbayHuntListing,
  EbayListingTier,
} from "../types";

interface EbayHuntsViewProps {
  onChanged: () => void;
  onTrackPromoted?: (itemId: number) => void;
}

const DEFAULT_EXCLUDES = "box only, empty box, for parts, broken, defective, dead";

function listingTierStyle(tier: EbayListingTier): { bg: string; color: string; label: string } {
  switch (tier) {
    case "steal":
      return { bg: "var(--emerald-soft)", color: "var(--emerald)", label: "Steal" };
    case "strong":
      return { bg: "var(--accent-soft)", color: "var(--accent-hover)", label: "Strong" };
    case "overpriced":
      return { bg: "var(--bg-elevated)", color: "var(--text-muted)", label: "Above Median" };
    default:
      return { bg: "var(--amber-soft)", color: "var(--amber)", label: "Market" };
  }
}

export function EbayHuntsView({ onChanged, onTrackPromoted }: EbayHuntsViewProps) {
  const [hunts, setHunts] = useState<Array<EbayHunt & { searchUrl: string; soldCompsUrl: string }>>([]);
  const [ebayApiConfigured, setEbayApiConfigured] = useState(false);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<{
    hunt: EbayHunt;
    listings: EbayHuntListing[];
    searchUrl: string;
    soldCompsUrl: string;
  } | null>(null);

  const [query, setQuery] = useState("");
  const [name, setName] = useState("");
  const [includeKeywords, setIncludeKeywords] = useState("");
  const [excludeKeywords, setExcludeKeywords] = useState(DEFAULT_EXCLUDES);
  const [targetPrice, setTargetPrice] = useState("");
  const [conditionFilter, setConditionFilter] = useState<EbayConditionFilter>("any");
  const [buyingFormat, setBuyingFormat] = useState<EbayBuyingFormat>("bin");
  const [canadaOnly, setCanadaOnly] = useState(true);
  const [notifyDiscord, setNotifyDiscord] = useState(true);

  const [creating, setCreating] = useState(false);
  const [researching, setResearching] = useState(false);
  const [showApiBox, setShowApiBox] = useState(false);
  const [ebayClientId, setEbayClientId] = useState("");
  const [ebayClientSecret, setEbayClientSecret] = useState("");
  const [savingApi, setSavingApi] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function loadHunts(preferredId?: number | null) {
    const res = await api.listEbayHunts();
    setHunts(res.hunts);
    setEbayApiConfigured(res.ebayApiConfigured);
    const nextId =
      preferredId && res.hunts.some((h) => h.id === preferredId)
        ? preferredId
        : selectedId && res.hunts.some((h) => h.id === selectedId)
          ? selectedId
          : res.hunts[0]?.id ?? null;
    setSelectedId(nextId);
    if (nextId !== null) {
      const d = await api.getEbayHunt(nextId);
      setDetail(d);
    } else {
      setDetail(null);
    }
  }

  useEffect(() => {
    void loadHunts();
  }, []);

  async function selectHunt(id: number) {
    setSelectedId(id);
    setFeedback(null);
    const d = await api.getEbayHunt(id);
    setDetail(d);
  }

  async function handleCreateHunt(e: React.FormEvent) {
    e.preventDefault();
    if (!query.trim()) return;
    setCreating(true);
    setFeedback(null);
    try {
      const res = await api.createEbayHunt({
        name: name.trim() || query.trim(),
        query: query.trim(),
        includeKeywords: includeKeywords
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        excludeKeywords: excludeKeywords
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        canadaOnly,
        conditionFilter,
        buyingFormat,
        targetPrice: targetPrice.trim() ? Number.parseFloat(targetPrice) : null,
        notifyDiscord,
      });
      setQuery("");
      setName("");
      setIncludeKeywords("");
      setTargetPrice("");
      await loadHunts(res.hunt.id);
      onChanged();
      if (res.mode === "extension_research") {
        setFeedback("Hunt created. Click 'Research on eBay.ca' on the right to pull live Canadian listings.");
      } else {
        setFeedback(res.hunt.verdict || "Hunt researched via eBay Browse API.");
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to create hunt");
    } finally {
      setCreating(false);
    }
  }

  async function handleResearchNow(huntId: number) {
    setResearching(true);
    setFeedback(null);
    try {
      const res = await api.researchEbayHunt(huntId);
      await loadHunts(huntId);
      onChanged();
      if (res.error) {
        setFeedback(`eBay API error: ${res.error}`);
      } else if (res.mode === "extension_research") {
        setFeedback("No eBay API key set — click 'Research on eBay.ca' to sync results automatically with your extension.");
      } else {
        setFeedback(res.hunt.verdict || "Market research updated.");
      }
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Research failed");
    } finally {
      setResearching(false);
    }
  }

  async function handleToggleHunt(hunt: EbayHunt) {
    await api.patchEbayHunt(hunt.id, { enabled: !hunt.enabled });
    await loadHunts(hunt.id);
  }

  async function handleDeleteHunt(huntId: number) {
    await api.deleteEbayHunt(huntId);
    await loadHunts(null);
    onChanged();
  }

  async function handleTrackListing(listingId: number) {
    const res = await api.patchEbayHuntListing(listingId, "tracked");
    if (selectedId) await loadHunts(selectedId);
    onChanged();
    if (res.trackedItem && onTrackPromoted) {
      onTrackPromoted(res.trackedItem.id);
    }
  }

  async function handleDismissListing(listingId: number) {
    await api.patchEbayHuntListing(listingId, "dismissed");
    if (selectedId) await loadHunts(selectedId);
  }

  async function handleSaveEbayApi(e: React.FormEvent) {
    e.preventDefault();
    if (!ebayClientId.trim() || !ebayClientSecret.trim()) return;
    setSavingApi(true);
    setFeedback(null);
    try {
      await api.updateSettings({
        ebayClientId: ebayClientId.trim(),
        ebayClientSecret: ebayClientSecret.trim(),
      });
      setEbayClientId("");
      setEbayClientSecret("");
      setShowApiBox(false);
      await loadHunts(selectedId);
      setFeedback("eBay Browse API credentials saved. Unattended background Canada hunts are now active.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save eBay credentials");
    } finally {
      setSavingApi(false);
    }
  }

  return (
    <div className="grid w-full grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left: Create Hunt & Hunts Roster */}
      <section className="flex flex-col gap-5 xl:col-span-5">
        <form onSubmit={handleCreateHunt} className="v-card flex flex-col gap-3.5 p-5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold tracking-tight">New eBay Canada Hunt</h2>
              <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                Research live Canadian pricing by product &amp; code words, then watch for real steals.
              </p>
            </div>
            <Compass className="h-5 w-5 shrink-0" style={{ color: "var(--accent-primary)" }} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Product Search Query
              </label>
              <input
                type="text"
                required
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="e.g. Razer Viper V3 Pro"
                className="v-input w-full px-3 py-1.5"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Hunt Label (Optional)
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Viper V3 Pro (CA)"
                className="v-input w-full px-3 py-1.5"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Target Landed Price (CAD)
              </label>
              <input
                type="number"
                step="0.01"
                value={targetPrice}
                onChange={(e) => setTargetPrice(e.target.value)}
                placeholder="e.g. 120.00"
                className="v-input w-full px-3 py-1.5 tabular-nums"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Required Code Words (must all appear in title)
              </label>
              <input
                type="text"
                value={includeKeywords}
                onChange={(e) => setIncludeKeywords(e.target.value)}
                placeholder="e.g. wireless, 8khz (comma-separated, optional)"
                className="v-input w-full px-3 py-1.5"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Exclude Junk Words
              </label>
              <input
                type="text"
                value={excludeKeywords}
                onChange={(e) => setExcludeKeywords(e.target.value)}
                className="v-input w-full px-3 py-1.5"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Condition
              </label>
              <select
                value={conditionFilter}
                onChange={(e) => setConditionFilter(e.target.value as EbayConditionFilter)}
                className="v-input w-full px-3 py-1.5"
              >
                <option value="any">Any Condition</option>
                <option value="new">Brand New</option>
                <option value="open_box">Open Box</option>
                <option value="refurbished">Refurbished</option>
                <option value="used">Used / Pre-Owned</option>
              </select>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium" style={{ color: "var(--text-secondary)" }}>
                Format
              </label>
              <select
                value={buyingFormat}
                onChange={(e) => setBuyingFormat(e.target.value as EbayBuyingFormat)}
                className="v-input w-full px-3 py-1.5"
              >
                <option value="bin">Buy It Now Only</option>
                <option value="all">Buy It Now + Auctions</option>
                <option value="auction">Auctions Only</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="flex flex-wrap items-center gap-4 text-xs" style={{ color: "var(--text-secondary)" }}>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={canadaOnly}
                  onChange={(e) => setCanadaOnly(e.target.checked)}
                />
                Canada sellers / shipping only
              </label>
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={notifyDiscord}
                  onChange={(e) => setNotifyDiscord(e.target.checked)}
                />
                Discord steal alerts
              </label>
            </div>

            <button
              type="submit"
              disabled={creating}
              className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold text-white"
              style={{ background: "var(--accent-primary)" }}
            >
              <Plus className="h-3.5 w-3.5" />
              {creating ? "Creating..." : "Create & Research"}
            </button>
          </div>
        </form>

        {/* Active Hunts List */}
        <div className="v-card flex flex-col gap-3 p-5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">Saved Hunts</h3>
            <span className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
              {hunts.length} active rule(s)
            </span>
          </div>

          {hunts.length === 0 ? (
            <div className="v-subcard p-5 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              Create your first eBay Canada Hunt above to benchmark real Canadian prices and catch steals.
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {hunts.map((h) => {
                const selected = h.id === selectedId;
                return (
                  <div
                    key={h.id}
                    className="flex items-center justify-between gap-3 rounded-xl border p-3 transition-colors"
                    style={{
                      background: selected ? "var(--bg-hover)" : "var(--bg-elevated)",
                      borderColor: selected ? "var(--accent-primary)" : "var(--border-subtle)",
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => void selectHunt(h.id)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-sm font-semibold">{h.name}</span>
                        {h.canadaOnly && (
                          <span
                            className="rounded-full px-2 py-0.5 text-xs font-medium"
                            style={{ background: "var(--bg-surface)", color: "var(--text-secondary)" }}
                          >
                            CA Only
                          </span>
                        )}
                        {h.stealCount > 0 && (
                          <span
                            className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
                            style={{ background: "var(--emerald-soft)", color: "var(--emerald)" }}
                          >
                            {h.stealCount} steal{h.stealCount > 1 ? "s" : ""}
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                        <span>
                          {h.lowestLandedCad !== null
                            ? `Lowest ${formatCurrency(h.lowestLandedCad, "CAD")}`
                            : "Not scanned yet"}
                        </span>
                        {h.marketMedianCad !== null && (
                          <span>· Median {formatCurrency(h.marketMedianCad, "CAD")}</span>
                        )}
                        {h.targetPrice !== null && (
                          <span>· Target {formatCurrency(h.targetPrice, "CAD")}</span>
                        )}
                      </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleToggleHunt(h)}
                        aria-label={h.enabled ? "Pause hunt" : "Resume hunt"}
                        className="v-btn rounded-lg border p-1.5"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                          color: h.enabled ? "var(--emerald)" : "var(--text-muted)",
                        }}
                      >
                        {h.enabled ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteHunt(h.id)}
                        aria-label="Delete hunt"
                        className="v-btn rounded-lg border p-1.5"
                        style={{
                          background: "var(--bg-surface)",
                          borderColor: "var(--border-subtle)",
                          color: "var(--rose)",
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* Right: Market Research & Matched Canada Listings */}
      <section className="v-card flex flex-col gap-5 p-5 xl:col-span-7">
        {detail ? (
          <>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-base font-semibold tracking-tight">{detail.hunt.name}</h2>
                <p className="mt-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                  Query: &ldquo;{detail.hunt.query}&rdquo;
                  {detail.hunt.includeKeywords.length > 0 &&
                    ` · Code words: ${detail.hunt.includeKeywords.join(", ")}`}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={detail.searchUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                  style={{ background: "var(--accent-primary)" }}
                >
                  Research on eBay.ca <ExternalLink className="h-3.5 w-3.5" />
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
                    onClick={() => void handleResearchNow(detail.hunt.id)}
                    disabled={researching}
                    className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
                    style={{
                      background: "var(--bg-elevated)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-primary)",
                    }}
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${researching ? "animate-spin" : ""}`} />
                    {researching ? "Scanning..." : "Research Now"}
                  </button>
                )}
              </div>
            </div>

            {/* Market Verdict & KPIs */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="v-subcard p-3">
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>Canada Market Median</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  {formatCurrency(detail.hunt.marketMedianCad, "CAD")}
                </div>
              </div>
              <div className="v-subcard p-3">
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>Lowest Landed Found</div>
                <div className="mt-1 text-lg font-semibold tabular-nums" style={{ color: "var(--emerald)" }}>
                  {formatCurrency(detail.hunt.lowestLandedCad, "CAD")}
                </div>
              </div>
              <div className="v-subcard p-3">
                <div className="text-xs" style={{ color: "var(--text-secondary)" }}>Steals / Listings</div>
                <div className="mt-1 text-lg font-semibold tabular-nums">
                  {detail.hunt.stealCount} / {detail.hunt.listingCount}
                </div>
              </div>
            </div>

            <div className="v-subcard flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs">
              <span style={{ color: "var(--text-primary)" }}>
                {detail.hunt.verdict ||
                  "Click 'Research on eBay.ca' to open your filtered Canada search—your companion extension syncs every result automatically."}
              </span>
              {detail.hunt.lastResearchedAt && (
                <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                  Checked {formatRelativeTime(detail.hunt.lastResearchedAt)}
                </span>
              )}
            </div>

            {feedback && (
              <div className="text-xs font-medium" style={{ color: "var(--emerald)" }}>
                {feedback}
              </div>
            )}

            {/* Optional 24/7 eBay Browse API Setup */}
            <div className="v-subcard flex flex-col gap-2.5 p-3.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-3.5 w-3.5" style={{ color: "var(--accent-primary)" }} />
                  <span className="font-semibold">
                    {ebayApiConfigured
                      ? "eBay Browse API Connected (24/7 Auto-Research Active)"
                      : "Zero-API Mode Active (Companion Extension Research)"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setShowApiBox((v) => !v)}
                  className="v-btn text-xs font-medium"
                  style={{ color: "var(--accent-hover)" }}
                >
                  {showApiBox ? "Hide API Setup" : ebayApiConfigured ? "Update Keys" : "Enable 24/7 API Polling (Optional)"}
                </button>
              </div>

              {!ebayApiConfigured && !showApiBox && (
                <p style={{ color: "var(--text-muted)" }}>
                  Clicking Research on eBay.ca (or Sold Comps) syncs results via your browser extension with zero API keys.
                  Optionally add free eBay Developer Browse API keys to scan Canada listings automatically in the background.
                </p>
              )}

              {showApiBox && (
                <form onSubmit={handleSaveEbayApi} className="grid grid-cols-1 gap-2 pt-1 sm:grid-cols-3">
                  <input
                    type="text"
                    placeholder="eBay App Client ID"
                    value={ebayClientId}
                    onChange={(e) => setEbayClientId(e.target.value)}
                    className="v-input px-2.5 py-1.5"
                  />
                  <input
                    type="password"
                    placeholder="eBay Client Secret"
                    value={ebayClientSecret}
                    onChange={(e) => setEbayClientSecret(e.target.value)}
                    className="v-input px-2.5 py-1.5"
                  />
                  <button
                    type="submit"
                    disabled={savingApi}
                    className="v-btn rounded-lg px-3 py-1.5 font-semibold text-white"
                    style={{ background: "var(--accent-primary)" }}
                  >
                    {savingApi ? "Saving..." : "Save API Keys"}
                  </button>
                </form>
              )}
            </div>

            {/* Matched Listings */}
            {detail.listings.length === 0 ? (
              <div className="v-subcard flex flex-col items-center justify-center gap-2 py-12 text-center text-xs" style={{ color: "var(--text-muted)" }}>
                <span>No listings captured for this Hunt yet.</span>
                <span>Click &ldquo;Research on eBay.ca&rdquo; above and your extension will analyze the results immediately.</span>
              </div>
            ) : (
              <div className="flex max-h-[560px] flex-col gap-2.5 overflow-y-auto pr-1">
                {detail.listings.map((listing) => {
                  const badge = listingTierStyle(listing.dealTier);
                  return (
                    <div
                      key={listing.id}
                      className="v-subcard flex flex-wrap items-center justify-between gap-3 p-3.5"
                    >
                      <div className="flex min-w-0 flex-1 items-center gap-3">
                        {listing.imageUrl ? (
                          <img
                            src={listing.imageUrl}
                            alt=""
                            className="h-14 w-14 shrink-0 rounded-lg bg-white object-contain p-1"
                          />
                        ) : (
                          <div
                            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg"
                            style={{ background: "var(--bg-surface)" }}
                          >
                            <ShoppingBag className="h-5 w-5" style={{ color: "var(--text-muted)" }} />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className="rounded-full px-2 py-0.5 text-xs font-semibold tabular-nums"
                              style={{ background: badge.bg, color: badge.color }}
                            >
                              {badge.label} · {listing.dealScore}
                            </span>
                            {listing.conditionLabel && (
                              <span className="text-xs" style={{ color: "var(--text-secondary)" }}>
                                {listing.conditionLabel}
                              </span>
                            )}
                            <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                              {listing.listingType === "auction" ? "Auction" : "Buy It Now"}
                              {listing.isSoldComp ? " · Sold Comp" : ""}
                            </span>
                          </div>
                          <div className="mt-1 line-clamp-1 text-sm font-medium">{listing.title}</div>
                          <div className="mt-0.5 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                            {listing.reasons.join(" · ")}
                            {listing.shippingCost > 0
                              ? ` · +${formatCurrency(listing.shippingCost, listing.currency)} ship`
                              : listing.reasons.includes("Free shipping")
                                ? ""
                                : " · Free shipping"}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <div className="mr-2 text-right">
                          <div className="text-base font-semibold tabular-nums" style={{ color: badge.color }}>
                            {formatCurrency(listing.landedPrice, listing.currency)}
                          </div>
                          {listing.pctBelowMedian !== null && (
                            <div className="text-xs tabular-nums" style={{ color: "var(--text-muted)" }}>
                              {listing.pctBelowMedian >= 0
                                ? `${listing.pctBelowMedian.toFixed(0)}% below med.`
                                : `${Math.abs(listing.pctBelowMedian).toFixed(0)}% above med.`}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleTrackListing(listing.id)}
                          className="v-btn rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
                          style={{ background: "var(--emerald)" }}
                        >
                          Track
                        </button>
                        <a
                          href={listing.url}
                          target="_blank"
                          rel="noreferrer"
                          aria-label="Open listing on eBay"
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
                          onClick={() => void handleDismissListing(listing.id)}
                          aria-label="Dismiss listing"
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
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div className="flex h-full min-h-80 flex-col items-center justify-center gap-2 p-8 text-center">
            <Compass className="h-8 w-8" style={{ color: "var(--text-muted)" }} />
            <div className="text-base font-semibold">eBay Canada Deal Hunts</div>
            <p className="max-w-md text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
              Create a Hunt with product keywords, required code words, and Canada-only filters on the left to research real Canadian pricing and watch for steals.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
