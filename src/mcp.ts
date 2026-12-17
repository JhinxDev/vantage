import { createInterface } from "node:readline";
import type { FetchLike } from "./collectors/amazon.js";
import type { VantageDatabase } from "./db.js";
import type { VantageScheduler } from "./scheduler.js";
import { parsePriceText } from "./scoring.js";
import type {
  ItemBucket,
  ItemStatus,
  SensitivityPreset,
} from "./types.js";
import { VANTAGE_VERSION } from "./version.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface VantageMcpBackend {
  getOverview(): Promise<unknown> | unknown;
  listItems(filters: {
    bucket?: ItemBucket | "all";
    status?: ItemStatus | "all";
    tier?: "all" | "steal" | "strong" | "watch" | "mediocre" | "unknown";
    search?: string;
  }): Promise<unknown> | unknown;
  getItem(id: number): Promise<unknown | null> | unknown | null;
  trackUrl(input: {
    url: string;
    bucket?: ItemBucket;
    targetPrice?: number | string | null;
  }): Promise<unknown>;
  updateItem(
    id: number,
    patch: {
      targetPrice?: number | null;
      sensitivity?: SensitivityPreset | null;
      bucket?: ItemBucket;
      status?: ItemStatus;
      snoozeDays?: number | null;
      dismissDeal?: boolean;
    },
  ): Promise<unknown | null> | unknown | null;
  refreshItem(id: number): Promise<unknown>;
  refreshAll(): Promise<unknown>;
  listRadarRules(): Promise<unknown> | unknown;
  createRadarRule(input: {
    name: string;
    keywords: string[];
    excludeKeywords?: string[];
    maxPrice?: number | null;
    minRfdScore?: number | null;
    minDropPct?: number | null;
    sources?: Array<"rfd" | "camel" | "ebay">;
    notifyDiscord?: boolean;
    enabled?: boolean;
  }): Promise<unknown> | unknown;
  scanRadar(): Promise<unknown>;
  listRadarDeals(status: "new" | "tracked" | "dismissed" | "all"): Promise<unknown> | unknown;
  triageRadarDeal(id: number, status: "new" | "tracked" | "dismissed"): Promise<unknown | null> | unknown | null;
  listAlerts(status: "all" | "sent" | "suppressed" | "failed", limit?: number): Promise<unknown> | unknown;
  listSyncEvents(limit?: number): Promise<unknown> | unknown;
}

export const VANTAGE_MCP_TOOLS = [
  {
    name: "vantage_overview",
    description:
      "Get high-level Vantage dashboard metrics: active item counts by bucket, active steals, cart totals vs 90-day baseline, last sync time, and recent alert count.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "vantage_list_items",
    description:
      "List tracked Amazon and eBay items with optional bucket, status, deal tier, and keyword search filters.",
    inputSchema: {
      type: "object",
      properties: {
        bucket: {
          type: "string",
          enum: ["all", "amazon_cart", "amazon_saved", "ebay_watchlist", "manual"],
        },
        status: { type: "string", enum: ["all", "active", "purchased", "archived"] },
        tier: { type: "string", enum: ["all", "steal", "strong", "watch", "mediocre", "unknown"] },
        search: { type: "string" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "vantage_get_item",
    description: "Fetch full details, price history snapshots, and Discord alert logs for a single tracked item ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "vantage_track_url",
    description: "Add an Amazon or eBay product URL to Vantage, run initial live/baseline checks, and return the item.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string" },
        bucket: {
          type: "string",
          enum: ["amazon_cart", "amazon_saved", "ebay_watchlist", "manual"],
        },
        targetPrice: { type: ["number", "string", "null"] },
      },
      required: ["url"],
      additionalProperties: false,
    },
  },
  {
    name: "vantage_update_item",
    description:
      "Update a tracked item's custom target price, alert sensitivity preset, bucket, status, 7-day snooze, or dismiss current steal state.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number" },
        targetPrice: { type: ["number", "null"] },
        sensitivity: { type: ["string", "null"], enum: ["strict", "strong", "target_only", "muted", null] },
        bucket: { type: "string", enum: ["amazon_cart", "amazon_saved", "ebay_watchlist", "manual"] },
        status: { type: "string", enum: ["active", "purchased", "archived"] },
        snoozeDays: { type: ["number", "null"] },
        dismissDeal: { type: "boolean" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "vantage_refresh_item",
    description: "Trigger an immediate polite live price and stock check for a single tracked item ID.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number" },
      },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "vantage_refresh_all",
    description: "Run a polite jittered price refresh cycle across all active tracked items.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "vantage_list_radar_rules",
    description: "List all configured Deal Radar keyword monitoring rules.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "vantage_create_radar_rule",
    description: "Create a new Keyword Deal Radar rule across RedFlagDeals, CamelCamelCamel Top Drops, and eBay.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        keywords: { type: "array", items: { type: "string" } },
        excludeKeywords: { type: "array", items: { type: "string" } },
        maxPrice: { type: ["number", "null"] },
        minRfdScore: { type: ["number", "null"] },
        minDropPct: { type: ["number", "null"] },
        sources: { type: "array", items: { type: "string", enum: ["rfd", "camel", "ebay"] } },
        notifyDiscord: { type: "boolean" },
        enabled: { type: "boolean" },
      },
      required: ["name", "keywords"],
      additionalProperties: false,
    },
  },
  {
    name: "vantage_scan_radar",
    description: "Scan configured Deal Radar feeds immediately against all active keyword rules.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "vantage_list_radar_deals",
    description: "List discovered Deal Radar candidates filtered by triage status (new, tracked, dismissed, or all).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["new", "tracked", "dismissed", "all"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: "vantage_triage_radar_deal",
    description: "Promote a Deal Radar candidate into Cart & Watchlist tracking (tracked) or dismiss it.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "number" },
        status: { type: "string", enum: ["tracked", "dismissed", "new"] },
      },
      required: ["id", "status"],
      additionalProperties: false,
    },
  },
  {
    name: "vantage_list_alerts",
    description: "List Discord alert delivery history filtered by status (all, sent, suppressed, or failed).",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["all", "sent", "suppressed", "failed"] },
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
  },
  {
    name: "vantage_list_sync_events",
    description: "List recent browser extension syncs, scheduler refreshes, and Deal Radar scan logs.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number" },
      },
      additionalProperties: false,
    },
  },
] as const;

