import type { DealTier, ItemBucket, Marketplace, RegionCode, SensitivityPreset } from "../types";

let homeCurrency = "CAD";

/** Prices in the home currency show a plain "$"; any other currency keeps its full sign. */
export function setHomeCurrency(currency: string): void {
  if (currency) homeCurrency = currency;
}

const moneyFormats = new Map<string, Intl.NumberFormat>();

export function money(amount: number | null | undefined, currency = homeCurrency, digits = 2): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return "No price";
  const key = `${currency}:${digits}:${homeCurrency}`;
  let format = moneyFormats.get(key);
  if (!format) {
    try {
      format = new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
        currencyDisplay: currency === homeCurrency ? "narrowSymbol" : "symbol",
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      });
    } catch {
      return `${currency} ${amount.toFixed(digits)}`;
    }
    moneyFormats.set(key, format);
  }
  return format.format(amount);
}

export function percent(value: number, digits = 0): string {
  return `${Math.abs(value).toFixed(digits)}%`;
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "unknown";
  const minutes = Math.round((now - then) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours} h ago`;
  return `${plural(Math.round(hours / 24), "day")} ago`;
}

export function timeUntil(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "not planned";
  const minutes = Math.round((Date.parse(iso) - now) / 60_000);
  if (!Number.isFinite(minutes)) return "not planned";
  if (minutes < 1) return "any moment";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 36 ? `in ${hours} h` : `in ${plural(Math.round(hours / 24), "day")}`;
}

const dayFormat = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const dateTimeFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function shortDate(iso: string | number | null | undefined): string {
  if (iso === null || iso === undefined) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dayFormat.format(date);
}

export function dateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : dateTimeFormat.format(date);
}

/** Shop titles run to 200 characters. The first clause names the product; the full text stays in the tooltip. */
export function shortTitle(title: string, max = 72): string {
  const text = title.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const clause = text.slice(18, max + 1).search(/\s[-–—|]\s|[,;(|]/);
  if (clause >= 0) return text.slice(0, 18 + clause).trim();
  const cut = text.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : max).trim()}…`;
}

export const BUCKET_LABEL: Record<ItemBucket, string> = {
  amazon_cart: "Cart",
  amazon_saved: "Saved for later",
  ebay_watchlist: "Watchlist",
  manual: "Added by you",
};

export const SHOP_LABEL: Record<Marketplace, string> = { amazon: "Amazon", ebay: "eBay" };

export const SENSITIVITY_LABEL: Record<SensitivityPreset, string> = {
  strict: "Only real steals (score 80+)",
  strong: "Strong deals too (score 65+)",
  target_only: "Only at my target price",
  muted: "Never",
};

export const TIER_LABEL: Record<DealTier, string> = {
  steal: "Steal",
  strong: "Strong deal",
  watch: "Slightly low",
  mediocre: "Usual price",
  unknown: "Too early to tell",
};

const AMAZON_HOST: Record<RegionCode, string> = {
  CA: "www.amazon.ca",
  US: "www.amazon.com",
  UK: "www.amazon.co.uk",
  DE: "www.amazon.de",
  FR: "www.amazon.fr",
};

export function amazonCartUrl(region: RegionCode): string {
  return `https://${AMAZON_HOST[region]}/gp/cart/view.html`;
}
