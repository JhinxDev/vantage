import { useState } from "react";
import { ExternalLink, Plus, Radar, RefreshCw, Trash2 } from "lucide-react";
import { api } from "../api";
import { formatCurrency, formatRelativeTime } from "../format";
import type { RadarDeal, RadarRule } from "../types";

interface RadarViewProps {
  rules: RadarRule[];
  deals: RadarDeal[];
  currency: string;
  onChanged: () => void;
}

const STARTER_PRESETS: Array<{ name: string; keywords: string; exclude: string; minDrop: string }> = [
  { name: "NVMe & Storage", keywords: "nvme, ssd, sn850x, 990 pro", exclude: "enclosure, case, adapter", minDrop: "20" },
  { name: "PC & Homelab", keywords: "mini pc, optiplex, ddr5, synology, unifi", exclude: "cable, sticker", minDrop: "15" },
  { name: "Audio & Peripherals", keywords: "mx master, keychron, sony wh-1000xm, airpods", exclude: "case, earpads, skin", minDrop: "20" },
  { name: "Monitors", keywords: "oled, qd-oled, 4k monitor, 27 inch, 32 inch", exclude: "arm, mount, stand", minDrop: "20" },
];

export function RadarView({ rules, deals, currency, onChanged }: RadarViewProps) {
  const [name, setName] = useState("");
  const [keywords, setKeywords] = useState("");
  const [excludes, setExcludes] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [minDropPct, setMinDropPct] = useState("");
  const [minRfdScore, setMinRfdScore] = useState("");
  const [scanning, setScanning] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  async function handleCreateRule(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    if (!name.trim() || !keywords.trim()) {
      setFeedback("Enter a rule name and at least one keyword.");
      return;
    }
    try {
      await api.createRadarRule({
        name: name.trim(),
        keywords: keywords.split(",").map((s) => s.trim()).filter(Boolean),
        excludeKeywords: excludes.split(",").map((s) => s.trim()).filter(Boolean),
        maxPrice: maxPrice.trim() ? Number.parseFloat(maxPrice) : null,
        minDropPct: minDropPct.trim() ? Number.parseFloat(minDropPct) : null,
        minRfdScore: minRfdScore.trim() ? Number.parseInt(minRfdScore, 10) : null,
        sources: ["rfd", "camel"],
        notifyDiscord: true,
      });
      setName("");
      setKeywords("");
      setExcludes("");
      setMaxPrice("");
      setMinDropPct("");
      setMinRfdScore("");
      onChanged();
      setFeedback("Radar rule saved.");
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Failed to save rule");
    }
  }

  async function handleScanNow() {
    setScanning(true);
    setFeedback(null);
    try {
      const res = await api.scanRadar();
      onChanged();
      setFeedback(
        `Scanned ${res.candidatesScanned} feed item(s) · ${res.newDeals} new match(es) · ${res.alertsSent} alert(s) sent.`,
      );
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : "Scan failed");
    } finally {
      setScanning(false);
    }
  }

  async function handleToggleRule(rule: RadarRule) {
    await api.patchRadarRule(rule.id, { enabled: !rule.enabled });
    onChanged();
  }

  async function handleDeleteRule(ruleId: number) {
    await api.deleteRadarRule(ruleId);
    onChanged();
  }

  async function handleTrackDeal(dealId: number) {
    await api.patchRadarDeal(dealId, "tracked");
    onChanged();
  }

  async function handleDismissDeal(dealId: number) {
    await api.patchRadarDeal(dealId, "dismissed");
    onChanged();
  }

  return (
    <div className="grid w-full grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left: Radar Rules */}
      <section className="v-card flex flex-col gap-4 p-5 xl:col-span-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Keyword Radar Rules</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Scan RedFlagDeals Hot Deals &amp; CamelCamelCamel Top Drops for real matches.
            </p>
          </div>
          <button
            type="button"
            onClick={handleScanNow}
            disabled={scanning}
            className="v-btn inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            Scan Now
          </button>
        </div>

        <form onSubmit={handleCreateRule} className="v-subcard flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
              New Radar Rule
            </span>
            <div className="flex flex-wrap gap-1.5">
              {STARTER_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  type="button"
                  onClick={() => {
                    setName(preset.name);
                    setKeywords(preset.keywords);
                    setExcludes(preset.exclude);
                    setMinDropPct(preset.minDrop);
                  }}
                  className="v-btn rounded-md border px-2 py-0.5 text-xs"
                  style={{
                    background: "var(--bg-surface)",
                    borderColor: "var(--border-subtle)",
                    color: "var(--text-secondary)",
                  }}
                >
                  + {preset.name}
                </button>
              ))}
            </div>
          </div>
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Rule name (e.g., 2TB NVMe SSDs)"
            className="v-input px-3 py-2 text-sm"
          />
          <input
            type="text"
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
            placeholder="Keywords (comma-separated: nvme, sn850x, 990 pro)"
            className="v-input px-3 py-2 text-sm"
          />
          <input
            type="text"
            value={excludes}
            onChange={(e) => setExcludes(e.target.value)}
            placeholder="Exclude terms (optional: refurbished, enclosure)"
            className="v-input px-3 py-2 text-sm"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              type="number"
              step="1"
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder={`Max ${currency}`}
              className="v-input px-2.5 py-1.5 text-xs tabular-nums"
            />
            <input
              type="number"
              step="1"
              value={minDropPct}
              onChange={(e) => setMinDropPct(e.target.value)}
              placeholder="Min % off"
              className="v-input px-2.5 py-1.5 text-xs tabular-nums"
            />
            <input
              type="number"
              step="1"
              value={minRfdScore}
              onChange={(e) => setMinRfdScore(e.target.value)}
              placeholder="Min RFD +"
              className="v-input px-2.5 py-1.5 text-xs tabular-nums"
            />
          </div>
          <button
            type="submit"
            className="v-btn inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
          >
            <Plus className="h-3.5 w-3.5" /> Add Radar Rule
          </button>
          {feedback && (
            <p className="text-xs font-medium" style={{ color: "var(--emerald)" }}>
              {feedback}
            </p>
          )}
        </form>

        <div className="flex flex-col gap-2">
          {rules.length === 0 ? (
            <div className="v-subcard p-4 text-center text-xs" style={{ color: "var(--text-muted)" }}>
              No radar rules yet. Add your first keyword watch above.
            </div>
          ) : (
            rules.map((rule) => (
              <div
                key={rule.id}
                className="v-subcard flex items-center justify-between gap-3 px-3.5 py-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">{rule.name}</span>
                    <span
                      className="rounded-full px-2 py-0.5 text-xs font-medium"
                      style={{
                        background: rule.enabled ? "var(--emerald-soft)" : "var(--bg-surface)",
                        color: rule.enabled ? "var(--emerald)" : "var(--text-muted)",
                      }}
                    >
                      {rule.enabled ? "Active" : "Paused"}
                    </span>
                  </div>
                  <div className="mt-1 truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                    {rule.keywords.join(", ")}
                    {rule.maxPrice !== null ? ` · <= ${formatCurrency(rule.maxPrice, currency)}` : ""}
                    {rule.minDropPct !== null ? ` · >= ${rule.minDropPct}% off` : ""}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleToggleRule(rule)}
                    className="v-btn rounded-lg border px-2.5 py-1 text-xs font-medium"
                    style={{
                      background: "var(--bg-surface)",
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    {rule.enabled ? "Pause" : "Enable"}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteRule(rule.id)}
                    aria-label={`Delete rule ${rule.name}`}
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
            ))
          )}
        </div>
      </section>

      {/* Right: Scored Incoming Deals */}
      <section className="v-card flex flex-col gap-4 p-5 xl:col-span-7">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Matched Deal Feed</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Deals filtered by your rules and ranked by drop depth and community vote strength.
            </p>
          </div>
          <span
            className="rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums"
            style={{ background: "var(--bg-elevated)", color: "var(--text-secondary)" }}
          >
            {deals.length} open
          </span>
        </div>

        {deals.length === 0 ? (
          <div className="v-subcard flex h-72 flex-col items-center justify-center gap-2 px-6 text-center">
            <Radar className="h-7 w-7" style={{ color: "var(--text-muted)" }} />
            <div className="text-sm font-medium">No unmatched deals in the feed</div>
            <p className="max-w-md text-xs" style={{ color: "var(--text-secondary)" }}>
              Create a keyword rule and click Scan Now to pull fresh Canadian deals matching your criteria.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            {deals.map((deal) => (
              <article
                key={deal.id}
                className="v-subcard flex flex-col justify-between gap-3 p-4 sm:flex-row sm:items-center"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                    <span
                      className="rounded-full px-2 py-0.5 font-semibold uppercase"
                      style={{ background: "var(--accent-soft)", color: "var(--accent-hover)" }}
                    >
                      {deal.source}
                    </span>
                    {deal.merchant && <span>{deal.merchant}</span>}
                    <span>·</span>
                    <span className="tabular-nums">Score {deal.dealScore}</span>
                    <span>·</span>
                    <span className="tabular-nums">{formatRelativeTime(deal.discoveredAt)}</span>
                  </div>
                  <h3 className="mt-1.5 text-sm font-semibold leading-snug">{deal.title}</h3>
                  <div className="mt-1 text-xs" style={{ color: "var(--emerald)" }}>
                    {deal.reasons.join(" · ")}
                  </div>
                </div>

                <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
                  {deal.price !== null && (
                    <div className="text-base font-semibold tabular-nums">
                      {formatCurrency(deal.price, deal.currency)}
                    </div>
                  )}
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleTrackDeal(deal.id)}
                      className="v-btn rounded-lg px-2.5 py-1.5 text-xs font-semibold text-white"
                      style={{ background: "var(--emerald)" }}
                    >
                      Track
                    </button>
                    <a
                      href={deal.url}
                      target="_blank"
                      rel="noreferrer"
                      className="v-btn inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium"
                      style={{
                        background: "var(--bg-surface)",
                        borderColor: "var(--border-subtle)",
                        color: "var(--text-primary)",
                      }}
                    >
                      Open <ExternalLink className="h-3 w-3" />
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDismissDeal(deal.id)}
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
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
