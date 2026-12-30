import { readJsonObject } from "../body.js";
import { requireToken, type AppRouter } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import { mapEbayListings, rowList } from "../listings.js";
import { createHunt, huntDetail, huntLinks, listHunts } from "../operations.js";
import { json } from "../respond.js";
import { parseHuntPatch, parseNewHunt } from "../schemas.js";
import { LISTING_STATUSES, requiredEnum, type Input } from "../validate.js";

const missing = () => notFound("eBay Hunt not found");

/** Scraped from the search page, so a long query is cut and not refused. */
function searchQuery(body: Input): string {
  const value = body.query ?? "";
  if (typeof value !== "string") throw badRequest("query must be text");
  return value.trim().slice(0, 200);
}

export function huntRoutes(router: AppRouter): void {
  router.add("GET", "/api/hunts/ebay", ({ app }) => json(200, listHunts(app.db)));

  router.add("POST", "/api/hunts/ebay", async ({ app, req }) => {
    const input = parseNewHunt(await readJsonObject(req));
    return json(201, await createHunt(app.db, app.scheduler, input));
  });

  router.add(
    "POST",
    "/api/hunts/ebay/ingest-by-query",
    async (context) => {
      requireToken(context);
      const { db, scheduler } = context.app;
      const body = await readJsonObject(context.req);
      const query = searchQuery(body);
      const listings = mapEbayListings(rowList(body, "listings"));
      if (!query && listings.length === 0) throw badRequest("Search query or listings required");

      const hunts = db.listEbayHunts();
      const wanted = query.toLowerCase();
      const target =
        hunts.find((h) => h.query.toLowerCase() === wanted) ??
        hunts.find((h) => wanted && wanted.includes(h.query.toLowerCase())) ??
        db.createEbayHunt({
          name: query || "eBay Canada Search",
          query: query || "eBay Canada Search",
          canadaOnly: true,
        });
      const result = await scheduler.ingestEbayHuntListings(target.id, listings, "extension");
      return json(200, { ok: true, ...result });
    },
    { extension: true },
  );

  router.add("PATCH", "/api/hunts/ebay/listings/:id", async ({ app, req }, { id }) => {
    const status = requiredEnum(await readJsonObject(req), "status", LISTING_STATUSES);
    const triage = app.scheduler.triageEbayHuntListing(id, status);
    if (!triage) throw notFound("Hunt listing not found");
    return json(200, triage);
  });

  router.add("POST", "/api/hunts/ebay/:id/research", async ({ app }, { id }) => {
    const research = await app.scheduler.researchEbayHunt(id);
    if (!research) throw missing();
    return json(200, { ok: true, ...research });
  });

  router.add(
    "POST",
    "/api/hunts/ebay/:id/ingest",
    async (context, { id }) => {
      requireToken(context);
      const listings = mapEbayListings(rowList(await readJsonObject(context.req), "listings"));
      const result = await context.app.scheduler.ingestEbayHuntListings(id, listings, "extension");
      if (!result) throw missing();
      return json(200, { ok: true, ...result });
    },
    { extension: true },
  );

  router.add("GET", "/api/hunts/ebay/:id", ({ app }, { id }) => {
    const detail = huntDetail(app.db, id);
    if (!detail) throw missing();
    return json(200, detail);
  });

  router.add("PATCH", "/api/hunts/ebay/:id", async ({ app, req }, { id }) => {
    const hunt = app.db.patchEbayHunt(id, parseHuntPatch(await readJsonObject(req)));
    if (!hunt) throw missing();
    return json(200, { hunt, ...huntLinks(hunt) });
  });

  router.add("DELETE", "/api/hunts/ebay/:id", ({ app }, { id }) => {
    if (!app.db.deleteEbayHunt(id)) throw missing();
    return json(200, { deleted: true });
  });
}
