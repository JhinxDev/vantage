import { readJsonObject } from "../body.js";
import {
  jobReply,
  queryInput,
  requireToken,
  requireTokenFromExtension,
  type AppRouter,
} from "../context.js";
import { notFound } from "../errors.js";
import { mapEbayListings, rowList } from "../listings.js";
import { listComparisons, patchComparison } from "../operations.js";
import { json } from "../respond.js";
import { parseComparisonPatch } from "../schemas.js";
import {
  COMPARE_BUCKETS,
  LISTING_STATUSES,
  optionalEnum,
  optionalText,
  requiredEnum,
  WINNERS,
} from "../validate.js";

const missing = () => notFound("Amazon item not found");

export function compareRoutes(router: AppRouter): void {
  router.add("GET", "/api/compare", ({ app, url }) => {
    const query = queryInput(url);
    const dealsOnly = optionalEnum(query, "dealsOnly", ["true", "1", "false", "0"] as const);
    return json(
      200,
      listComparisons(app.db, {
        bucket: optionalEnum(query, "bucket", ["all", ...COMPARE_BUCKETS] as const) ?? "all",
        winner: optionalEnum(query, "winner", ["all", ...WINNERS] as const) ?? "all",
        dealsOnly: dealsOnly === "true" || dealsOnly === "1",
        search: optionalText(query, "q", 200) ?? "",
      }),
    );
  });

  router.add(
    "GET",
    "/api/compare/queue",
    (context) => {
      requireTokenFromExtension(context);
      const { app, url } = context;
      const limit = Math.max(1, Math.min(100, Number.parseInt(url.searchParams.get("limit") || "50", 10) || 50));
      const staleMinutes = Math.max(0, Number.parseInt(url.searchParams.get("staleMinutes") || "0", 10) || 0);
      return json(200, {
        queue: app.db.getCrossMarketSweepQueue(limit, staleMinutes),
        ebayApiConfigured: Boolean(app.db.getEbayCredentials()),
      });
    },
    { extension: true },
  );

  router.add("POST", "/api/compare/scan-all", async ({ app, url }) => {
    // Without an eBay key there is nothing to run: the answer only points to the extension sweep.
    if (!app.db.getEbayCredentials()) {
      return json(200, { ok: true, ...(await app.scheduler.scanAllCrossMarketItems(350)) });
    }
    const queueLength = app.db.getCrossMarketSweepQueue(100, 0).length;
    return jobReply(url, app.scheduler.startComparisonScan("manual"), { mode: "ebay_api", queueLength });
  });

  router.add("PATCH", "/api/compare/matches/:id", async ({ app, req }, { id }) => {
    const status = requiredEnum(await readJsonObject(req), "status", LISTING_STATUSES);
    const triage = app.scheduler.triageCrossMarketMatch(id, status);
    if (!triage) throw notFound("Comparison match not found");
    return json(200, triage);
  });

  router.add("POST", "/api/compare/:id/scan", async ({ app }, { id }) => {
    const result = await app.scheduler.scanCrossMarketItem(id);
    if (!result) throw missing();
    return json(200, { ok: true, ...result });
  });

  router.add(
    "POST",
    "/api/compare/:id/ingest",
    async (context, { id }) => {
      requireToken(context);
      const listings = mapEbayListings(rowList(await readJsonObject(context.req), "listings"));
      const result = await context.app.scheduler.ingestCrossMarketListings(id, listings, "extension");
      if (!result) throw missing();
      return json(200, { ok: true, ...result });
    },
    { extension: true },
  );

  router.add("GET", "/api/compare/:id", ({ app }, { id }) => {
    const detail = app.db.getCrossMarketComparison(id);
    if (!detail) throw missing();
    return json(200, detail);
  });

  router.add("PATCH", "/api/compare/:id", async ({ app, req }, { id }) => {
    const updated = patchComparison(app.db, id, parseComparisonPatch(await readJsonObject(req)));
    if (!updated) throw missing();
    return json(200, updated);
  });
}
