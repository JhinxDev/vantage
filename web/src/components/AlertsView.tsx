import { useEffect, useState } from "react";
import { Bell, Check, Send, ShieldCheck } from "lucide-react";
import { api } from "../api";
import { formatCurrency, formatRelativeTime } from "../format";
import type { AlertLog, AppSettings, CanadianProvinceCode, RegionCode, SensitivityPreset } from "../types";

interface AlertsViewProps {
  settings: AppSettings | null;
  alerts: AlertLog[];
  onUpdated: () => void;
}

const PRESETS: Array<{ id: SensitivityPreset; title: string; desc: string }> = [
  {
    id: "strict",
    title: "Strict (Steals Only)",
    desc: "Deal Score 80/100+ (or your custom target price hit). Ignores shallow All-Time Lows and minor drops.",
  },
  {
    id: "strong",
    title: "Strong Deals",
    desc: "Alerts on Deal Score 65/100+ (or your custom target price hit).",
  },
  {
    id: "target_only",
    title: "Target Price Only",
    desc: "Silent unless an item drops at or below your explicit custom CAD/USD target price.",
  },
  {
    id: "muted",
    title: "Muted",
    desc: "Records price history silently without sending any Discord webhooks.",
  },
];

const REGIONS: Array<{ region: RegionCode; currency: string; label: string }> = [
  { region: "CA", currency: "CAD", label: "Canada (amazon.ca / ebay.ca · CAD)" },
  { region: "US", currency: "USD", label: "United States (amazon.com / ebay.com · USD)" },
  { region: "UK", currency: "GBP", label: "United Kingdom (amazon.co.uk / ebay.co.uk · GBP)" },
  { region: "DE", currency: "EUR", label: "Germany (amazon.de / ebay.de · EUR)" },
  { region: "FR", currency: "EUR", label: "France (amazon.fr / ebay.fr · EUR)" },
];

