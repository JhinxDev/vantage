import { createHash } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { badRequest, forbidden } from "./errors.js";

export function applySecurityHeaders(res: ServerResponse): void {
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("referrer-policy", "same-origin");
  res.setHeader("x-frame-options", "SAMEORIGIN");
}

/** The hashes let the inline theme script of the built index.html run. */
export function contentSecurityPolicy(html: string): string {
  const hashes: string[] = [];
  // The browser hashes the script after turning CRLF into LF.
  const text = html.replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "");
  for (const match of text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(match[1]) || !match[2]) continue;
    hashes.push(`'sha256-${createHash("sha256").update(match[2], "utf8").digest("base64")}'`);
  }
  return [
    "default-src 'self'",
    "img-src 'self' data: https: http:",
    "style-src 'self' 'unsafe-inline'",
    ["script-src 'self'", ...hashes].join(" "),
    "connect-src 'self'",
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export function extensionOrigin(req: IncomingMessage): string | null {
  const origin = req.headers.origin;
  return origin && /^(?:chrome|moz)-extension:\/\//.test(origin) ? origin : null;
}

export function applyExtensionCors(req: IncomingMessage, res: ServerResponse): void {
  const origin = extensionOrigin(req);
  if (!origin) return;
  res.setHeader("access-control-allow-origin", origin);
  res.setHeader("access-control-allow-methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
  res.setHeader("access-control-allow-headers", "authorization, content-type, x-vantage-extension");
  res.setHeader("vary", "Origin");
}

export function bearerToken(req: IncomingMessage): string | null {
  const match = req.headers.authorization?.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

/** Version the extension reports. Anything that is not a short version string counts as none. */
export function extensionVersion(req: IncomingMessage): string | null {
  const raw = req.headers["x-vantage-extension"];
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  return value.length <= 32 && /^\d{1,5}(\.\d{1,5}){0,3}([-+][0-9A-Za-z.]+)?$/.test(value) ? value : null;
}

function originMatchesHost(origin: string, req: IncomingMessage): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  const defaultPort = url.protocol === "https:" ? ":443" : ":80";
  const forwarded = String(req.headers["x-forwarded-host"] ?? "").split(",");
  return [req.headers.host ?? "", ...forwarded].some((raw) => {
    let host = raw.trim().toLowerCase();
    if (host.endsWith(defaultPort)) host = host.slice(0, -defaultPort.length);
    return host === url.host;
  });
}

/**
 * The server has no login, so a page on another site must not be able to write to it
 * through a visitor's browser. Command line clients send neither header and pass.
 */
export function assertSameSiteWrite(req: IncomingMessage): void {
  const fetchSite = req.headers["sec-fetch-site"];
  const origin = req.headers.origin;
  const allowed =
    fetchSite !== undefined
      ? fetchSite === "same-origin" || fetchSite === "none"
      : origin === undefined || originMatchesHost(origin, req);
  if (!allowed) throw forbidden("Writes from another website are not allowed");
}

export function assertJsonFromBrowser(req: IncomingMessage): void {
  const fromBrowser = req.headers.origin !== undefined || req.headers["sec-fetch-site"] !== undefined;
  const hasBody =
    Number(req.headers["content-length"] ?? 0) > 0 || req.headers["transfer-encoding"] !== undefined;
  if (!fromBrowser || !hasBody) return;
  const type = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw badRequest("content-type must be application/json");
}
