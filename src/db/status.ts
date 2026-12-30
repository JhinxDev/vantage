import type { CatalogFreshness, ExtensionStatus, Marketplace } from "../types.js";
import { nowIso, type DbContext, type Row } from "./context.js";
import { priceStatusFor } from "./item-reads.js";
import { deleteSettingRaw, getSettingRaw, setSettingRaw } from "./settings.js";

const MARKETPLACES: Marketplace[] = ["amazon", "ebay"];
/** Refusals in a row after which a shop counts as refusing the server. */
export const REFUSALS_BEFORE_BLOCKED = 3;

export function shopRefusalStreak(ctx: DbContext, marketplace: Marketplace): number {
  return Number(getSettingRaw(ctx, `refusal_streak_${marketplace}`) ?? 0) || 0;
}

/** Counts refusals in a row per shop. Any real answer ends the streak. */
export function recordShopAnswer(ctx: DbContext, marketplace: Marketplace, refused: boolean): void {
  const streak = shopRefusalStreak(ctx, marketplace);
  if (refused) setSettingRaw(ctx, `refusal_streak_${marketplace}`, String(streak + 1));
  else if (streak > 0) deleteSettingRaw(ctx, `refusal_streak_${marketplace}`);
}

export function getFreshness(ctx: DbContext): CatalogFreshness {
  const counts = { fresh: 0, aging: 0, stale: 0, none: 0 };
  let newestPriceAt: string | null = null;
  let oldestPriceAt: string | null = null;
  const nowMs = Date.now();
  const rows = ctx.prepare("SELECT last_price_at FROM tracked_items WHERE status = 'active'").all() as Row[];
  for (const row of rows) {
    const at = row.last_price_at ? String(row.last_price_at) : null;
    counts[priceStatusFor(at, nowMs)] += 1;
    if (!at) continue;
    if (!newestPriceAt || at > newestPriceAt) newestPriceAt = at;
    if (!oldestPriceAt || at < oldestPriceAt) oldestPriceAt = at;
  }

  const checked = (ctx.prepare("SELECT MAX(last_checked_at) AS at FROM tracked_items").get() as Row).at;
  const cycle = ctx
    .prepare(
      "SELECT status, detail, created_at FROM sync_events WHERE source = 'scheduler' ORDER BY created_at DESC, id DESC LIMIT 1",
    )
    .get() as Row | undefined;
  const attempts = [checked, cycle?.created_at].filter(Boolean).map(String).sort();

  let lastAttemptStatus: CatalogFreshness["lastAttemptStatus"] = null;
  if (cycle) {
    // A cycle that confirmed nothing names the refusals in its detail.
    lastAttemptStatus =
      cycle.status === "ok" || cycle.status === "partial"
        ? cycle.status
        : /refused/i.test(String(cycle.detail ?? ""))
          ? "blocked"
          : "error";
  }

  return {
    ...counts,
    newestPriceAt,
    oldestPriceAt,
    lastAttemptAt: attempts.at(-1) ?? null,
    lastAttemptStatus,
    nextCheckAt: null,
    blockedMarketplaces: MARKETPLACES.filter((m) => shopRefusalStreak(ctx, m) >= REFUSALS_BEFORE_BLOCKED),
  };
}

function isOlderVersion(version: string, latest: string): boolean {
  const a = version.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const b = latest.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff < 0;
  }
  return false;
}

export function getExtensionStatus(ctx: DbContext, latestVersion: string): ExtensionStatus {
  const sync = ctx
    .prepare("SELECT created_at FROM sync_events WHERE source = 'extension' ORDER BY created_at DESC, id DESC LIMIT 1")
    .get() as Row | undefined;
  const lastSyncAt = sync ? String(sync.created_at) : null;
  const version = getSettingRaw(ctx, "extension_version");
  const seen = lastSyncAt !== null || getSettingRaw(ctx, "extension_seen_at") !== null;
  return {
    lastSyncAt,
    version,
    latestVersion,
    // An extension that reports no version is older than 0.6.0.
    updateAvailable: seen && latestVersion !== "" && (version === null || isOlderVersion(version, latestVersion)),
  };
}

export function noteExtensionSeen(ctx: DbContext, version: string | null): void {
  ctx.transaction(() => {
    setSettingRaw(ctx, "extension_seen_at", nowIso());
    if (version) setSettingRaw(ctx, "extension_version", version.slice(0, 32));
    else deleteSettingRaw(ctx, "extension_version");
  });
}

export function checkHealth(ctx: DbContext): boolean {
  try {
    ctx.prepare("SELECT COUNT(*) AS n FROM settings").get();
    return true;
  } catch {
    return false;
  }
}
