import type {
  AmazonAllInBreakdown,
  CrossMarketLink,
  CrossMarketMatch,
  EbayHunt,
  EbayHuntListing,
  RadarDeal,
  TrackedItem,
} from "../types.js";
import type { FetchLike } from "./amazon.js";

const WEBHOOK_URL_RE = /^https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;

export function isValidDiscordWebhookUrl(url: string | null | undefined): boolean {
  return WEBHOOK_URL_RE.test(String(url ?? "").trim());
}

export interface DiscordSendResult {
  ok: boolean;
  statusCode?: number;
  error?: string;
}

function formatMoney(amount: number | null, currency: string): string {
  if (amount === null || !Number.isFinite(amount)) return "N/A";
  return `${currency} ${amount.toFixed(2)}`;
}

function bucketLabel(bucket: TrackedItem["bucket"]): string {
  switch (bucket) {
    case "amazon_cart":
      return "Amazon Cart";
    case "amazon_saved":
      return "Amazon Saved for Later";
    case "ebay_watchlist":
      return "eBay Watchlist";
    default:
      return "Tracked Item";
  }
}

export function buildItemDealEmbed(item: TrackedItem, triggerReason: string) {
  const fields: Array<{ name: string; value: string; inline?: boolean }> = [
    {
      name: "Effective Price",
      value: formatMoney(item.effectivePrice, item.currency),
      inline: true,
    },
    {
      name: "Deal Score",
      value: `${item.dealScore}/100 (${item.dealTier.toUpperCase()})`,
      inline: true,
    },
    {
      name: "Source",
      value: bucketLabel(item.bucket),
      inline: true,
    },
  ];

  const breakdownParts: string[] = [];
  if (item.listedPrice !== null) breakdownParts.push(`Listed: ${formatMoney(item.listedPrice, item.currency)}`);
  if (item.couponDiscount > 0) breakdownParts.push(`Coupon: -${formatMoney(item.couponDiscount, item.currency)}`);
  if (item.shippingCost > 0) breakdownParts.push(`Shipping: +${formatMoney(item.shippingCost, item.currency)}`);
  if (breakdownParts.length > 0) {
    fields.push({ name: "Price Breakdown", value: breakdownParts.join(" · "), inline: false });
  }

  const baselineParts: string[] = [];
  const median = item.median90d ?? item.camelAvg90d;
  const shortHistory = item.camelAvg90d === null && item.trackingDays < 60;
  if (median !== null) {
    const label = shortHistory ? `Usual price (${Math.max(1, item.trackingDays)} days)` : "Usual price";
    baselineParts.push(`${label}: ${formatMoney(median, item.currency)}`);
  }
  // Only an outside source knows the all-time low. Our own readings only cover the days we watched.
  if (item.camelAtlPrice !== null) {
    baselineParts.push(`All-time low: ${formatMoney(item.camelAtlPrice, item.currency)}`);
  } else if (item.lowestObserved !== null && item.priceChangeCount > 0) {
    const days = Math.max(1, item.trackingDays);
    baselineParts.push(`Lowest seen in ${days} days: ${formatMoney(item.lowestObserved, item.currency)}`);
  }
  if (baselineParts.length > 0) {
    fields.push({ name: "Historical Baseline", value: baselineParts.join(" · "), inline: false });
  }

  return {
    username: "Vantage Deals",
    embeds: [
      {
        title: item.title.slice(0, 240),
        url: item.url,
        description: `**Why it triggered:** ${triggerReason}`,
        color: item.dealTier === "steal" ? 0x10b981 : 0x3b82f6,
        thumbnail: item.imageUrl ? { url: item.imageUrl } : undefined,
        fields,
        footer: {
          text: `Vantage · ${item.marketplace.toUpperCase()} (${item.region})`,
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export function buildRadarDealEmbed(deal: RadarDeal, ruleName: string) {
  return {
    username: "Vantage Deal Radar",
    embeds: [
      {
        title: deal.title.slice(0, 240),
        url: deal.url,
        description: `Matched Radar Rule **${ruleName}** · ${deal.reasons.join(" · ")}`,
        color: 0x3b82f6,
        fields: [
          {
            name: "Price",
            value: formatMoney(deal.price, deal.currency),
            inline: true,
          },
          {
            name: "Radar Score",
            value: `${deal.dealScore}/100`,
            inline: true,
          },
          {
            name: "Source",
            value: deal.merchant ? `${deal.source.toUpperCase()} (${deal.merchant})` : deal.source.toUpperCase(),
            inline: true,
          },
        ],
        footer: {
          text: "Vantage Deal Radar",
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

async function postWebhook(
  webhookUrl: string,
  body: unknown,
  fetchImpl: FetchLike = fetch,
): Promise<DiscordSendResult> {
  if (!isValidDiscordWebhookUrl(webhookUrl)) {
    return { ok: false, error: "Invalid Discord webhook URL" };
  }
  try {
    const res = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 204 || res.ok) {
      return { ok: true, statusCode: res.status };
    }
    const text = await res.text().catch(() => "");
    return { ok: false, statusCode: res.status, error: text.slice(0, 200) || `HTTP ${res.status}` };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function sendDiscordDealAlert(
  webhookUrl: string,
  item: TrackedItem,
  triggerReason: string,
  fetchImpl: FetchLike = fetch,
): Promise<DiscordSendResult> {
  return postWebhook(webhookUrl, buildItemDealEmbed(item, triggerReason), fetchImpl);
}

/** Discord limits how many messages come at once. Such an alert is worth another try. */
export function isDiscordBusy(res: { ok: boolean; statusCode?: number }): boolean {
  return !res.ok && res.statusCode !== undefined && (res.statusCode === 429 || res.statusCode >= 500);
}

export async function sendDiscordRadarAlert(
  webhookUrl: string,
  deal: RadarDeal,
  ruleName: string,
  fetchImpl: FetchLike = fetch,
): Promise<DiscordSendResult> {
  return postWebhook(webhookUrl, buildRadarDealEmbed(deal, ruleName), fetchImpl);
}

export function buildEbayHuntEmbed(hunt: EbayHunt, listing: EbayHuntListing) {
  return {
    username: "Vantage eBay Canada",
    embeds: [
      {
        title: listing.title.slice(0, 240),
        url: listing.url,
        description: `Hunt **${hunt.name}** · ${listing.reasons.join(" · ")}`,
        color: 0x10b981,
        thumbnail: listing.imageUrl ? { url: listing.imageUrl } : undefined,
        fields: [
          {
            name: "Landed Price",
            value: formatMoney(listing.landedPrice, listing.currency),
            inline: true,
          },
          {
            name: "Canada Median",
            value: formatMoney(hunt.marketMedianCad, listing.currency),
            inline: true,
          },
          {
            name: "Deal Score",
            value: `${listing.dealScore}/100 (${listing.dealTier.toUpperCase()})`,
            inline: true,
          },
        ],
        footer: {
          text: hunt.canadaOnly ? "Vantage eBay Canada Hunt" : "Vantage eBay Hunt",
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export async function sendDiscordEbayHuntAlert(
  webhookUrl: string,
  hunt: EbayHunt,
  listing: EbayHuntListing,
  fetchImpl: FetchLike = fetch,
): Promise<DiscordSendResult> {
  return postWebhook(webhookUrl, buildEbayHuntEmbed(hunt, listing), fetchImpl);
}

export function buildCrossMarketDealEmbed(
  amazonItem: TrackedItem,
  link: CrossMarketLink,
  match: CrossMarketMatch,
  amazonBreakdown: AmazonAllInBreakdown,
  taxLabel: string,
) {
  const ebayParts = [`Item ${formatMoney(match.listedPrice, match.currency)}`];
  ebayParts.push(match.shippingCost > 0 ? `+${match.shippingCost.toFixed(2)} ship` : "Free ship");
  if (match.importCharges > 0) ebayParts.push(`+${match.importCharges.toFixed(2)} import`);
  if (match.estimatedTax > 0) ebayParts.push(`+${match.estimatedTax.toFixed(2)} tax`);

  const amzParts = [
    amazonBreakdown.listedPrice !== null
      ? `Item ${formatMoney(amazonBreakdown.listedPrice, amazonItem.currency)}`
      : "Item N/A",
  ];
  if (amazonBreakdown.couponDiscount > 0) {
    amzParts.push(`-${amazonBreakdown.couponDiscount.toFixed(2)} coupon`);
  }
  amzParts.push(amazonBreakdown.shipping > 0 ? `+${amazonBreakdown.shipping.toFixed(2)} ship` : "Free ship");
  if (amazonBreakdown.estimatedTax > 0) amzParts.push(`+${amazonBreakdown.estimatedTax.toFixed(2)} tax`);

  const savingsParts: string[] = [];
  if (match.savingsVsAmazonCad !== null && match.savingsVsAmazonCad > 0) {
    savingsParts.push(
      `CA$${match.savingsVsAmazonCad.toFixed(2)} (${(match.savingsVsAmazonPct ?? 0).toFixed(0)}%) cheaper than Amazon`,
    );
  }
  if (match.savingsVsNormalCad !== null && match.savingsVsNormalCad > 0) {
    savingsParts.push(
      `CA$${match.savingsVsNormalCad.toFixed(2)} (${(match.savingsVsNormalPct ?? 0).toFixed(0)}%) below normal`,
    );
  }

  return {
    username: "Vantage Amazon vs eBay",
    embeds: [
      {
        title: `eBay Steal: ${match.title.slice(0, 220)}`,
        url: match.url,
        description: `Matches your **${bucketLabel(amazonItem.bucket)}** item: ${amazonItem.title.slice(0, 120)}\n${match.reasons.join(" · ")}`,
        color: 0x10b981,
        thumbnail: match.imageUrl || amazonItem.imageUrl ? { url: (match.imageUrl || amazonItem.imageUrl)! } : undefined,
        fields: [
          {
            name: "eBay All-In",
            value: `${formatMoney(match.allInPrice, match.currency)}\n${ebayParts.join(" · ")}`,
            inline: true,
          },
          {
            name: "Amazon All-In",
            value: `${formatMoney(amazonBreakdown.allInPrice, amazonItem.currency)}\n${amzParts.join(" · ")}`,
            inline: true,
          },
          {
            name: "Condition & Score",
            value: `${match.conditionLabel || "Working"} · ${match.dealScore}/100 (${match.dealTier.toUpperCase()})`,
            inline: true,
          },
          ...(savingsParts.length > 0
            ? [{ name: "All-In Savings", value: savingsParts.join(" · "), inline: false }]
            : []),
        ],
        footer: {
          text: `Vantage Parallel Compare · ${taxLabel} · Search: ${link.query}`,
        },
        timestamp: new Date().toISOString(),
      },
    ],
  };
}

export async function sendDiscordCrossMarketAlert(
  webhookUrl: string,
  amazonItem: TrackedItem,
  link: CrossMarketLink,
  match: CrossMarketMatch,
  amazonBreakdown: AmazonAllInBreakdown,
  taxLabel: string,
  fetchImpl: FetchLike = fetch,
): Promise<DiscordSendResult> {
  return postWebhook(
    webhookUrl,
    buildCrossMarketDealEmbed(amazonItem, link, match, amazonBreakdown, taxLabel),
    fetchImpl,
  );
}

export async function sendDiscordTestAlert(
  webhookUrl: string,
  fetchImpl: FetchLike = fetch,
): Promise<DiscordSendResult> {
  return postWebhook(
    webhookUrl,
    {
      username: "Vantage Deals",
      embeds: [
        {
          title: "Vantage Discord Webhook Connected",
          description:
            "High-signal steals from your Amazon Cart, eBay Watchlist, and Keyword Deal Radar will appear here.",
          color: 0x10b981,
          fields: [
            { name: "Default Sensitivity", value: "Strict (Steals Only)", inline: true },
            { name: "Status", value: "Ready", inline: true },
          ],
          footer: { text: "Vantage Test Notification" },
          timestamp: new Date().toISOString(),
        },
      ],
    },
    fetchImpl,
  );
}
