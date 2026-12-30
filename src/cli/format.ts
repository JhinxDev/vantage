/** Readable output for the command line. `--json` skips all of this. */
import type {
  AlertLog,
  AppSettings,
  CrossMarketComparisonDetail,
  CrossMarketComparisonSummary,
  EbayHunt,
  EbayHuntListing,
  ItemDetail,
  JobState,
  OverviewData,
  RadarDeal,
  RadarRule,
  SyncEvent,
  TrackedItem,
} from "../types.js";

const money = (value: number | null | undefined, currency = "") =>
  value === null || value === undefined ? "-" : `${currency ? `${currency} ` : ""}${value.toFixed(2)}`;

const when = (iso: string | null | undefined) => (iso ? iso.slice(0, 16).replace("T", " ") : "never");

const cut = (value: string, width: number) =>
  value.length > width ? `${value.slice(0, width - 3)}...` : value;

export function table(headings: string[], rows: Array<Array<string | number>>, empty = "Nothing to show."): string {
  if (rows.length === 0) return empty;
  const cells = [headings, ...rows.map((row) => row.map((cell) => String(cell).replace(/\s+/g, " ")))];
  const widths = headings.map((_, i) => Math.max(...cells.map((row) => row[i].length)));
  return cells.map((row) => row.map((cell, i) => cell.padEnd(widths[i])).join("  ").trimEnd()).join("\n");
}

export function itemLine(item: TrackedItem): string {
  return `#${item.id} ${item.title}\n${money(item.effectivePrice, item.currency)}, score ${item.dealScore} (${item.dealTier}), ${item.status}`;
}

export function items(list: TrackedItem[]): string {
  return table(
    ["ID", "TITLE", "PRICE", "TARGET", "SCORE", "BUCKET", "STATUS", "PRICE FROM"],
    list.map((i) => [
      i.id,
      cut(i.title, 48),
      money(i.effectivePrice, i.currency),
      money(i.targetPrice),
      `${i.dealScore} ${i.dealTier}`,
      i.bucket,
      i.status,
      when(i.lastPriceAt),
    ]),
    "No items match.",
  );
}

export function itemDetail({ item, snapshots, alerts, comparison }: ItemDetail): string {
  const lines = [
    itemLine(item),
    item.url,
    `Bucket ${item.bucket}, target ${money(item.targetPrice)}, sensitivity ${item.sensitivity ?? "default"}`,
    `Price confirmed ${when(item.lastPriceAt)}`,
    ...(item.scoreReasons.length ? [`Why: ${item.scoreReasons.join("; ")}`] : []),
  ];
  if (comparison?.bestMatch) {
    lines.push(
      `Best eBay match: ${money(comparison.bestMatch.allInPrice, "CAD")} all in, ${comparison.bestMatch.url}`,
    );
  }
  lines.push(
    "",
    table(
      ["READ AT", "PRICE", "SOURCE"],
      snapshots.slice(-10).map((s) => [when(s.recordedAt), money(s.effectivePrice), s.source]),
      "No price history yet.",
    ),
    "",
    alerts.length ? alertList(alerts.slice(0, 5)) : "No alerts for this item.",
  );
  return lines.join("\n");
}

export function alertList(list: AlertLog[]): string {
  return table(
    ["WHEN", "STATUS", "PRICE", "TITLE", "REASON"],
    list.map((a) => [
      when(a.lastSeenAt ?? a.createdAt),
      a.repeatCount > 1 ? `${a.status} x${a.repeatCount}` : a.status,
      money(a.effectivePrice, a.currency),
      cut(a.title, 40),
      cut(a.triggerReason, 50),
    ]),
    "No alerts.",
  );
}

export function overview(data: OverviewData): string {
  const { counts, cartTotals, freshness, extension } = data;
  return [
    `Active items: ${counts.active} (cart ${counts.amazonCart}, saved ${counts.amazonSaved}, eBay ${counts.ebayWatchlist}, manual ${counts.manual})`,
    `Steals: ${counts.steals}, strong: ${counts.strong}, new radar deals: ${counts.radarNew}`,
    `Cart total: ${money(cartTotals.currentEffectiveTotal, cartTotals.currency)}, possible savings ${money(cartTotals.potentialSavings)}`,
    `Prices: ${freshness.fresh} fresh, ${freshness.aging} aging, ${freshness.stale} stale, ${freshness.none} without a price`,
    ...(freshness.blockedMarketplaces.length
      ? [`Refusing the server right now: ${freshness.blockedMarketplaces.join(", ")}`]
      : []),
    `Next check: ${freshness.nextCheckAt ? when(freshness.nextCheckAt) : "not scheduled here"}`,
    `Extension: last sync ${when(extension.lastSyncAt)}, version ${extension.version ?? "unknown"}${extension.updateAvailable ? `, update to ${extension.latestVersion}` : ""}`,
    "",
    "Steals right now",
    items(data.stealsRightNow),
  ].join("\n");
}

