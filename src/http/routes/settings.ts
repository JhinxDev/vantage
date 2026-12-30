import { readJsonObject } from "../body.js";
import type { AppRouter } from "../context.js";
import { json } from "../respond.js";
import { parseSettings } from "../schemas.js";

export function settingsRoutes(router: AppRouter): void {
  router.add("GET", "/api/settings", ({ app }) => json(200, { settings: app.db.getSettings() }));

  router.add("PUT", "/api/settings", async ({ app, req }) => {
    const patch = parseSettings(await readJsonObject(req));
    return json(200, { settings: app.db.updateSettings(patch) });
  });

  router.add("POST", "/api/settings/token", ({ app }) => {
    const rotated = app.db.rotateApiToken();
    return json(200, { token: rotated.token, hint: rotated.hint, settings: app.db.getSettings() });
  });
}
