import { readFile } from "node:fs/promises";
import { VANTAGE_REVISION, VANTAGE_VERSION } from "../../version.js";
import type { AppRouter } from "../context.js";
import { notFound } from "../errors.js";
import { buildOverview } from "../operations.js";
import { json } from "../respond.js";

export function systemRoutes(router: AppRouter): void {
  router.add(
    "GET",
    "/api/health",
    ({ app }) => {
      const dbOk = app.db.checkHealth();
      return json(dbOk ? 200 : 503, {
        status: dbOk ? "ok" : "error",
        name: "vantage",
        version: VANTAGE_VERSION,
        revision: VANTAGE_REVISION,
        uptimeSec: Math.round((Date.now() - app.startedAt) / 1000),
        dbOk,
        schedulerActive: app.scheduler.isActive(),
      });
    },
    { extension: true },
  );

  router.add("GET", "/api/overview", ({ app }) => json(200, buildOverview(app.db, app.scheduler)));

  router.add("GET", "/api/jobs", ({ app }) => json(200, { jobs: app.scheduler.listJobs() }));

  router.add("GET", "/api/extension/download", async ({ app }) => {
    const zip = await readFile(app.extensionZipPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      throw notFound("Extension package not built yet. Run npm run build:extension.");
    });
    return {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="vantage-extension.zip"',
        "cache-control": "no-store",
      },
      body: zip,
    };
  });
}
