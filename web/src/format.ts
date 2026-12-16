import type { DealTier, FreshnessStatus, ItemBucket } from "./types";

export function formatCurrency(amount: number | null | undefined, currency = "CAD"): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "—";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "Never";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "Unknown";
  const diffSec = Math.round((Date.now() - ms) / 1000);
  if (diffSec < 60) return "Just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 48) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  return `${diffDays}d ago`;
}

export function bucketLabel(bucket: ItemBucket): string {
  switch (bucket) {
    case "amazon_cart":
      return "Amazon Cart";
    case "amazon_saved":
      return "Saved for Later";
    case "ebay_watchlist":
      return "eBay Watchlist";
    case "manual":
      return "Manual Watch";
  }
}

export function freshnessLabel(status: FreshnessStatus): string {
  switch (status) {
    case "extension_sync":
      return "Extension Sync";
    case "live_check":
      return "Live Check";
    case "baseline_only":
      return "Baseline Only";
    case "throttled":
      return "Throttled";
    case "stale":
      return "Stale";
  }
}

export function tierBadgeStyle(tier: DealTier): { label: string; bg: string; color: string } {
  switch (tier) {
    case "steal":
      return { label: "Steal", bg: "var(--emerald-soft)", color: "var(--emerald)" };
    case "strong":
      return { label: "Strong Deal", bg: "var(--accent-soft)", color: "var(--accent-hover)" };
    case "watch":
      return { label: "Watching", bg: "var(--amber-soft)", color: "var(--amber)" };
    case "mediocre":
      return { label: "Typical", bg: "var(--bg-elevated)", color: "var(--text-secondary)" };
    default:
      return { label: "Baseline", bg: "var(--bg-elevated)", color: "var(--text-muted)" };
  }
}
