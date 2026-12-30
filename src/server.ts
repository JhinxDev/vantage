import { existsSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchLike } from "./collectors/amazon.js";
import type { VantageDatabase } from "./db.js";
import { hasValidToken, type AppContext, type RequestContext } from "./http/context.js";
import { badRequest, forbidden, HttpError, INTERNAL_ERROR_MESSAGE, notFound } from "./http/errors.js";
import { empty, json, send, type Reply } from "./http/respond.js";
import { Router, type Route } from "./http/router.js";
import { alertRoutes } from "./http/routes/alerts.js";
import { compareRoutes } from "./http/routes/compare.js";
import { huntRoutes } from "./http/routes/hunts.js";
import { itemRoutes } from "./http/routes/items.js";
import { mcpRoutes } from "./http/routes/mcp.js";
import { radarRoutes } from "./http/routes/radar.js";
import { settingsRoutes } from "./http/routes/settings.js";
import { createStaticSite } from "./http/routes/static.js";
import { syncRoutes } from "./http/routes/sync.js";
import { systemRoutes } from "./http/routes/system.js";
import {
  applyExtensionCors,
  applySecurityHeaders,
  assertJsonFromBrowser,
  assertSameSiteWrite,
  extensionOrigin,
} from "./http/security.js";
import { createLocalMcpBackend } from "./mcp.js";
import type { VantageScheduler } from "./scheduler.js";
import type { VantageConfig } from "./types.js";

export interface VantageServerOptions {
  config: VantageConfig;
  db: VantageDatabase;
  scheduler: VantageScheduler;
  fetchImpl?: FetchLike;
  webDistDir?: string;
  extensionZipPath?: string;
}

function resolveProjectRoot(): string {
  let dir = resolve(fileURLToPath(import.meta.url), "..");
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = resolve(dir, "..");
    if (parent === dir) break;
    dir = parent;
  }
  return process.cwd();
}

/** The Host header is not used here: a malformed one must not break parsing. */
function requestUrl(raw = "/"): URL {
  try {
    return new URL(raw.startsWith("/") ? `http://vantage.invalid${raw}` : raw);
  } catch {
    throw badRequest("The address is not valid");
  }
}

function guard(context: RequestContext, route: Route<RequestContext>, write: boolean): void {
  const fromExtension = extensionOrigin(context.req) !== null;
  if (!fromExtension && !write) return;
  // Extension routes check their own token. A valid token opens every other route.
  if (!(fromExtension && route.extension) && !hasValidToken(context)) {
    if (fromExtension) throw forbidden("Browser extensions may not use this route");
    assertSameSiteWrite(context.req);
  }
  if (write) assertJsonFromBrowser(context.req);
}

function errorReply(req: IncomingMessage, error: unknown): Reply {
  if (error instanceof HttpError) {
    return json(error.status, { error: error.message, code: error.code }, error.headers);
  }
  console.error(`Request failed: ${req.method} ${req.url?.split("?")[0]}`, error);
  return json(500, { error: INTERNAL_ERROR_MESSAGE, code: "internal" });
}

export function createVantageServer(options: VantageServerOptions): Server {
  const { config, db, scheduler } = options;
  const rootDir = resolveProjectRoot();
  const app: AppContext = {
    config,
    db,
    scheduler,
    fetchImpl: options.fetchImpl ?? fetch,
    extensionZipPath: resolve(
      options.extensionZipPath ?? resolve(rootDir, "dist", "extension", "vantage-extension.zip"),
    ),
    startedAt: Date.now(),
    mcp: createLocalMcpBackend(db, scheduler),
  };
  const serveStatic = createStaticSite(resolve(options.webDistDir ?? resolve(rootDir, "dist", "web")));

  const router = new Router<RequestContext>();
  for (const register of [
    systemRoutes,
    itemRoutes,
    syncRoutes,
    radarRoutes,
    huntRoutes,
    compareRoutes,
    alertRoutes,
    settingsRoutes,
    mcpRoutes,
  ]) {
    register(router);
  }

  async function answer(req: IncomingMessage): Promise<Reply> {
    const method = (req.method ?? "GET").toUpperCase();
    if (method === "OPTIONS") return empty(204);
    const url = requestUrl(req.url);
    const read = method === "GET" || method === "HEAD";
    const match = router.match(method, url.pathname);

    if (match.kind === "found") {
      const context: RequestContext = { app, req, url };
      guard(context, match.route, !read);
      return match.route.handler(context, match.params);
    }
    if (match.kind === "method_not_allowed") {
      throw new HttpError(405, "bad_request", `${method} is not allowed here`, {
        allow: match.allow.join(", "),
      });
    }
    if (url.pathname.startsWith("/api/")) throw notFound("API route not found");
    if (!read) {
      throw new HttpError(405, "bad_request", `${method} is not allowed here`, { allow: "GET, HEAD" });
    }
    return serveStatic(req, url.pathname);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    applySecurityHeaders(res);
    applyExtensionCors(req, res);
    let reply: Reply;
    try {
      reply = await answer(req);
    } catch (error) {
      reply = errorReply(req, error);
    }
    await send(req, res, reply);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error("Could not send a response:", error);
      res.destroy();
    });
  });
  // Longer than the 60 s a reverse proxy usually keeps an idle connection.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 120_000;
  return server;
}
