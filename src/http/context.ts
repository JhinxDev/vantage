import type { IncomingMessage } from "node:http";
import type { FetchLike } from "../collectors/amazon.js";
import type { VantageDatabase } from "../db.js";
import type { VantageMcpBackend } from "../mcp.js";
import type { VantageScheduler } from "../scheduler.js";
import type { VantageConfig } from "../types.js";
import { badRequest, unauthorized } from "./errors.js";
import type { JobStart } from "../scheduler/jobs.js";
import { finishedStart } from "./operations.js";
import { json, type Reply } from "./respond.js";
import type { Router } from "./router.js";
import { bearerToken, extensionOrigin, extensionVersion } from "./security.js";
import type { Input } from "./validate.js";

export interface AppContext {
  config: VantageConfig;
  db: VantageDatabase;
  scheduler: VantageScheduler;
  fetchImpl: FetchLike;
  extensionZipPath: string;
  startedAt: number;
  mcp: VantageMcpBackend;
}

export interface RequestContext {
  app: AppContext;
  req: IncomingMessage;
  url: URL;
}

export type AppRouter = Router<RequestContext>;

export const TOKEN_MESSAGE = "Invalid or missing API token. Create one in Settings, Browser extension.";

export function hasValidToken({ app, req }: RequestContext): boolean {
  const token = bearerToken(req);
  return token !== null && app.db.verifyApiToken(token);
}

function noteExtension({ app, req }: RequestContext): void {
  app.db.noteExtensionSeen(extensionVersion(req));
}

/** For the routes only the extension uses: no valid token, no entry. */
export function requireToken(context: RequestContext, message = TOKEN_MESSAGE): void {
  if (!hasValidToken(context)) throw unauthorized(message);
  noteExtension(context);
}

/**
 * For routes the dashboard shares with the extension: only an extension origin needs the token.
 * A browser may leave the origin off a GET, so a tokened call with the extension header counts too.
 */
export function requireTokenFromExtension(context: RequestContext, message?: string): void {
  if (extensionOrigin(context.req)) requireToken(context, message);
  else if (context.req.headers["x-vantage-extension"] !== undefined && hasValidToken(context)) {
    noteExtension(context);
  }
}

/** The query string as an input object. Empty values count as absent. */
export function queryInput(url: URL): Input {
  return Object.fromEntries([...url.searchParams].filter(([, value]) => value !== ""));
}

export function queryLimit(url: URL, fallback: number, max = 200): number {
  const raw = url.searchParams.get("limit");
  if (!raw) return fallback;
  const limit = Number(raw);
  if (!Number.isInteger(limit) || limit < 1 || limit > max) {
    throw badRequest(`limit must be a whole number from 1 to ${max}`);
  }
  return limit;
}

export function wantsWait(url: URL): boolean {
  const wait = url.searchParams.get("wait");
  return wait === "1" || wait === "true";
}

/** 202 at once, or with `?wait=1` the finished job. */
export async function jobReply(url: URL, start: JobStart, extra: object = {}): Promise<Reply> {
  if (!wantsWait(url)) {
    return json(202, { ok: true, ...extra, job: start.job, alreadyRunning: start.alreadyRunning });
  }
  return json(200, await finishedStart(start));
}