export function createLocalMcpBackend(
  db: VantageDatabase,
  scheduler: VantageScheduler,
): VantageMcpBackend {
  return {
    getOverview: () => db.getOverview(),
    listItems: (filters) => ({ items: db.listItems(filters) }),
    getItem: (id) => {
      const item = db.getItemById(id);
      if (!item) return null;
      return {
        item,
        snapshots: db.listSnapshots(id, 240),
        alerts: db.listAlertLogs(50, "all").filter((a) => a.itemId === id),
      };
    },
    trackUrl: (input) => scheduler.trackUrl(input),
    updateItem: (id, patch) => {
      const dbPatch: Parameters<VantageDatabase["patchItem"]>[1] = {};
      if (patch.targetPrice !== undefined) dbPatch.targetPrice = patch.targetPrice;
      if (patch.sensitivity !== undefined) dbPatch.sensitivity = patch.sensitivity;
      if (patch.bucket !== undefined) dbPatch.bucket = patch.bucket;
      if (patch.status !== undefined) dbPatch.status = patch.status;
      if (patch.snoozeDays !== undefined) {
        dbPatch.snoozedUntil =
          typeof patch.snoozeDays === "number" && patch.snoozeDays > 0
            ? new Date(Date.now() + patch.snoozeDays * 86400_000).toISOString()
            : null;
      }
      if (patch.dismissDeal === true) {
        dbPatch.dismissedDealAt = new Date().toISOString();
      } else if (patch.dismissDeal === false) {
        dbPatch.dismissedDealAt = null;
      }
      const item = db.patchItem(id, dbPatch);
      return item ? { item } : null;
    },
    refreshItem: (id) => scheduler.refreshSingleItem(id),
    refreshAll: () => scheduler.runPriceRefreshCycle(250),
    listRadarRules: () => ({ rules: db.listRadarRules() }),
    createRadarRule: (input) => ({ rule: db.createRadarRule(input) }),
    scanRadar: () => scheduler.runRadarScan(),
    listRadarDeals: (status) => ({ deals: db.listRadarDeals(status, 120) }),
    triageRadarDeal: (id, status) => scheduler.triageRadarDeal(id, status),
    listAlerts: (status, limit = 100) => ({
      alerts: db.listAlertLogs(Math.max(1, Math.min(250, limit)), status),
    }),
    listSyncEvents: (limit = 40) => ({
      events: db.listSyncEvents(Math.max(1, Math.min(200, limit))),
    }),
  };
}

