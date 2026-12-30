import type { IncomingMessage } from "node:http";
import { badRequest, HttpError } from "./errors.js";

export const MAX_BODY_BYTES = 2 * 1024 * 1024;

function tooLarge(maxBytes: number): HttpError {
  return new HttpError(413, "too_large", `Request body is larger than ${maxBytes} bytes`);
}

/**
 * Throws the rest of a refused upload away. Closing at once would reset the connection
 * before the client had read the 413. Only so much, and only for so long.
 */
function discardRest(req: IncomingMessage, maxBytes: number): void {
  let left = maxBytes * 4;
  const cut = () => req.socket.destroy();
  const timer = setTimeout(cut, 2000);
  timer.unref();
  req.on("data", (chunk: Buffer) => {
    left -= chunk.length;
    if (left < 0) cut();
  });
  req.once("end", () => clearTimeout(timer));
  req.once("error", () => clearTimeout(timer));
  req.resume();
}

/**
 * Reads with events, not `for await`: leaving that loop early destroys the socket
 * before the 413 can be written.
 */
export function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const refuse = () => {
      discardRest(req, maxBytes);
      reject(tooLarge(maxBytes));
    };
    if (Number(req.headers["content-length"] ?? 0) > maxBytes) {
      refuse();
      return;
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const onData = (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.off("data", onData);
        chunks.length = 0;
        refuse();
        return;
      }
      chunks.push(chunk);
    };
    req.on("data", onData);
    req.once("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.once("error", reject);
    req.once("aborted", () => reject(badRequest("Request was cut off")));
  });
}

/** An empty body counts as `{}`. */
export async function readJson(req: IncomingMessage): Promise<unknown> {
  const raw = (await readBody(req)).trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw badRequest("Request body is not valid JSON");
  }
}

export async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const parsed = await readJson(req);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw badRequest("Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}