const PROVINCES: Array<{ code: CanadianProvinceCode; label: string }> = [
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

export function AlertsView({ settings, alerts, onUpdated }: AlertsViewProps) {
  const [webhookInput, setWebhookInput] = useState("");
  const [sensitivity, setSensitivity] = useState<SensitivityPreset>(
    settings?.defaultSensitivity ?? "strict",
  );
  const [region, setRegion] = useState<RegionCode>(settings?.defaultRegion ?? "CA");
  const [cooldownHours, setCooldownHours] = useState(String(settings?.cooldownHours ?? 168));
  const [quietEnabled, setQuietEnabled] = useState(settings?.quietHoursEnabled ?? false);
  const [quietStart, setQuietStart] = useState(settings?.quietHoursStart ?? "23:00");
  const [quietEnd, setQuietEnd] = useState(settings?.quietHoursEnd ?? "07:30");
  const [taxProvince, setTaxProvince] = useState<CanadianProvinceCode>(settings?.taxProvince ?? "ON");
  const [customTaxRate, setCustomTaxRate] = useState(
    settings?.customTaxRatePct !== null && settings?.customTaxRatePct !== undefined
      ? String(settings.customTaxRatePct)
      : "",
  );
  const [applyTaxOnEbay, setApplyTaxOnEbay] = useState(settings?.applyTaxOnEbay ?? true);
  const [ebayImportFeePct, setEbayImportFeePct] = useState(String(settings?.ebayImportFeePct ?? 0));
  const [nonPrimeShipping, setNonPrimeShipping] = useState(String(settings?.amazonNonPrimeShipping ?? 6.99));
  const [logFilter, setLogFilter] = useState<"all" | "sent" | "suppressed" | "failed">("all");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [feedback, setFeedback] = useState<{ text: string; ok: boolean } | null>(null);

  useEffect(() => {
    if (!settings) return;
    setSensitivity(settings.defaultSensitivity);
    setRegion(settings.defaultRegion);
    setCooldownHours(String(settings.cooldownHours));
    setQuietEnabled(settings.quietHoursEnabled);
    setQuietStart(settings.quietHoursStart);
    setQuietEnd(settings.quietHoursEnd);
    setTaxProvince(settings.taxProvince);
    setCustomTaxRate(settings.customTaxRatePct !== null ? String(settings.customTaxRatePct) : "");
    setApplyTaxOnEbay(settings.applyTaxOnEbay);
    setEbayImportFeePct(String(settings.ebayImportFeePct));
    setNonPrimeShipping(String(settings.amazonNonPrimeShipping));
  }, [settings]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const regionCfg = REGIONS.find((r) => r.region === region) ?? REGIONS[0];
      await api.updateSettings({
        defaultRegion: regionCfg.region,
        defaultCurrency: regionCfg.currency,
        defaultSensitivity: sensitivity,
        cooldownHours: Number.parseInt(cooldownHours, 10) || 168,
        quietHoursEnabled: quietEnabled,
        quietHoursStart: quietStart,
        quietHoursEnd: quietEnd,
        taxProvince,
        customTaxRatePct:
          taxProvince === "CUSTOM" && customTaxRate.trim()
            ? Number.parseFloat(customTaxRate)
            : null,
        applyTaxOnEbay,
        ebayImportFeePct: Number.parseFloat(ebayImportFeePct) || 0,
        amazonNonPrimeShipping: Number.parseFloat(nonPrimeShipping) || 0,
        ...(webhookInput.trim() ? { discordWebhookUrl: webhookInput.trim() } : {}),
      });
      setWebhookInput("");
      onUpdated();
      setFeedback({ text: "Alert settings saved.", ok: true });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Save failed", ok: false });
    } finally {
      setSaving(false);
    }
  }

  async function handleClearWebhook() {
    await api.updateSettings({ discordWebhookUrl: null });
    onUpdated();
    setFeedback({ text: "Discord webhook removed.", ok: true });
  }

  async function handleSendTest() {
    setTesting(true);
    setFeedback(null);
    try {
      await api.sendTestAlert(webhookInput.trim() || undefined);
      onUpdated();
      setFeedback({ text: "Discord test embed delivered!", ok: true });
    } catch (err) {
      setFeedback({ text: err instanceof Error ? err.message : "Test failed", ok: false });
    } finally {
      setTesting(false);
    }
  }

  const visibleAlerts = alerts.filter((a) => logFilter === "all" || a.status === logFilter);

  return (
    <div className="grid w-full grid-cols-1 gap-5 xl:grid-cols-12">
      {/* Left: Discord Webhook + Rules */}
      <form onSubmit={handleSaveSettings} className="v-card flex flex-col gap-5 p-5 xl:col-span-6">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Discord Webhook &amp; Rules</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Private webhook URLs are stored locally in SQLite and masked in all API responses.
            </p>
          </div>
          <Bell className="h-5 w-5" style={{ color: "var(--accent-primary)" }} />
        </div>

        <div className="v-subcard flex flex-col gap-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
              Discord Webhook URL
            </span>
            {settings?.discordWebhookConfigured ? (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
                style={{ background: "var(--emerald-soft)", color: "var(--emerald)" }}
              >
                <ShieldCheck className="h-3.5 w-3.5" /> Configured ({settings.discordWebhookMasked})
              </span>
            ) : (
              <span className="text-xs" style={{ color: "var(--text-muted)" }}>
                Not configured yet
              </span>
            )}
          </div>

          <input
            type="url"
            value={webhookInput}
            onChange={(e) => setWebhookInput(e.target.value)}
            placeholder={
              settings?.discordWebhookConfigured
                ? "Paste a new webhook URL to replace existing..."
                : "https://discord.com/api/webhooks/..."
            }
            className="v-input w-full px-3 py-2 text-sm"
          />

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleSendTest}
              disabled={testing}
              className="v-btn inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium"
              style={{
                background: "var(--bg-surface)",
                borderColor: "var(--border-subtle)",
                color: "var(--text-primary)",
              }}
            >
              <Send className="h-3.5 w-3.5" />
              {testing ? "Sending..." : "Send Test Alert"}
            </button>
            {settings?.discordWebhookConfigured && (
              <button
                type="button"
                onClick={handleClearWebhook}
                className="v-btn rounded-lg border px-3 py-1.5 text-xs font-medium"
                style={{
                  background: "var(--bg-surface)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--rose)",
                }}
              >
                Remove Webhook
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold" style={{ color: "var(--text-secondary)" }}>
            Global Deal Sensitivity Preset
          </span>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {PRESETS.map((p) => {
              const selected = sensitivity === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setSensitivity(p.id)}
                  className="flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition-colors"
                  style={{
                    background: selected ? "var(--accent-soft)" : "var(--bg-elevated)",
                    borderColor: selected ? "var(--accent-primary)" : "var(--border-subtle)",
                  }}
                >
                  <div className="flex w-full items-center justify-between text-sm font-semibold">
                    <span>{p.title}</span>
                    {selected && <Check className="h-4 w-4" style={{ color: "var(--accent-primary)" }} />}
                  </div>
                  <p className="text-xs leading-relaxed" style={{ color: "var(--text-secondary)" }}>
                    {p.desc}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Default Marketplace Region
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value as RegionCode)}
              className="v-input px-3 py-2 text-sm"
            >
              {REGIONS.map((r) => (
                <option key={r.region} value={r.region}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Per-Item Cooldown (hours · default 168h / 7d)
            <input
              type="number"
              min="1"
              max="720"
              value={cooldownHours}
              onChange={(e) => setCooldownHours(e.target.value)}
              className="v-input px-3 py-2 text-sm tabular-nums"
            />
          </label>
        </div>

        <div className="v-subcard flex flex-col gap-3 p-4">
          <div className="text-xs font-semibold" style={{ color: "var(--text-primary)" }}>
            Canadian Taxes &amp; Landed Fees (Amazon vs eBay)
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs sm:col-span-2" style={{ color: "var(--text-secondary)" }}>
              Province / Tax Rate
              <select
                value={taxProvince}
                onChange={(e) => setTaxProvince(e.target.value as CanadianProvinceCode)}
                className="v-input px-3 py-1.5 text-sm"
              >
                {PROVINCES.map((p) => (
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
                value={ebayImportFeePct}
                onChange={(e) => setEbayImportFeePct(e.target.value)}
                className="v-input px-3 py-1.5 text-sm tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1 text-xs" style={{ color: "var(--text-secondary)" }}>
              Amazon Non-Prime Ship (&lt;$35)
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
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
            <input
              type="checkbox"
              checked={applyTaxOnEbay}
              onChange={(e) => setApplyTaxOnEbay(e.target.checked)}
            />
            Apply province tax on eBay Canada listings (uncheck for private tax-exempt sellers)
          </label>
        </div>

        <div className="v-subcard flex flex-wrap items-center justify-between gap-3 p-3.5">
          <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={quietEnabled}
              onChange={(e) => setQuietEnabled(e.target.checked)}
              className="h-4 w-4 accent-blue-500"
            />
            Quiet Hours
          </label>
          <div className="flex items-center gap-2 text-xs tabular-nums">
            <input
              type="time"
              value={quietStart}
              onChange={(e) => setQuietStart(e.target.value)}
              disabled={!quietEnabled}
              className="v-input px-2.5 py-1 text-xs"
            />
            <span style={{ color: "var(--text-muted)" }}>to</span>
            <input
              type="time"
              value={quietEnd}
              onChange={(e) => setQuietEnd(e.target.value)}
              disabled={!quietEnabled}
              className="v-input px-2.5 py-1 text-xs"
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          {feedback ? (
            <span
              className="text-xs font-medium"
              style={{ color: feedback.ok ? "var(--emerald)" : "var(--rose)" }}
            >
              {feedback.text}
            </span>
          ) : (
            <span />
          )}
          <button
            type="submit"
            disabled={saving}
            className="v-btn rounded-lg px-4 py-2 text-xs font-semibold text-white"
            style={{ background: "var(--accent-primary)" }}
          >
            {saving ? "Saving..." : "Save Alert Settings"}
          </button>
        </div>
      </form>

      {/* Right: Alert History Log */}
      <section className="v-card flex flex-col gap-4 p-5 xl:col-span-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Alert History &amp; Suppression Log</h2>
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              Every delivered alert and why noisy alerts were suppressed.
            </p>
          </div>

          <div className="flex items-center gap-1">
            {(["all", "sent", "suppressed", "failed"] as const).map((status) => (
              <button
                key={status}
                type="button"
                onClick={() => setLogFilter(status)}
                className="v-btn rounded-lg px-2.5 py-1 text-xs font-medium capitalize"
                style={{
                  background: logFilter === status ? "var(--accent-primary)" : "var(--bg-elevated)",
                  color: logFilter === status ? "#ffffff" : "var(--text-secondary)",
                }}
              >
                {status}
              </button>
            ))}
          </div>
        </div>

        {visibleAlerts.length === 0 ? (
          <div className="v-subcard flex h-72 items-center justify-center p-6 text-center text-sm" style={{ color: "var(--text-muted)" }}>
            No alert activity recorded yet.
          </div>
        ) : (
          <div className="flex max-h-[640px] flex-col gap-2 overflow-y-auto pr-1">
            {visibleAlerts.map((entry) => {
              const badgeBg =
                entry.status === "sent"
                  ? "var(--emerald-soft)"
                  : entry.status === "failed"
                    ? "var(--rose-soft)"
                    : "var(--amber-soft)";
              const badgeColor =
                entry.status === "sent"
                  ? "var(--emerald)"
                  : entry.status === "failed"
                    ? "var(--rose)"
                    : "var(--amber)";
              return (
                <div key={entry.id} className="v-subcard flex flex-col gap-1 px-3.5 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="line-clamp-1 text-sm font-medium">{entry.title}</span>
                    <span
                      className="shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold capitalize"
                      style={{ background: badgeBg, color: badgeColor }}
                    >
                      {entry.status}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                    <span>{entry.triggerReason}</span>
                    <span className="tabular-nums">
                      {entry.effectivePrice !== null
                        ? `${formatCurrency(entry.effectivePrice, entry.currency)} · `
                        : ""}
                      {formatRelativeTime(entry.createdAt)}
                    </span>
                  </div>
                  {entry.detail && (
                    <div className="text-xs" style={{ color: "var(--text-muted)" }}>
                      {entry.detail}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