export function createRemoteMcpBackend(
  baseUrl: string,
  apiToken?: string,
  fetchImpl: FetchLike = fetch,
): VantageMcpBackend {
  const origin = baseUrl.replace(/\/+$/, "");

  async function requestJson(path: string, init?: RequestInit): Promise<unknown> {
    const headers: Record<string, string> = {
      accept: "application/json",
    };
    if (init?.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (apiToken?.trim()) {
      headers.authorization = `Bearer ${apiToken.trim()}`;
    }
    const res = await fetchImpl(`${origin}${path}`, {
      ...init,
      headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(25000),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { raw: text };
    }
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      const errMsg =
        body && typeof body === "object" && "error" in body
          ? String((body as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new Error(errMsg);
    }
    return body;
  }

  return {
    getOverview: () => requestJson("/api/overview"),
    listItems: (filters) => {
      const qs = new URLSearchParams();
      if (filters.bucket) qs.set("bucket", filters.bucket);
      if (filters.status) qs.set("status", filters.status);
      if (filters.tier) qs.set("tier", filters.tier);
      if (filters.search) qs.set("q", filters.search);
      return requestJson(`/api/items?${qs.toString()}`);
    },
    getItem: (id) => requestJson(`/api/items/${id}`),
    trackUrl: (input) =>
      requestJson("/api/items", { method: "POST", body: JSON.stringify(input) }),
    updateItem: (id, patch) =>
      requestJson(`/api/items/${id}`, { method: "PATCH", body: JSON.stringify(patch) }),
    refreshItem: (id) =>
      requestJson(`/api/items/${id}/refresh`, { method: "POST" }),
    refreshAll: () =>
      requestJson("/api/sync/refresh-all", { method: "POST" }),
    listRadarRules: () => requestJson("/api/radar/rules"),
    createRadarRule: (input) =>
      requestJson("/api/radar/rules", { method: "POST", body: JSON.stringify(input) }),
    scanRadar: () => requestJson("/api/radar/scan", { method: "POST" }),
    listRadarDeals: (status) => requestJson(`/api/radar/deals?status=${encodeURIComponent(status)}`),
    triageRadarDeal: (id, status) =>
      requestJson(`/api/radar/deals/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    listAlerts: async (status, limit = 100) => {
      const data = (await requestJson(`/api/alerts?status=${encodeURIComponent(status)}`)) as {
        alerts?: unknown[];
      } | null;
      if (data && Array.isArray(data.alerts) && limit > 0) {
        return { alerts: data.alerts.slice(0, limit) };
      }
      return data;
    },
    listSyncEvents: async (limit = 40) => {
      const data = (await requestJson("/api/sync/events")) as { events?: unknown[] } | null;
      if (data && Array.isArray(data.events) && limit > 0) {
        return { events: data.events.slice(0, limit) };
      }
      return data;
    },
  };
}

function asNumericId(raw: unknown, label = "id"): number {
  const num = typeof raw === "number" ? raw : Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Valid positive ${label} is required`);
  }
  return Math.trunc(num);
}

export async function handleMcpRequest(
  backend: VantageMcpBackend,
  req: JsonRpcRequest,
): Promise<unknown | null> {
  if (req.id === undefined) {
    return null;
  }

  const reply = (result: unknown) => ({ jsonrpc: "2.0" as const, id: req.id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0" as const,
    id: req.id,
    error: { code, message },
  });

  if (req.method === "initialize") {
    const requestedVersion =
      typeof req.params?.protocolVersion === "string" && req.params.protocolVersion.trim()
        ? req.params.protocolVersion.trim()
        : "2025-03-26";
    return reply({
      protocolVersion: requestedVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "vantage", version: VANTAGE_VERSION },
    });
  }

  if (req.method === "ping") {
    return reply({});
  }

  if (req.method === "tools/list") {
    return reply({ tools: VANTAGE_MCP_TOOLS });
  }

  if (req.method === "tools/call") {
    const name = String(req.params?.name ?? "");
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

    try {
      let data: unknown;

      if (name === "vantage_overview") {
        data = await backend.getOverview();
      } else if (name === "vantage_list_items") {
        data = await backend.listItems({
          bucket: (args.bucket ? String(args.bucket) : "all") as ItemBucket | "all",
          status: (args.status ? String(args.status) : "active") as ItemStatus | "all",
          tier: (args.tier ? String(args.tier) : "all") as
            | "all"
            | "steal"
            | "strong"
            | "watch"
            | "mediocre"
            | "unknown",
          search: args.search ? String(args.search) : "",
        });
      } else if (name === "vantage_get_item") {
        const id = asNumericId(args.id);
        const detail = await backend.getItem(id);
        if (!detail) throw new Error(`Tracked item ${id} not found`);
        data = detail;
      } else if (name === "vantage_track_url") {
        const url = String(args.url ?? "").trim();
        if (!url) throw new Error("url is required");
        data = await backend.trackUrl({
          url,
          bucket: args.bucket ? (String(args.bucket) as ItemBucket) : "manual",
          targetPrice:
            args.targetPrice !== undefined && args.targetPrice !== null && args.targetPrice !== ""
              ? parsePriceText(args.targetPrice as string | number)
              : null,
        });
      } else if (name === "vantage_update_item") {
        const id = asNumericId(args.id);
        const patch: Parameters<VantageMcpBackend["updateItem"]>[1] = {};
        if (args.targetPrice !== undefined) {
          patch.targetPrice =
            args.targetPrice === null || args.targetPrice === ""
              ? null
              : parsePriceText(args.targetPrice as string | number);
        }
        if (args.sensitivity !== undefined) {
          patch.sensitivity = args.sensitivity
            ? (String(args.sensitivity) as SensitivityPreset)
            : null;
        }
        if (args.bucket !== undefined) patch.bucket = String(args.bucket) as ItemBucket;
        if (args.status !== undefined) patch.status = String(args.status) as ItemStatus;
        if (args.snoozeDays !== undefined) {
          patch.snoozeDays = args.snoozeDays === null ? null : Number(args.snoozeDays);
        }
        if (args.dismissDeal !== undefined) patch.dismissDeal = Boolean(args.dismissDeal);
        const updated = await backend.updateItem(id, patch);
        if (!updated) throw new Error(`Tracked item ${id} not found`);
        data = updated;
      } else if (name === "vantage_refresh_item") {
        const id = asNumericId(args.id);
        const refreshed = await backend.refreshItem(id);
        if (!refreshed) throw new Error(`Tracked item ${id} not found`);
        data = refreshed;
      } else if (name === "vantage_refresh_all") {
        data = await backend.refreshAll();
      } else if (name === "vantage_list_radar_rules") {
        data = await backend.listRadarRules();
      } else if (name === "vantage_create_radar_rule") {
        const ruleName = String(args.name ?? "").trim();
        const keywords = Array.isArray(args.keywords)
          ? args.keywords.map((k) => String(k).trim()).filter(Boolean)
          : String(args.keywords ?? "")
              .split(",")
              .map((k) => k.trim())
              .filter(Boolean);
        if (!ruleName || keywords.length === 0) {
          throw new Error("Rule name and at least one keyword are required");
        }
        const excludeKeywords = Array.isArray(args.excludeKeywords)
          ? args.excludeKeywords.map((k) => String(k).trim()).filter(Boolean)
          : undefined;
        data = await backend.createRadarRule({
          name: ruleName,
          keywords,
          excludeKeywords,
          maxPrice:
            args.maxPrice !== undefined && args.maxPrice !== null
              ? parsePriceText(args.maxPrice as string | number)
              : null,
          minRfdScore:
            args.minRfdScore !== undefined && args.minRfdScore !== null
              ? Number(args.minRfdScore)
              : null,
          minDropPct:
            args.minDropPct !== undefined && args.minDropPct !== null
              ? Number(args.minDropPct)
              : null,
          sources: Array.isArray(args.sources)
            ? (args.sources.filter((s) => s === "rfd" || s === "camel" || s === "ebay") as Array<
                "rfd" | "camel" | "ebay"
              >)
            : ["rfd", "camel"],
          notifyDiscord: args.notifyDiscord !== false,
          enabled: args.enabled !== false,
        });
      } else if (name === "vantage_scan_radar") {
        data = await backend.scanRadar();
      } else if (name === "vantage_list_radar_deals") {
        const status = (args.status ? String(args.status) : "new") as
          | "new"
          | "tracked"
          | "dismissed"
          | "all";
        data = await backend.listRadarDeals(status);
      } else if (name === "vantage_triage_radar_deal") {
        const id = asNumericId(args.id);
        const status = String(args.status ?? "");
        if (status !== "tracked" && status !== "dismissed" && status !== "new") {
          throw new Error("Invalid deal status (expected tracked, dismissed, or new)");
        }
        const result = await backend.triageRadarDeal(id, status);
        if (!result) throw new Error(`Radar deal ${id} not found`);
        data = result;
      } else if (name === "vantage_list_alerts") {
        const status = (args.status ? String(args.status) : "all") as
          | "all"
          | "sent"
          | "suppressed"
          | "failed";
        const limit = typeof args.limit === "number" ? args.limit : 100;
        data = await backend.listAlerts(status, limit);
      } else if (name === "vantage_list_sync_events") {
        const limit = typeof args.limit === "number" ? args.limit : 40;
        data = await backend.listSyncEvents(limit);
      } else {
        return fail(-32601, `Unknown MCP tool: ${name}`);
      }

      return reply({
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
      });
    } catch (error) {
      return reply({
        isError: true,
        content: [
          { type: "text", text: error instanceof Error ? error.message : String(error) },
        ],
      });
    }
  }

  return fail(-32601, `Unsupported MCP method: ${req.method}`);
}

export function startMcpStdioServer(backend: VantageMcpBackend, onClose?: () => void): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    void (async () => {
      try {
        const req = JSON.parse(trimmed) as JsonRpcRequest;
        const response = await handleMcpRequest(backend, req);
        if (response !== null) {
          process.stdout.write(`${JSON.stringify(response)}\n`);
        }
      } catch (error) {
        process.stdout.write(
          `${JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: error instanceof Error ? error.message : String(error) },
          })}\n`,
        );
      }
    })();
  });
  if (onClose) {
    rl.on("close", onClose);
  }
}
