import type {
  AlertLog,
  AppSettings,
  CanadianProvinceCode,
  CrossMarketComparisonDetail,
  CrossMarketComparisonSummary,
  CrossMarketLink,
  CrossMarketMatch,
  CrossMarketWinner,
  EbayBuyingFormat,
  EbayConditionFilter,
  EbayHunt,
  EbayHuntListing,
  ItemBucket,
  ItemDetail,
  ItemStatus,
  JobState,
  OverviewData,
  RadarDeal,
  RadarRule,
  RegionCode,
  SensitivityPreset,
  SyncEvent,
  TaxFeeSummary,
  TrackedItem,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: init?.body ? { "content-type": "application/json" } : undefined,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") throw error;
    throw new ApiError("Vantage cannot be reached. Check that the server is running.", 0);
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const message = data && typeof data.error === "string" ? data.error : `The server answered with ${res.status}.`;
    throw new ApiError(message, res.status);
  }
  return data as T;
}

export interface JobStart {
  ok: boolean;
  job: JobState;
  alreadyRunning: boolean;
}

export const api = {
  health: () => request<{ status: string; version: string; revision: string; uptimeSec: number }>("/api/health"),
  overview: () => request<OverviewData>("/api/overview"),

  jobs: () => request<{ jobs: JobState[] }>("/api/jobs"),

  listItems: (params?: { bucket?: ItemBucket | "all"; status?: ItemStatus | "all"; q?: string; trend?: boolean }) => {
    const sp = new URLSearchParams();
    if (params?.trend) sp.set("include", "trend");
    if (params?.bucket) sp.set("bucket", params.bucket);
    if (params?.status) sp.set("status", params.status);
    if (params?.q) sp.set("q", params.q);
    return request<{ items: TrackedItem[] }>(`/api/items?${sp.toString()}`);
  },

  getItemDetail: (id: number) => request<ItemDetail>(`/api/items/${id}`),

  addItem: (payload: { url: string; bucket?: ItemBucket; targetPrice?: number | null }) =>
    request<{ item: TrackedItem }>("/api/items", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  patchItem: (
    id: number,
    payload: {
      targetPrice?: number | null;
      sensitivity?: SensitivityPreset | null;
      bucket?: ItemBucket;
      status?: ItemStatus;
      snoozeDays?: number | null;
      dismissDeal?: boolean;
    },
  ) =>
    request<{ item: TrackedItem }>(`/api/items/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  refreshItem: (id: number) =>
    request<{ item: TrackedItem; status: string; alertSent: boolean; detail?: string }>(
      `/api/items/${id}/refresh`,
      { method: "POST" },
    ),

  deleteItem: (id: number) =>
    request<{ deleted: boolean }>(`/api/items/${id}`, { method: "DELETE" }),

  refreshAll: () => request<JobStart>("/api/sync/refresh-all", { method: "POST" }),

  listSyncEvents: () => request<{ events: SyncEvent[] }>("/api/sync/events"),

  listRadarRules: () => request<{ rules: RadarRule[] }>("/api/radar/rules"),
  createRadarRule: (payload: {
    name: string;
    keywords: string[];
    excludeKeywords?: string[];
    maxPrice?: number | null;
    minRfdScore?: number | null;
    minDropPct?: number | null;
    sources?: Array<"rfd" | "camel" | "ebay">;
    notifyDiscord?: boolean;
  }) =>
    request<{ rule: RadarRule }>("/api/radar/rules", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  patchRadarRule: (id: number, payload: Partial<RadarRule>) =>
    request<{ rule: RadarRule }>(`/api/radar/rules/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteRadarRule: (id: number) =>
    request<{ deleted: boolean }>(`/api/radar/rules/${id}`, { method: "DELETE" }),

  listRadarDeals: (status: "new" | "tracked" | "dismissed" | "all" = "new") =>
    request<{ deals: RadarDeal[] }>(`/api/radar/deals?status=${status}`),

  scanRadar: () => request<JobStart>("/api/radar/scan", { method: "POST" }),

  patchRadarDeal: (id: number, status: "tracked" | "dismissed" | "new") =>
    request<{ deal: RadarDeal; trackedItem: TrackedItem | null }>(`/api/radar/deals/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),

  listAlerts: (status: "all" | "sent" | "suppressed" | "failed" = "all", limit = 100) =>
    request<{ alerts: AlertLog[] }>(`/api/alerts?status=${status}&limit=${limit}`),

  sendTestAlert: (webhookUrl?: string) =>
    request<{ ok: boolean }>("/api/alerts/test", {
      method: "POST",
      body: JSON.stringify(webhookUrl ? { webhookUrl } : {}),
    }),

  getSettings: () => request<{ settings: AppSettings }>("/api/settings"),

  updateSettings: (payload: {
    defaultRegion?: RegionCode;
    defaultCurrency?: string;
    defaultSensitivity?: SensitivityPreset;
    cooldownHours?: number;
    quietHoursEnabled?: boolean;
    quietHoursStart?: string;
    quietHoursEnd?: string;
    discordWebhookUrl?: string | null;
    ebayClientId?: string | null;
    ebayClientSecret?: string | null;
    taxProvince?: CanadianProvinceCode;
    customTaxRatePct?: number | null;
    applyTaxOnEbay?: boolean;
    ebayImportFeePct?: number;
    amazonNonPrimeShipping?: number;
  }) =>
    request<{ settings: AppSettings }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  rotateApiToken: () =>
    request<{ token: string; hint: string; settings: AppSettings }>("/api/settings/token", {
      method: "POST",
    }),

  listEbayHunts: () =>
    request<{
      hunts: Array<EbayHunt & { searchUrl: string; soldCompsUrl: string }>;
      ebayApiConfigured: boolean;
    }>("/api/hunts/ebay"),

  createEbayHunt: (payload: {
    name?: string;
    query: string;
    includeKeywords?: string[];
    excludeKeywords?: string[];
    canadaOnly?: boolean;
    conditionFilter?: EbayConditionFilter;
    buyingFormat?: EbayBuyingFormat;
    targetPrice?: number | null;
    notifyDiscord?: boolean;
  }) =>
    request<{
      hunt: EbayHunt;
      listings: EbayHuntListing[];
      mode: string;
      searchUrl: string;
      soldCompsUrl: string;
    }>("/api/hunts/ebay", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getEbayHunt: (id: number) =>
    request<{
      hunt: EbayHunt;
      listings: EbayHuntListing[];
      searchUrl: string;
      soldCompsUrl: string;
    }>(`/api/hunts/ebay/${id}`),

  patchEbayHunt: (
    id: number,
    payload: Partial<{
      name: string;
      query: string;
      includeKeywords: string[];
      excludeKeywords: string[];
      canadaOnly: boolean;
      conditionFilter: EbayConditionFilter;
      buyingFormat: EbayBuyingFormat;
      targetPrice: number | null;
      notifyDiscord: boolean;
      enabled: boolean;
    }>,
  ) =>
    request<{ hunt: EbayHunt; searchUrl: string; soldCompsUrl: string }>(`/api/hunts/ebay/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteEbayHunt: (id: number) =>
    request<{ deleted: boolean }>(`/api/hunts/ebay/${id}`, { method: "DELETE" }),

  researchEbayHunt: (id: number) =>
    request<{
      ok: boolean;
      mode: "ebay_api" | "extension_research";
      hunt: EbayHunt;
      listings: EbayHuntListing[];
      alertsSent: number;
      searchUrl: string;
      soldCompsUrl: string;
      error?: string;
    }>(`/api/hunts/ebay/${id}/research`, { method: "POST" }),

  patchEbayHuntListing: (id: number, status: "tracked" | "dismissed" | "active") =>
    request<{ listing: EbayHuntListing; trackedItem: TrackedItem | null }>(
      `/api/hunts/ebay/listings/${id}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status }),
      },
    ),

  listComparisons: (params?: {
    bucket?: "all" | "amazon_cart" | "amazon_saved";
    winner?: "all" | CrossMarketWinner;
    dealsOnly?: boolean;
    q?: string;
  }) => {
    const sp = new URLSearchParams();
    if (params?.bucket) sp.set("bucket", params.bucket);
    if (params?.winner) sp.set("winner", params.winner);
    if (params?.dealsOnly) sp.set("dealsOnly", "true");
    if (params?.q) sp.set("q", params.q);
    return request<{
      comparisons: CrossMarketComparisonSummary[];
      ebayApiConfigured: boolean;
      taxSettings: TaxFeeSummary;
    }>(`/api/compare?${sp.toString()}`);
  },

  getComparison: (amazonItemId: number) =>
    request<CrossMarketComparisonDetail>(`/api/compare/${amazonItemId}`),

  patchComparison: (
    amazonItemId: number,
    payload: Partial<{
      query: string;
      includeKeywords: string[];
      excludeKeywords: string[];
      canadaOnly: boolean;
      conditionFilter: EbayConditionFilter;
      buyingFormat: EbayBuyingFormat;
      enabled: boolean;
      notifyDiscord: boolean;
      resetQuery: boolean;
    }>,
  ) =>
    request<{
      link: CrossMarketLink;
      searchUrl: string;
      soldCompsUrl: string;
      comparison: CrossMarketComparisonDetail;
    }>(`/api/compare/${amazonItemId}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  scanComparison: (amazonItemId: number) =>
    request<{
      ok: boolean;
      mode: "ebay_api" | "extension_research";
      link: CrossMarketLink;
      matches: CrossMarketMatch[];
      alertsSent: number;
      searchUrl: string;
      soldCompsUrl: string;
      error?: string;
    }>(`/api/compare/${amazonItemId}/scan`, { method: "POST" }),

  /** Without an eBay key the server cannot search itself: the answer is `extension_research` and carries no job. */
  scanAllComparisons: () =>
    request<{
      ok: boolean;
      mode: "ebay_api" | "extension_research";
      queueLength: number;
      job?: JobState;
      alreadyRunning?: boolean;
    }>("/api/compare/scan-all", { method: "POST" }),

  patchComparisonMatch: (matchId: number, status: "active" | "tracked" | "dismissed") =>
    request<{ match: CrossMarketMatch; link: CrossMarketLink | null; trackedItem: TrackedItem | null }>(
      `/api/compare/matches/${matchId}`,
      {
        method: "PATCH",
        body: JSON.stringify({ status }),
      },
    ),
};
