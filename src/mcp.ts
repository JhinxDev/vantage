import { createInterface } from "node:readline";
import type { FetchLike } from "./collectors/amazon.js";
import type { VantageDatabase } from "./db.js";
import { HttpError, INTERNAL_ERROR_MESSAGE, notFound } from "./http/errors.js";
import {
  buildOverview,
  createHunt,
  finishedJob,
  finishedStart,
  huntDetail,
  listComparisons,
  listHunts,
  patchComparison,
} from "./http/operations.js";
import {
  parseComparisonPatch,
  parseItemPatch,
  parseNewHunt,
  parseNewItem,
  parseNewRadarRule,
  toDbItemPatch,
  type ComparisonPatch,
  type ItemPatchInput,
  type NewHuntInput,
  type NewRadarRuleInput,
} from "./http/schemas.js";
import {
  ALERT_STATUSES,
  BUCKETS,
  COMPARE_BUCKETS,
  DEAL_STATUSES,
  JOB_KINDS,
  optionalBoolean,
  optionalEnum,
  optionalNumber,
  optionalText,
  requiredEnum,
  STATUSES,
  TIERS,
  WINNERS,
  withoutNulls,
  type Input,
} from "./http/validate.js";
import type { JobStart, VantageScheduler } from "./scheduler.js";
import type {
  AlertLog,
  CrossMarketWinner,
  DealTier,
  ItemBucket,
  ItemDetail,
  ItemStatus,
  JobState,
  RadarDeal,
} from "./types.js";
import { VANTAGE_VERSION } from "./version.js";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JobWait {
  /** How long to wait for the job before answering with its current state. */
  waitMs?: number;
  onProgress?: (job: JobState) => void;
}

export interface VantageMcpBackend {
  /** How long a tool call waits for a long job. */
  jobWaitMs: number;
  getOverview(): Promise<unknown> | unknown;
  listItems(filters: {
    bucket?: ItemBucket | "all";
    status?: ItemStatus | "all";
    tier?: DealTier | "all";
    search?: string;
  }): Promise<unknown> | unknown;
  getItem(id: number): Promise<ItemDetail | null> | ItemDetail | null;
  trackUrl(input: { url: string; bucket?: ItemBucket; targetPrice?: number | string | null }): Promise<unknown>;
  updateItem(id: number, patch: ItemPatchInput): Promise<unknown | null> | unknown | null;
  refreshItem(id: number): Promise<unknown | null>;
  refreshAll(wait?: JobWait): Promise<unknown>;
  listRadarRules(): Promise<unknown> | unknown;
  createRadarRule(input: NewRadarRuleInput): Promise<unknown> | unknown;
  scanRadar(wait?: JobWait): Promise<unknown>;
  listRadarDeals(status: RadarDeal["status"] | "all"): Promise<unknown> | unknown;
  triageRadarDeal(id: number, status: RadarDeal["status"]): Promise<unknown | null> | unknown | null;
  listAlerts(status: AlertLog["status"] | "all", limit?: number, itemId?: number): Promise<unknown> | unknown;
  listSyncEvents(limit?: number): Promise<unknown> | unknown;
  listEbayHunts(): Promise<unknown> | unknown;
  createEbayHunt(input: NewHuntInput): Promise<unknown>;
  getEbayHunt(id: number): Promise<unknown | null> | unknown | null;
  researchEbayHunt(id: number): Promise<unknown | null>;
  listComparisons(filters: {
    bucket?: "all" | "amazon_cart" | "amazon_saved";
    winner?: "all" | CrossMarketWinner;
    dealsOnly?: boolean;
    search?: string;
  }): Promise<unknown> | unknown;
  getComparison(amazonItemId: number): Promise<unknown | null> | unknown | null;
  updateComparison(amazonItemId: number, patch: ComparisonPatch): Promise<unknown | null> | unknown | null;
  scanComparisons(amazonItemId?: number, wait?: JobWait): Promise<unknown | null>;
  listJobs(): Promise<{ jobs: JobState[] }> | { jobs: JobState[] };
  getSettings(): Promise<unknown> | unknown;
}

const JOB_WAIT_MS = 45_000;
/** setTimeout fires at once for anything longer. */
const MAX_TIMER_MS = 2_147_483_647;

const stillRunning = (job: JobState, alreadyRunning: boolean) => ({
  ok: true,
  job,
  alreadyRunning,
  stillRunning: true,
  next: "Still running. Call vantage_job_status to see when it finishes.",
});

