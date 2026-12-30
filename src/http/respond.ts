import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const COMPRESS_FROM_BYTES = 1024;

export interface Reply {
  status: number;
  headers: OutgoingHttpHeaders;
  body: Buffer | null;
  /** Compress on the way out when the client accepts it. Static files arrive already compressed. */
  compress?: boolean;
}

export function json(status: number, data: unknown, headers: OutgoingHttpHeaders = {}): Reply {
  return {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...headers,
    },
    body: Buffer.from(JSON.stringify(data)),
    compress: true,
  };
}

export function empty(status: number, headers: OutgoingHttpHeaders = {}): Reply {
  return { status, headers: { "cache-control": "no-store", ...headers }, body: null };
}

export type ContentEncoding = "br" | "gzip";

/** Picks the best encoding the client accepts. Brotli wins a tie. */
export function pickEncoding(header: string | string[] | undefined): ContentEncoding | null {
  const weights = new Map<string, number>();
  for (const part of String(header ?? "").split(",")) {
    const [name, ...params] = part.trim().toLowerCase().split(";");
    if (!name) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
    const weight = q ? Number.parseFloat(q.slice(2)) : 1;
    weights.set(name, Number.isFinite(weight) ? weight : 0);
  }
  const br = weights.get("br") ?? weights.get("*") ?? 0;
  const gz = weights.get("gzip") ?? weights.get("*") ?? 0;
  if (br > 0 && br >= gz) return "br";
  return gz > 0 ? "gzip" : null;
}

export async function send(req: IncomingMessage, res: ServerResponse, reply: Reply): Promise<void> {
  let body = reply.body;
  const headers: OutgoingHttpHeaders = { ...reply.headers };

  if (body && reply.compress && body.length > COMPRESS_FROM_BYTES) {
    const before = res.getHeader("vary");
    headers.vary = before ? `${String(before)}, accept-encoding` : "accept-encoding";
    const encoding = pickEncoding(req.headers["accept-encoding"]);
    if (encoding === "br") {
      body = await brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
      headers["content-encoding"] = "br";
    } else if (encoding === "gzip") {
      body = await gzipAsync(body);
      headers["content-encoding"] = "gzip";
    }
  }

  if (reply.status !== 204 && reply.status !== 304) {
    headers["content-length"] = body ? body.length : 0;
  }
  if (res.destroyed) return;
  res.writeHead(reply.status, headers);
  // Node drops the body of a HEAD answer by itself.
  res.end(body ?? undefined);
}
