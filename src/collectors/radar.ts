import { getRegionConfig } from "../config.js";
import { parsePriceText, roundMoney } from "../scoring.js";
import type { RadarRule, RegionCode } from "../types.js";
import { decodeHtmlEntities, type FetchLike } from "./amazon.js";

export interface RadarCandidate {
  source: "rfd" | "camel" | "ebay";
  externalKey: string;
  title: string;
  url: string;
  merchant: string | null;
  imageUrl: string | null;
  price: number | null;
  currency: string;
  communityScore: number | null;
  dropPct: number | null;
}

function stripCdata(raw: string): string {
  return raw.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "").trim();
}

function extractTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = block.match(re);
  return match ? decodeHtmlEntities(stripCdata(match[1])) : null;
}

function extractAtomLink(block: string): string | null {
  const hrefMatch = block.match(/<link[^>]*href=["']([^"']+)["'][^>]*\/?>/i);
  if (hrefMatch) return decodeHtmlEntities(hrefMatch[1].trim());
  return extractTag(block, "link");
}

function extractMediaImage(block: string): string | null {
  const mediaMatch =
    block.match(/<media:thumbnail[^>]*url=["']([^"']+)["']/i) ??
    block.match(/<media:content[^>]*url=["']([^"']+)["']/i) ??
    block.match(/<link[^>]*rel=["']enclosure["'][^>]*href=["']([^"']+)["']/i);
  return mediaMatch ? decodeHtmlEntities(mediaMatch[1].trim()) : null;
}

export function parseRedFlagDealsRss(xml: string, currency = "CAD"): RadarCandidate[] {
  const entryBlocks = [...xml.matchAll(/<(?:entry|item)\b[^>]*>([\s\S]*?)<\/(?:entry|item)>/gi)];
  const results: RadarCandidate[] = [];

  for (const match of entryBlocks) {
    const block = match[1];
    const title = extractTag(block, "title");
    const link = extractAtomLink(block);
    const desc = extractTag(block, "content") ?? extractTag(block, "description") ?? "";
    if (!title || !link) continue;

    // Extract merchant like "[Amazon.ca]" or "[Best Buy]" from RFD title
    const merchantMatch = title.match(/^\[([^\]]+)\]/);
    const merchant = merchantMatch ? merchantMatch[1].trim() : null;

    // Extract price from title or description
    const priceMatch = `${title} ${desc}`.match(/(?:CA\$|CDN\$|\$)\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/);
    const price = (priceMatch && parsePriceText(priceMatch[1])) || null;

    // Extract score if present in RSS metadata or description (e.g. "Score: 24" or "+18")
    const scoreMatch = desc.match(/(?:Score|Votes|Rating)\s*:\s*([+-]?\d+)/i);
    const communityScore = scoreMatch ? Number.parseInt(scoreMatch[1], 10) : null;

    const dropMatch = title.match(/(\d{1,2})\s*%\s*off/i);
    const dropPct = dropMatch ? Number.parseFloat(dropMatch[1]) : null;

    const idMatch = link.match(/t=(\d+)/) ?? link.match(/-(\d{6,})\/?$/);
    const externalKey = idMatch ? `rfd:${idMatch[1]}` : `rfd:${link}`;

    results.push({
      source: "rfd",
      externalKey,
      title: title.replace(/\s+/g, " ").trim(),
      url: link.trim(),
      merchant,
      imageUrl: extractMediaImage(block),
      price,
      currency,
      communityScore,
      dropPct,
    });
  }

  return results;
}

export function parseCamelTopDropsRss(xml: string, currency = "CAD"): RadarCandidate[] {
  const items = [...xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  const results: RadarCandidate[] = [];

  for (const match of items) {
    const block = match[1];
    const title = extractTag(block, "title");
    const link = extractTag(block, "link");
    const desc = extractTag(block, "description") ?? "";
    if (!title || !link) continue;

    // Live Camel titles look like: "Product Name - down 8.61% ($2.35) to $24.94 from $27.29"
    const dropMatch = `${title} ${desc}`.match(/(\d{1,2}(?:\.\d+)?)\s*%/);
    const dropPct = dropMatch ? roundMoney(Number.parseFloat(dropMatch[1])) : null;

    const currentPriceMatch =
      title.match(/\bto\s+(?:CA\$|CDN\$|US\$|\$|£|€)\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/i) ??
      `${title} ${desc}`.match(/(?:CA\$|CDN\$|US\$|\$|£|€)\s*(\d{1,5}(?:,\d{3})*(?:\.\d{1,2})?)/);
    const price = (currentPriceMatch && parsePriceText(currentPriceMatch[1])) || null;

    const asinMatch = link.match(/\/product\/([A-Z0-9]{10})/i);
    const externalKey = asinMatch ? `camel:${asinMatch[1].toUpperCase()}` : `camel:${link}`;

    results.push({
      source: "camel",
      externalKey,
      title: title.replace(/\s+/g, " ").trim(),
      url: link.trim(),
      merchant: "Amazon",
      imageUrl: null,
      price,
      currency,
      communityScore: null,
      dropPct,
    });
  }

  return results;
}

export interface RadarFeedResult {
  outcome: "ok" | "blocked" | "failed";
  candidates: RadarCandidate[];
}

async function fetchFeed(
  url: string,
  parse: (xml: string) => RadarCandidate[],
  fetchImpl: FetchLike,
): Promise<RadarFeedResult> {
  try {
    const res = await fetchImpl(url, {
      headers: {
        "user-agent": "Vantage/0.1 (self-hosted deal radar)",
        accept: "application/rss+xml, application/xml, text/xml;q=0.9",
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) {
      const refused = res.status === 403 || res.status === 429 || res.status === 503;
      return { outcome: refused ? "blocked" : "failed", candidates: [] };
    }
    return { outcome: "ok", candidates: parse(await res.text()) };
  } catch {
    return { outcome: "failed", candidates: [] };
  }
}

export function readRedFlagDealsFeed(currency = "CAD", fetchImpl: FetchLike = fetch): Promise<RadarFeedResult> {
  return fetchFeed(
    "https://forums.redflagdeals.com/feed/forum/9",
    (xml) => parseRedFlagDealsRss(xml, currency),
    fetchImpl,
  );
}

export function readCamelTopDropsFeed(region: RegionCode, fetchImpl: FetchLike = fetch): Promise<RadarFeedResult> {
  const cfg = getRegionConfig(region);
  return fetchFeed(
    `https://${cfg.camelSubdomain}.camelcamelcamel.com/top_drops/feed`,
    (xml) => parseCamelTopDropsRss(xml, cfg.currency),
    fetchImpl,
  );
}

export async function fetchRedFlagDeals(
  currency = "CAD",
  fetchImpl: FetchLike = fetch,
): Promise<RadarCandidate[]> {
  return (await readRedFlagDealsFeed(currency, fetchImpl)).candidates;
}

export async function fetchCamelTopDrops(
  region: RegionCode,
  fetchImpl: FetchLike = fetch,
): Promise<RadarCandidate[]> {
  return (await readCamelTopDropsFeed(region, fetchImpl)).candidates;
}

export interface MatchedRadarCandidate {
  candidate: RadarCandidate;
  rule: RadarRule;
  dealScore: number;
  reasons: string[];
}

export function matchRadarRules(
  candidates: RadarCandidate[],
  rules: RadarRule[],
): MatchedRadarCandidate[] {
  const activeRules = rules.filter((r) => r.enabled && r.keywords.length > 0);
  const matches: MatchedRadarCandidate[] = [];

  for (const candidate of candidates) {
    const haystack = `${candidate.title} ${candidate.merchant ?? ""}`.toLowerCase();

    for (const rule of activeRules) {
      if (rule.sources.length > 0 && !rule.sources.includes(candidate.source)) {
        continue;
      }

      const keywordMatched = rule.keywords.some((kw) => haystack.includes(kw.toLowerCase()));
      if (!keywordMatched) continue;

      const excluded = rule.excludeKeywords.some((ex) => haystack.includes(ex.toLowerCase()));
      if (excluded) continue;

      if (rule.maxPrice !== null && candidate.price !== null && candidate.price > rule.maxPrice) {
        continue;
      }

      if (
        rule.minRfdScore !== null &&
        candidate.source === "rfd" &&
        candidate.communityScore !== null &&
        candidate.communityScore < rule.minRfdScore
      ) {
        continue;
      }

      if (
        rule.minDropPct !== null &&
        candidate.dropPct !== null &&
        candidate.dropPct < rule.minDropPct
      ) {
        continue;
      }

      let dealScore = 55;
      const reasons: string[] = [`Matched rule "${rule.name}"`];

      if (candidate.dropPct !== null && candidate.dropPct >= 25) {
        dealScore += Math.min(35, Math.round(candidate.dropPct));
        reasons.push(`${candidate.dropPct.toFixed(0)}% drop`);
      } else if (candidate.dropPct !== null && candidate.dropPct > 0) {
        dealScore += Math.round(candidate.dropPct * 0.8);
        reasons.push(`${candidate.dropPct.toFixed(0)}% off`);
      }

      if (candidate.communityScore !== null && candidate.communityScore > 0) {
        dealScore += Math.min(25, Math.round(candidate.communityScore / 2));
        reasons.push(`RFD score +${candidate.communityScore}`);
      }

      if (rule.maxPrice !== null && candidate.price !== null && candidate.price <= rule.maxPrice * 0.85) {
        dealScore += 10;
        reasons.push(`Well under ${rule.maxPrice} cap`);
      }

      matches.push({
        candidate,
        rule,
        dealScore: Math.max(0, Math.min(100, dealScore)),
        reasons,
      });
      break;
    }
  }

  return matches;
}
