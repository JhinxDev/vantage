/** Work that the HTTP routes and the local MCP and command line backend both need. */
import { buildEbayCompareSearchUrl } from "../collectors/cross-market.js";
import { buildEbayCanadaSearchUrl } from "../collectors/ebay-hunts.js";
import type { VantageDatabase } from "../db.js";
import type { JobStart, VantageScheduler } from "../scheduler.js";
import type { CrossMarketLink, EbayHunt, JobState, OverviewData } from "../types.js";
import { VANTAGE_VERSION } from "../version.js";
import type { NewHuntInput } from "./schemas.js";

export function buildOverview(db: VantageDatabase, scheduler: VantageScheduler): OverviewData {
  const overview = db.getOverview();
  return {
    ...overview,
    freshness: { ...overview.freshness, nextCheckAt: scheduler.nextPriceCheckAt() },
    extension: db.getExtensionStatus(VANTAGE_VERSION),
  };
}

export function huntLinks(hunt: EbayHunt) {
  return {
    searchUrl: buildEbayCanadaSearchUrl(hunt),
    soldCompsUrl: buildEbayCanadaSearchUrl(hunt, { soldComps: true }),
  };
}

export function listHunts(db: VantageDatabase) {
  return {
    hunts: db.listEbayHunts().map((hunt) => ({ ...hunt, ...huntLinks(hunt) })),
    ebayApiConfigured: Boolean(db.getEbayCredentials()),
  };
}

export function huntDetail(db: VantageDatabase, huntId: number) {
  const hunt = db.getEbayHuntById(huntId);
  if (!hunt) return null;
  return { hunt, listings: db.listEbayHuntListings(huntId, "active"), ...huntLinks(hunt) };
}

export async function createHunt(db: VantageDatabase, scheduler: VantageScheduler, input: NewHuntInput) {
  const hunt = db.createEbayHunt(input);
  const research = await scheduler.researchEbayHunt(hunt.id);
  return {
    hunt: research?.hunt ?? hunt,
    listings: research?.listings ?? [],
    mode: research?.mode ?? "extension_research",
    ...huntLinks(hunt),
  };
}

export function listComparisons(
  db: VantageDatabase,
  filters: Parameters<VantageDatabase["listCrossMarketComparisons"]>[0],
) {
  const comparisons = db.listCrossMarketComparisons(filters);
  const settings = db.getSettings();
  return {
    comparisons,
    ebayApiConfigured: settings.ebayApiConfigured,
    taxLabel: settings.taxLabel,
    effectiveTaxRatePct: settings.effectiveTaxRatePct,
    taxSettings: {
      taxProvince: settings.taxProvince,
      customTaxRatePct: settings.customTaxRatePct,
      effectiveTaxRatePct: settings.effectiveTaxRatePct,
      taxLabel: settings.taxLabel,
      applyTaxOnEbay: settings.applyTaxOnEbay,
      ebayImportFeePct: settings.ebayImportFeePct,
      amazonNonPrimeShipping: settings.amazonNonPrimeShipping,
    },
  };
}

export function patchComparison(
  db: VantageDatabase,
  amazonItemId: number,
  patch: Parameters<VantageDatabase["patchCrossMarketLink"]>[1],
) {
  const link = db.patchCrossMarketLink(amazonItemId, patch);
  if (!link) return null;
  return {
    link,
    ...comparisonLinks(amazonItemId, link),
    comparison: db.getCrossMarketComparison(amazonItemId),
  };
}

export function comparisonLinks(amazonItemId: number, link: CrossMarketLink) {
  return {
    searchUrl: buildEbayCompareSearchUrl(amazonItemId, link),
    soldCompsUrl: buildEbayCompareSearchUrl(amazonItemId, link, { soldComps: true }),
  };
}

/** What a waited-for request answers once the job has ended. */
export async function finishedStart(start: JobStart) {
  const job = await start.finished;
  return { ...finishedJob(job), ...start.result, alreadyRunning: start.alreadyRunning };
}

/** A finished job: its state plus the counters the old synchronous routes returned. */
export function finishedJob(job: JobState) {
  const ok = job.status !== "error";
  switch (job.kind) {
    case "price_refresh":
      return { ok, job, checked: job.done, throttled: job.blocked, alertsSent: job.alertsSent };
    case "comparison_scan":
      return {
        ok,
        job,
        mode: "ebay_api" as const,
        scanned: job.done,
        alertsSent: job.alertsSent,
        queueLength: job.total,
      };
    case "radar_scan":
      return { ok, job, alertsSent: job.alertsSent };
  }
}