async function waitForJob(
  start: JobStart,
  { waitMs = JOB_WAIT_MS, onProgress }: JobWait = {},
): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const ticker = onProgress && setInterval(() => onProgress(start.job), 500);
  const done = await Promise.race([
    start.finished.then(() => true),
    new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.min(waitMs, MAX_TIMER_MS));
    }),
  ]);
  clearTimeout(timer);
  clearInterval(ticker);
  return done ? finishedStart(start) : stillRunning(start.job, start.alreadyRunning);
}

const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function writes(hints: { destructive?: boolean; idempotent?: boolean; openWorld?: boolean } = {}) {
  return {
    readOnlyHint: false,
    destructiveHint: hints.destructive ?? false,
    idempotentHint: hints.idempotent ?? false,
    openWorldHint: hints.openWorld ?? false,
  };
}

function tool(
  name: string,
  description: string,
  annotations: ReturnType<typeof writes>,
  properties: Record<string, unknown> = {},
  required?: string[],
) {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, ...(required ? { required } : {}), additionalProperties: false },
    annotations,
  };
}

const text = { type: "string" };
const num = { type: "number" };
const bool = { type: "boolean" };
const price = { type: ["number", "null"] };
const words = { type: "array", items: text };
const oneOf = (values: readonly string[]) => ({ type: "string", enum: values });
const condition = oneOf(["any", "new", "open_box", "used", "refurbished"]);
const format = oneOf(["all", "bin", "auction"]);

