import { readJsonObject } from "../body.js";
import { jobReply, queryInput, type AppRouter } from "../context.js";
import { notFound } from "../errors.js";
import { json } from "../respond.js";
import { parseNewRadarRule, parseRadarRulePatch } from "../schemas.js";
import { DEAL_STATUSES, optionalEnum, requiredEnum } from "../validate.js";

const missingRule = () => notFound("Radar rule not found");

export function radarRoutes(router: AppRouter): void {
  router.add("GET", "/api/radar/rules", ({ app }) => json(200, { rules: app.db.listRadarRules() }));

  router.add("POST", "/api/radar/rules", async ({ app, req }) => {
    const input = parseNewRadarRule(await readJsonObject(req));
    return json(201, { rule: app.db.createRadarRule(input) });
  });

  router.add("PATCH", "/api/radar/rules/:id", async ({ app, req }, { id }) => {
    const rule = app.db.patchRadarRule(id, parseRadarRulePatch(await readJsonObject(req)));
    if (!rule) throw missingRule();
    return json(200, { rule });
  });

  router.add("DELETE", "/api/radar/rules/:id", ({ app }, { id }) => {
    if (!app.db.deleteRadarRule(id)) throw missingRule();
    return json(200, { deleted: true });
  });

  router.add("GET", "/api/radar/deals", ({ app, url }) => {
    const status = optionalEnum(queryInput(url), "status", ["all", ...DEAL_STATUSES] as const) ?? "new";
    return json(200, { deals: app.db.listRadarDeals(status, 120) });
  });

  router.add("PATCH", "/api/radar/deals/:id", async ({ app, req }, { id }) => {
    const status = requiredEnum(await readJsonObject(req), "status", DEAL_STATUSES);
    const triage = app.scheduler.triageRadarDeal(id, status);
    if (!triage) throw notFound("Radar deal not found");
    return json(200, triage);
  });

  router.add("POST", "/api/radar/scan", ({ app, url }) => jobReply(url, app.scheduler.startRadarScan("manual")));
}
