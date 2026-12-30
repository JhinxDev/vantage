import { handleMcpRequest, type JsonRpcRequest } from "../../mcp.js";
import { readBody } from "../body.js";
import { hasValidToken, type AppRouter, type RequestContext } from "../context.js";
import { HttpError, unauthorized } from "../errors.js";
import { empty, json } from "../respond.js";

function authorize(context: RequestContext): void {
  if (process.env.VANTAGE_MCP_REQUIRE_AUTH === "true" && !hasValidToken(context)) {
    throw unauthorized("Invalid or missing Bearer API token");
  }
}

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", id: null, error: { code, message } });

export function mcpRoutes(router: AppRouter): void {
  router.add("DELETE", "/mcp", (context) => {
    authorize(context);
    return empty(204);
  });

  router.add("GET", "/mcp", (context) => {
    authorize(context);
    throw new HttpError(405, "bad_request", "Use POST /mcp with JSON-RPC 2.0 payloads for Streamable HTTP MCP.", {
      allow: "POST, DELETE",
    });
  });

  router.add("POST", "/mcp", async (context) => {
    authorize(context);
    const raw = await readBody(context.req);
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return json(400, rpcError(-32700, "Parse error"));
    }

    const answer = async (entry: unknown) =>
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? handleMcpRequest(context.app.mcp, entry as JsonRpcRequest)
        : rpcError(-32600, "Invalid request");

    if (Array.isArray(payload) && payload.length > 0) {
      const replies: unknown[] = [];
      for (const entry of payload) {
        const reply = await answer(entry);
        if (reply !== null) replies.push(reply);
      }
      return replies.length > 0 ? json(200, replies) : empty(202);
    }

    const reply = await answer(payload);
    return reply === null ? empty(202) : json(200, reply);
  });
}