export const VANTAGE_MCP_TOOLS = [
  tool(
    "vantage_overview",
    "Dashboard numbers: counts, cart totals, current steals, price freshness and browser extension status.",
    READ,
  ),
  tool("vantage_list_items", "List tracked items. Defaults to active items of every bucket.", READ, {
    bucket: oneOf(["all", ...BUCKETS]),
    status: oneOf(["all", ...STATUSES]),
    tier: oneOf(["all", ...TIERS]),
    search: text,
  }),
  tool(
    "vantage_get_item",
    "One item with price history, its alerts and its eBay comparison. History is the newest 120 readings unless historyLimit says otherwise.",
    READ,
    { id: num, historyLimit: { type: "integer", minimum: 1, maximum: 1000 } },
    ["id"],
  ),
  tool(
    "vantage_track_url",
    "Track an Amazon or eBay product URL. Checks the price once and returns the item.",
    writes({ idempotent: true, openWorld: true }),
    { url: text, bucket: oneOf(BUCKETS), targetPrice: { type: ["number", "string", "null"] } },
    ["url"],
  ),
  tool(
    "vantage_update_item",
    "Change an item's target price, sensitivity, bucket, status or snooze, or hide its current deal.",
    writes({ destructive: true, idempotent: true }),
    {
      id: num,
      targetPrice: price,
      sensitivity: { type: ["string", "null"], enum: ["strict", "strong", "target_only", "muted", null] },
      bucket: oneOf(BUCKETS),
      status: oneOf(STATUSES),
      snoozeDays: { type: ["number", "null"] },
      dismissDeal: bool,
    },
    ["id"],
  ),
  tool(
    "vantage_refresh_item",
    "Check the live price and stock of one item now.",
    writes({ openWorld: true }),
    { id: num },
    ["id"],
  ),
  tool(
    "vantage_refresh_all",
    "Check the live price of all active items. Waits up to 45 seconds, then returns the job state.",
    writes({ openWorld: true }),
  ),
  tool("vantage_list_radar_rules", "List the Deal Radar keyword rules.", READ),
  tool(
    "vantage_create_radar_rule",
    "Add a Deal Radar keyword rule for RedFlagDeals, CamelCamelCamel and eBay.",
    writes(),
    {
      name: text,
      keywords: words,
      excludeKeywords: words,
      maxPrice: price,
      minRfdScore: price,
      minDropPct: price,
      sources: { type: "array", items: oneOf(["rfd", "camel", "ebay"]) },
      notifyDiscord: bool,
      enabled: bool,
    },
    ["name", "keywords"],
  ),
  tool(
    "vantage_scan_radar",
    "Scan the Deal Radar feeds now. Waits up to 45 seconds, then returns the job state.",
    writes({ openWorld: true }),
  ),
  tool("vantage_list_radar_deals", "List deals the radar found. Defaults to new ones.", READ, {
    status: oneOf([...DEAL_STATUSES, "all"]),
  }),
  tool(
    "vantage_triage_radar_deal",
    "Mark a radar deal as tracked, dismissed or new. Tracked also adds it to the watched items.",
    writes({ idempotent: true }),
    { id: num, status: oneOf(DEAL_STATUSES) },
    ["id", "status"],
  ),
  tool("vantage_list_alerts", "Discord alert history, newest first. At most 200.", READ, {
    status: oneOf(["all", ...ALERT_STATUSES]),
    limit: num,
  }),
  tool("vantage_list_sync_events", "Recent extension syncs, price checks and radar scans. At most 200.", READ, {
    limit: num,
  }),
  tool("vantage_list_ebay_hunts", "List the eBay hunts with median and lowest landed price.", READ),
  tool(
    "vantage_create_ebay_hunt",
    "Add an eBay hunt. Searches at once when eBay API keys are set, else returns search links.",
    writes({ openWorld: true }),
    {
      name: text,
      query: text,
      includeKeywords: words,
      excludeKeywords: words,
      canadaOnly: bool,
      conditionFilter: condition,
      buyingFormat: format,
      targetPrice: price,
      notifyDiscord: bool,
    },
    ["query"],
  ),
  tool("vantage_get_ebay_hunt", "One eBay hunt with its verdict and ranked listings.", READ, { id: num }, ["id"]),
  tool(
    "vantage_research_ebay_hunt",
    "Search eBay for a hunt now. Without eBay API keys it returns search links for the extension.",
    writes({ openWorld: true }),
    { id: num },
    ["id"],
  ),
  tool("vantage_list_comparisons", "Amazon items compared with eBay, all taxes and fees included.", READ, {
    bucket: oneOf(["all", ...COMPARE_BUCKETS]),
    winner: oneOf(["all", ...WINNERS]),
    dealsOnly: bool,
    search: text,
  }),
  tool(
    "vantage_get_comparison",
    "Side by side price breakdown and eBay matches for one Amazon item.",
    READ,
    { amazonItemId: num },
    ["amazonItemId"],
  ),
  tool(
    "vantage_update_comparison",
    "Change the eBay search used to compare one Amazon item. resetQuery rebuilds it from the title.",
    writes({ destructive: true, idempotent: true }),
    {
      amazonItemId: num,
      query: text,
      includeKeywords: words,
      excludeKeywords: words,
      canadaOnly: bool,
      conditionFilter: condition,
      buyingFormat: format,
      enabled: bool,
      notifyDiscord: bool,
      resetQuery: bool,
    },
    ["amazonItemId"],
  ),
  tool(
    "vantage_scan_comparisons",
    "Compare one Amazon item with eBay now, or all of them when no amazonItemId is given. A full scan waits up to 45 seconds, then returns the job state.",
    writes({ openWorld: true }),
    { amazonItemId: num },
  ),
  tool("vantage_job_status", "State of the latest price refresh, comparison scan and radar scan.", READ, {
    kind: oneOf(JOB_KINDS),
  }),
];

export function createLocalMcpBackend(
  db: VantageDatabase,
  scheduler: VantageScheduler,
  { jobWaitMs = JOB_WAIT_MS } = {},
): VantageMcpBackend {
  return {
    jobWaitMs,
    getOverview: () => buildOverview(db, scheduler),
    listItems: (filters) => ({ items: db.listItems(filters) }),
    getItem: (id) => db.getItemDetail(id),
    trackUrl: (input) => scheduler.trackUrl(input),
    updateItem: (id, patch) => {
      const item = db.patchItem(id, toDbItemPatch(patch));
      return item ? { item } : null;
    },
    refreshItem: async (id) => {
      const refreshed = await scheduler.refreshSingleItem(id);
      return refreshed.status === "not_found" ? null : refreshed;
    },
    refreshAll: (wait) => waitForJob(scheduler.startPriceRefresh("manual"), wait),
    listRadarRules: () => ({ rules: db.listRadarRules() }),
    createRadarRule: (input) => ({ rule: db.createRadarRule(input) }),
    scanRadar: (wait) => waitForJob(scheduler.startRadarScan("manual"), wait),
    listRadarDeals: (status) => ({ deals: db.listRadarDeals(status, 120) }),
    triageRadarDeal: (id, status) => scheduler.triageRadarDeal(id, status),
    listAlerts: (status, limit = 100, itemId) => ({
      alerts: db.listAlertLogs({ status, limit, itemId }),
    }),
    listSyncEvents: (limit = 40) => ({ events: db.listSyncEvents(limit) }),
    listEbayHunts: () => listHunts(db),
    createEbayHunt: (input) => createHunt(db, scheduler, input),
    getEbayHunt: (id) => huntDetail(db, id),
    researchEbayHunt: (id) => scheduler.researchEbayHunt(id),
    listComparisons: (filters) => listComparisons(db, filters),
    getComparison: (amazonItemId) => db.getCrossMarketComparison(amazonItemId),
    updateComparison: (amazonItemId, patch) => patchComparison(db, amazonItemId, patch),
    scanComparisons: async (amazonItemId, wait) => {
      if (amazonItemId !== undefined) return scheduler.scanCrossMarketItem(amazonItemId);
      if (!db.getEbayCredentials()) return scheduler.scanAllCrossMarketItems(350);
      return waitForJob(scheduler.startComparisonScan("manual"), wait);
    },
    listJobs: () => ({ jobs: scheduler.listJobs() }),
    getSettings: () => ({ settings: db.getSettings() }),
  };
}

