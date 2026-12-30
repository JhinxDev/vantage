import {
  fetchKeepaChartPng,
  normalizeChartTheme,
  normalizeKeepaRange,
} from "../../collectors/keepa.js";
import { queryInput, requireTokenFromExtension, type AppRouter } from "../context.js";
import { readJsonObject } from "../body.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { json } from "../respond.js";
import { parseItemPatch, parseNewItem, toDbItemPatch } from "../schemas.js";
import { BUCKETS, optionalEnum, optionalText, STATUSES, TIERS } from "../validate.js";

const missing = () => notFound("Item not found");

export function itemRoutes(router: AppRouter): void {
  router.add("GET", "/api/items", ({ app, url }) => {
    const query = queryInput(url);
    const include = optionalEnum(query, "include", ["trend"] as const);
    const items = app.db.listItems({
      bucket: optionalEnum(query, "bucket", ["all", ...BUCKETS] as const) ?? "all",
      status: optionalEnum(query, "status", ["all", ...STATUSES] as const) ?? "active",
      tier: optionalEnum(query, "tier", ["all", ...TIERS] as const) ?? "all",
      search: optionalText(query, "q", 200) ?? "",
      includeTrend: include === "trend",
    });
    return json(200, { items });
  });

  router.add(
    "POST",
    "/api/items",
    async (context) => {
      requireTokenFromExtension(context, "Invalid or missing Vantage API token");
      const input = parseNewItem(await readJsonObject(context.req));
      const tracked = await context.app.scheduler.trackUrl(input);
      return json(tracked.created ? 201 : 200, { item: tracked.item });
    },
    { extension: true },
  );

  router.add("GET", "/api/items/:id", ({ app }, { id }) => {
    const detail = app.db.getItemDetail(id);
    if (!detail) throw missing();
    return json(200, detail);
  });

  router.add("PATCH", "/api/items/:id", async ({ app, req }, { id }) => {
    const patch = parseItemPatch(await readJsonObject(req));
    const item = app.db.patchItem(id, toDbItemPatch(patch));
    if (!item) throw missing();
    return json(200, { item });
  });

  router.add("DELETE", "/api/items/:id", ({ app }, { id }) => {
    if (!app.db.deleteItem(id)) throw missing();
    return json(200, { deleted: true });
  });

  router.add("POST", "/api/items/:id/refresh", async ({ app }, { id }) => {
    const refreshed = await app.scheduler.refreshSingleItem(id);
    if (refreshed.status === "not_found") throw missing();
    return json(200, refreshed);
  });

  router.add("GET", "/api/items/:id/history-chart", async ({ app, url }, { id }) => {
    const item = app.db.getItemById(id);
    if (!item) throw missing();
    if (item.marketplace !== "amazon") {
      throw badRequest("Full-lifetime price graphs are only available for Amazon items");
    }
    const chart = await fetchKeepaChartPng(
      item.externalId,
      item.region,
      normalizeKeepaRange(url.searchParams.get("range")),
      normalizeChartTheme(url.searchParams.get("theme")),
      app.fetchImpl,
    );
    if (!chart.ok) throw new HttpError(502, "internal", chart.error);
    return {
      status: 200,
      headers: { "content-type": chart.contentType, "cache-control": "public, max-age=1200" },
      body: chart.body,
    };
  });
}
