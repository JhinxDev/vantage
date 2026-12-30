import { createHash } from "node:crypto";
import { readdir, readFile, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, gzip } from "node:zlib";
import { badRequest, notFound } from "../errors.js";
import { pickEncoding, type Reply } from "../respond.js";
import { contentSecurityPolicy } from "../security.js";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".zip": "application/zip",
};

const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".map", ".webmanifest", ".txt", ".svg", ".ico"]);

/** Vite puts a content hash into the names under assets/. */
const HASHED_ASSET = /^assets\/(?:[^/]+\/)*[^/]*-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/;

interface Asset {
  type: string;
  cacheControl: string;
  hash: string;
  compressible: boolean;
  plain: Buffer;
  br: Buffer | null;
  gzip: Buffer | null;
}

interface Site {
  signature: string;
  files: Map<string, Asset>;
  csp: string;
}

async function loadAsset(path: string, key: string): Promise<Asset> {
  const plain = await readFile(path);
  const extension = extname(key).toLowerCase();
  const compressible = COMPRESSIBLE.has(extension);
  const [br, gz] = compressible
    ? await Promise.all([brotli(plain), gzipAsync(plain, { level: 9 })])
    : [null, null];
  return {
    type: MIME_TYPES[extension] ?? "application/octet-stream",
    cacheControl:
      extension === ".html"
        ? "no-cache"
        : HASHED_ASSET.test(key)
          ? "public, max-age=31536000, immutable"
          : "public, max-age=3600",
    hash: createHash("sha256").update(plain).digest("base64url").slice(0, 27),
    compressible,
    plain,
    br: br && br.length < plain.length ? br : null,
    gzip: gz && gz.length < plain.length ? gz : null,
  };
}

/** Links are skipped, so nothing outside the folder can get in. */
async function listFiles(dir: string, prefix = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const key = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...(await listFiles(dir, key)));
    else if (entry.isFile()) found.push(key);
  }
  return found;
}

async function loadSite(dir: string, signature: string): Promise<Site> {
  const files = new Map<string, Asset>();
  await Promise.all(
    (await listFiles(dir)).map(async (key) => files.set(key, await loadAsset(join(dir, key), key))),
  );
  return { signature, files, csp: contentSecurityPolicy(files.get("index.html")?.plain.toString("utf8") ?? "") };
}

function matchesEtag(header: string | undefined, etag: string): boolean {
  return String(header ?? "")
    .split(",")
    .map((tag) => tag.trim().replace(/^W\//, ""))
    .some((tag) => tag === etag || tag === "*");
}

/** The request path as a file key, or null when it tries to leave the web folder. */
function fileKey(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw badRequest("The address is not valid");
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const segments = decoded.split("/").filter(Boolean);
  return segments.some((s) => s === "." || s === "..") ? null : segments.join("/");
}

function assetReply(req: IncomingMessage, site: Site, asset: Asset): Reply {
  const accepted = pickEncoding(req.headers["accept-encoding"]);
  const encoding = accepted === "br" && asset.br ? "br" : accepted && asset.gzip ? "gzip" : null;
  const body = encoding === "br" ? asset.br! : encoding === "gzip" ? asset.gzip! : asset.plain;
  // Each encoding is its own representation and needs its own strong tag.
  const etag = `"${asset.hash}${encoding ? `-${encoding}` : ""}"`;
  const headers: Reply["headers"] = { etag, "cache-control": asset.cacheControl };
  if (asset.compressible) headers.vary = "accept-encoding";
  if (asset.type.startsWith("text/html")) headers["content-security-policy"] = site.csp;

  if (matchesEtag(req.headers["if-none-match"], etag)) return { status: 304, headers, body: null };

  headers["content-type"] = asset.type;
  if (encoding) headers["content-encoding"] = encoding;
  return { status: 200, headers, body };
}

/**
 * Serves the built web app from memory. The files are read on first use and again
 * whenever index.html changes, so a rebuild during development shows up.
 */
export function createStaticSite(dir: string) {
  let site: Site | null = null;
  let loading: Promise<Site> | null = null;

  async function current(): Promise<Site | null> {
    const index = await stat(join(dir, "index.html")).catch(() => null);
    // A rebuild removes index.html for a moment. Keep serving what is loaded.
    if (!index) return site;
    const signature = `${index.mtimeMs}:${index.size}`;
    if (site?.signature === signature) return site;
    loading ??= loadSite(dir, signature).finally(() => {
      loading = null;
    });
    try {
      site = await loading;
    } catch (error) {
      if (!site) throw error;
    }
    return site;
  }

  return async function serve(req: IncomingMessage, pathname: string): Promise<Reply> {
    const loaded = await current();
    const key = fileKey(pathname);
    if (key === null) throw notFound("Not found");

    const asset = loaded?.files.get(key || "index.html");
    if (loaded && asset) return assetReply(req, loaded, asset);
    // Real addresses of the app, such as /items/12, have no file extension.
    if (extname(key)) throw notFound("Not found");

    const index = loaded?.files.get("index.html");
    if (loaded && index) return assetReply(req, loaded, index);
    return {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" },
      body: Buffer.from("Vantage API is running. Build web assets with `npm run build:web`."),
    };
  };
}