export function createRemoteMcpBackend(
  baseUrl: string,
  apiToken?: string,
  fetchImpl: FetchLike = fetch,
  { jobWaitMs = JOB_WAIT_MS } = {},
): VantageMcpBackend {
  const origin = baseUrl.replace(/\/+$/, "");

  /** Null means the server answered 404. */
  async function request<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T | null> {
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (apiToken?.trim()) headers.authorization = `Bearer ${apiToken.trim()}`;
    let res: Response;
    try {
      res = await fetchImpl(`${origin}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new HttpError(502, "internal", `Cannot reach Vantage at ${origin}: ${reason}`);
    }
    const raw = await res.text();
    let answer: unknown = null;
    try {
      answer = raw ? JSON.parse(raw) : null;
    } catch {
      if (res.ok) throw new HttpError(502, "internal", `${origin} did not answer with JSON`);
    }
    if (res.status === 404) return null;
    if (!res.ok) {
      const message = (answer as { error?: unknown } | null)?.error;
      throw new HttpError(res.status, "internal", message ? String(message) : `HTTP ${res.status}`);
    }
    return answer as T;
  }

  /** Starts a job and watches it, so no single request has to stay open for minutes. */
  async function runJob(path: string, { waitMs = jobWaitMs, onProgress }: JobWait = {}): Promise<unknown> {
    const started = await request<{ job?: JobState; alreadyRunning?: boolean }>(path, "POST");
    // No job: there was nothing to run in the background.
    if (!started?.job) return started;
    const alreadyRunning = Boolean(started.alreadyRunning);
    const deadline = Date.now() + waitMs;
    let job = started.job;
    for (let pause = 100; job.status === "running" && Date.now() < deadline; pause = Math.min(pause * 2, 1000)) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(pause, deadline - Date.now()))));
      const latest = (await request<{ jobs: JobState[] }>("/api/jobs"))?.jobs.find((j) => j.kind === job.kind);
      if (!latest) throw new HttpError(502, "internal", "The server lost the job. It may have restarted.");
      job = latest;
      onProgress?.(job);
    }
    return job.status === "running"
      ? stillRunning(job, alreadyRunning)
      : { ...finishedJob(job), alreadyRunning };
  }

  const query = (values: Record<string, string | number | boolean | undefined>) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== "" && value !== false) params.set(key, String(value));
    }
    return `?${params}`;
  };

  return {
    jobWaitMs,
    getOverview: () => request("/api/overview"),
    listItems: ({ search, ...filters }) => request(`/api/items${query({ ...filters, q: search })}`),
    getItem: (id) => request<ItemDetail>(`/api/items/${id}`),
    trackUrl: (input) => request("/api/items", "POST", input),
    updateItem: (id, patch) => request(`/api/items/${id}`, "PATCH", patch),
    refreshItem: (id) => request(`/api/items/${id}/refresh`, "POST"),
    refreshAll: (wait) => runJob("/api/sync/refresh-all", wait),
    listRadarRules: () => request("/api/radar/rules"),
    createRadarRule: (input) => request("/api/radar/rules", "POST", input),
    scanRadar: (wait) => runJob("/api/radar/scan", wait),
    listRadarDeals: (status) => request(`/api/radar/deals${query({ status })}`),
    triageRadarDeal: (id, status) => request(`/api/radar/deals/${id}`, "PATCH", { status }),
    listAlerts: (status, limit = 100, itemId) => request(`/api/alerts${query({ status, limit, itemId })}`),
    listSyncEvents: (limit = 40) => request(`/api/sync/events${query({ limit })}`),
    listEbayHunts: () => request("/api/hunts/ebay"),
    createEbayHunt: (input) => request("/api/hunts/ebay", "POST", input),
    getEbayHunt: (id) => request(`/api/hunts/ebay/${id}`),
    researchEbayHunt: (id) => request(`/api/hunts/ebay/${id}/research`, "POST"),
    listComparisons: ({ search, ...filters }) => request(`/api/compare${query({ ...filters, q: search })}`),
    getComparison: (amazonItemId) => request(`/api/compare/${amazonItemId}`),
    updateComparison: (amazonItemId, patch) => request(`/api/compare/${amazonItemId}`, "PATCH", patch),
    scanComparisons: (amazonItemId, wait) =>
      amazonItemId !== undefined
        ? request(`/api/compare/${amazonItemId}/scan`, "POST")
        : runJob("/api/compare/scan-all", wait),
    listJobs: async () => (await request<{ jobs: JobState[] }>("/api/jobs")) ?? { jobs: [] },
    getSettings: () => request("/api/settings"),
  };
}

function requiredId(args: Input, field = "id"): number {
  const raw = args[field];
  const id = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw.trim()) ? Number(raw) : 0;
  if (!Number.isSafeInteger(id) || id <= 0) throw new HttpError(400, "bad_request", `${field} must be a positive whole number`);
  return id;
}

/** A count from the caller, cut to the largest the server hands out. */
function count(args: Input, fallback: number): number {
  return Math.min(200, optionalNumber(args, "limit", { min: 1, max: MAX_TIMER_MS, integer: true }) ?? fallback);
}

function found<T>(value: T | null | undefined, message: string): T {
  if (!value) throw notFound(message);
  return value;
}

type ToolRun = (backend: VantageMcpBackend, args: Input, raw: Input) => unknown;

/** `args` has null values removed. `raw` keeps them for the fields where null clears a value. */
const TOOL_RUNS: Record<string, ToolRun> = {
  vantage_overview: (backend) => backend.getOverview(),
  vantage_list_items: (backend, args) =>
    backend.listItems({
      bucket: optionalEnum(args, "bucket", ["all", ...BUCKETS] as const) ?? "all",
      status: optionalEnum(args, "status", ["all", ...STATUSES] as const) ?? "active",
      tier: optionalEnum(args, "tier", ["all", ...TIERS] as const) ?? "all",
      search: optionalText(args, "search", 200) ?? "",
    }),
  vantage_get_item: async (backend, args) => {
    const id = requiredId(args);
    const limit = optionalNumber(args, "historyLimit", { min: 1, max: 1000, integer: true }) ?? 120;
    const detail = found(await backend.getItem(id), `Tracked item ${id} not found`);
    return { ...detail, snapshots: detail.snapshots.slice(-limit) };
  },
  vantage_track_url: (backend, args) => {
    const { url, bucket, targetPrice } = parseNewItem(args);
    return backend.trackUrl({ url, bucket, targetPrice });
  },
  vantage_update_item: async (backend, args, raw) => {
    const id = requiredId(args);
    const { targetPrice, sensitivity, snoozeDays } = raw;
    const patch = parseItemPatch({
      ...args,
      ...Object.fromEntries(
        Object.entries({ targetPrice, sensitivity, snoozeDays }).filter(([, value]) => value !== undefined),
      ),
    });
    return found(await backend.updateItem(id, patch), `Tracked item ${id} not found`);
  },
  vantage_refresh_item: async (backend, args) => {
    const id = requiredId(args);
    return found(await backend.refreshItem(id), `Tracked item ${id} not found`);
  },
  vantage_refresh_all: (backend) => backend.refreshAll({ waitMs: backend.jobWaitMs }),
  vantage_list_radar_rules: (backend) => backend.listRadarRules(),
  vantage_create_radar_rule: (backend, args) => backend.createRadarRule(parseNewRadarRule(args)),
  vantage_scan_radar: (backend) => backend.scanRadar({ waitMs: backend.jobWaitMs }),
  vantage_list_radar_deals: (backend, args) =>
    backend.listRadarDeals(optionalEnum(args, "status", [...DEAL_STATUSES, "all"] as const) ?? "new"),
  vantage_triage_radar_deal: async (backend, args) => {
    const id = requiredId(args);
    const status = requiredEnum(args, "status", DEAL_STATUSES);
    return found(await backend.triageRadarDeal(id, status), `Radar deal ${id} not found`);
  },
  vantage_list_alerts: (backend, args) =>
    backend.listAlerts(
      optionalEnum(args, "status", ["all", ...ALERT_STATUSES] as const) ?? "all",
      count(args, 100),
    ),
  vantage_list_sync_events: (backend, args) => backend.listSyncEvents(count(args, 40)),
  vantage_list_ebay_hunts: (backend) => backend.listEbayHunts(),
  vantage_create_ebay_hunt: (backend, args) => backend.createEbayHunt(parseNewHunt(args)),
  vantage_get_ebay_hunt: async (backend, args) => {
    const id = requiredId(args);
    return found(await backend.getEbayHunt(id), `eBay Hunt ${id} not found`);
  },
  vantage_research_ebay_hunt: async (backend, args) => {
    const id = requiredId(args);
    return found(await backend.researchEbayHunt(id), `eBay Hunt ${id} not found`);
  },
  vantage_list_comparisons: (backend, args) =>
    backend.listComparisons({
      bucket: optionalEnum(args, "bucket", ["all", ...COMPARE_BUCKETS] as const) ?? "all",
      winner: optionalEnum(args, "winner", ["all", ...WINNERS] as const) ?? "all",
      dealsOnly: optionalBoolean(args, "dealsOnly") ?? false,
      search: optionalText(args, "search", 200) ?? "",
    }),
  vantage_get_comparison: async (backend, args) => {
    const id = requiredId(args, "amazonItemId");
    return found(await backend.getComparison(id), `Comparison for Amazon item ${id} not found`);
  },
  vantage_update_comparison: async (backend, args) => {
    const id = requiredId(args, "amazonItemId");
    const updated = await backend.updateComparison(id, parseComparisonPatch(args));
    return found(updated, `Comparison for Amazon item ${id} not found`);
  },
  vantage_scan_comparisons: async (backend, args) => {
    const id = args.amazonItemId === undefined ? undefined : requiredId(args, "amazonItemId");
    const result = await backend.scanComparisons(id, { waitMs: backend.jobWaitMs });
    return found(result, `Comparison for Amazon item ${id} not found`);
  },
  vantage_job_status: async (backend, args) => {
    const kind = optionalEnum(args, "kind", JOB_KINDS);
    const { jobs } = await backend.listJobs();
    return { jobs: kind ? jobs.filter((job) => job.kind === kind) : jobs };
  },
};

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
    const run = Object.hasOwn(TOOL_RUNS, name) ? TOOL_RUNS[name] : undefined;
    if (!run) return fail(-32601, `Unknown MCP tool: ${name}`);

    const failed = (message: string) => reply({ isError: true, content: [{ type: "text", text: message }] });
    const raw = req.params?.arguments ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) return failed("arguments must be an object");

    try {
      const data = await run(backend, withoutNulls(raw as Input), raw as Input);
      return reply({ content: [{ type: "text", text: JSON.stringify(data, null, 2) }] });
    } catch (error) {
      if (error instanceof HttpError) return failed(error.message);
      console.error(`MCP tool ${name} failed`, error);
      return failed(INTERNAL_ERROR_MESSAGE);
    }
  }

  return fail(-32601, `Unsupported MCP method: ${req.method}`);
}

export function startMcpStdioServer(backend: VantageMcpBackend, onClose?: () => void): void {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  const write = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`);
  const rpcError = (code: number, message: string) =>
    write({ jsonrpc: "2.0", id: null, error: { code, message } });

  async function handleLine(line: string): Promise<void> {
    let req: unknown;
    try {
      req = JSON.parse(line);
    } catch {
      rpcError(-32700, "Parse error");
      return;
    }
    if (!req || typeof req !== "object" || Array.isArray(req)) {
      rpcError(-32600, "Invalid request");
      return;
    }
    const response = await handleMcpRequest(backend, req as JsonRpcRequest);
    if (response !== null) write(response);
  }

  rl.on("line", (line) => {
    if (!line.trim()) return;
    const work = handleLine(line.trim())
      .catch((error) => console.error("MCP request failed", error))
      .finally(() => pending.delete(work));
    pending.add(work);
  });
  if (onClose) {
    // Answer what was already asked before going away.
    rl.on("close", () => void Promise.allSettled(pending).then(onClose));
  }
}