export function radar(rules: RadarRule[], deals: RadarDeal[]): string {
  return [
    "Rules",
    table(
      ["ID", "NAME", "KEYWORDS", "MAX PRICE", "ON"],
      rules.map((r) => [r.id, cut(r.name, 30), cut(r.keywords.join(", "), 40), money(r.maxPrice), r.enabled ? "yes" : "no"]),
      "No rules.",
    ),
    "",
    "New deals",
    table(
      ["ID", "SOURCE", "PRICE", "SCORE", "TITLE", "LINK"],
      deals.map((d) => [d.id, d.source, money(d.price, d.currency), d.dealScore, cut(d.title, 50), d.url]),
      "No new deals.",
    ),
  ].join("\n");
}

export function hunts(list: EbayHunt[]): string {
  return table(
    ["ID", "NAME", "MEDIAN", "LOWEST", "STEALS", "LISTINGS", "SEARCHED"],
    list.map((h) => [
      h.id,
      cut(h.name, 40),
      money(h.marketMedianCad),
      money(h.lowestLandedCad),
      h.stealCount,
      h.listingCount,
      when(h.lastResearchedAt),
    ]),
    "No hunts.",
  );
}

export function huntDetail(hunt: EbayHunt, listings: EbayHuntListing[], searchUrl: string): string {
  return [
    `#${hunt.id} ${hunt.name}`,
    hunt.verdict ?? "Not searched yet.",
    searchUrl,
    "",
    table(
      ["ID", "LANDED", "TIER", "TITLE", "LINK"],
      listings.slice(0, 20).map((l) => [l.id, money(l.landedPrice, l.currency), l.dealTier, cut(l.title, 50), l.url]),
      "No listings.",
    ),
  ].join("\n");
}

export function comparisons(list: CrossMarketComparisonSummary[]): string {
  return table(
    ["ITEM", "TITLE", "AMAZON ALL IN", "EBAY ALL IN", "WINNER", "SAVING"],
    list.map((c) => [
      c.amazonItem.id,
      cut(c.amazonItem.title, 48),
      money(c.amazonBreakdown.allInPrice),
      money(c.bestMatch?.allInPrice),
      c.link.winner,
      money(c.link.savingsCad),
    ]),
    "No comparisons.",
  );
}

export function comparisonDetail(detail: CrossMarketComparisonDetail): string {
  return [
    itemLine(detail.amazonItem),
    `Amazon all in: ${money(detail.amazonBreakdown.allInPrice, "CAD")} (${detail.taxProfile.label})`,
    detail.link.verdict ?? "Not compared yet.",
    detail.searchUrl,
    "",
    table(
      ["MATCH", "ALL IN", "TIER", "TITLE", "LINK"],
      detail.matches.slice(0, 10).map((m) => [m.id, money(m.allInPrice), m.dealTier, cut(m.title, 50), m.url]),
      "No eBay matches.",
    ),
  ].join("\n");
}

export function events(list: SyncEvent[]): string {
  return table(
    ["WHEN", "SOURCE", "BUCKET", "SEEN", "ADDED", "UPDATED", "ARCHIVED", "ALERTS", "STATUS", "DETAIL"],
    list.map((e) => [
      when(e.createdAt),
      e.source,
      e.bucket,
      e.itemsSeen,
      e.itemsAdded,
      e.itemsUpdated,
      e.itemsArchived,
      e.alertsSent,
      e.status,
      cut(e.detail ?? "", 60),
    ]),
    "No events.",
  );
}

export function jobs(list: JobState[]): string {
  return table(
    ["JOB", "STATUS", "DONE", "STARTED", "MESSAGE"],
    list.map((j) => [j.kind, j.status, `${j.done}/${j.total}`, when(j.startedAt), j.message]),
    "No jobs. Jobs are kept by a running server: set VANTAGE_URL to see them.",
  );
}

export function settings(s: AppSettings): string {
  return table(
    ["SETTING", "VALUE"],
    Object.entries(s).map(([key, value]) => [key, value === null ? "-" : String(value)]),
  );
}
