import { isValidDiscordWebhookUrl, sendDiscordTestAlert } from "../../collectors/discord.js";
import { readJsonObject } from "../body.js";
import { queryInput, queryLimit, type AppRouter } from "../context.js";
import { badRequest, HttpError } from "../errors.js";
import { json } from "../respond.js";
import { ALERT_STATUSES, optionalEnum, optionalNumber, optionalText, withoutNulls } from "../validate.js";

export function alertRoutes(router: AppRouter): void {
  router.add("GET", "/api/alerts", ({ app, url }) => {
    const query = queryInput(url);
    const alerts = app.db.listAlertLogs({
      limit: queryLimit(url, 100),
      status: optionalEnum(query, "status", ["all", ...ALERT_STATUSES] as const) ?? "all",
      itemId: optionalNumber(query, "itemId", { min: 1, max: Number.MAX_SAFE_INTEGER, integer: true }),
    });
    return json(200, { alerts });
  });

  router.add("POST", "/api/alerts/test", async ({ app, req }) => {
    const body = withoutNulls(await readJsonObject(req));
    const webhookUrl = optionalText(body, "webhookUrl", 500) || app.db.getDiscordWebhookUrl();
    if (!webhookUrl) throw badRequest("Save or enter a Discord webhook URL first");
    if (!isValidDiscordWebhookUrl(webhookUrl)) {
      throw badRequest("Webhook URL must start with https://discord.com/api/webhooks/...");
    }
    const sent = await sendDiscordTestAlert(webhookUrl, app.fetchImpl);
    if (!sent.ok) {
      throw new HttpError(502, "internal", sent.error ?? "Failed to deliver Discord test alert");
    }
    app.db.recordAlertLog({
      itemId: null,
      radarDealId: null,
      channel: "discord",
      title: "Discord Test Alert",
      effectivePrice: null,
      currency: app.db.getSettings().defaultCurrency,
      dealScore: null,
      triggerReason: "Manual webhook test",
      status: "sent",
      detail: `Delivered (HTTP ${sent.statusCode ?? 204})`,
    });
    return json(200, { ok: true });
  });
}
