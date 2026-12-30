import { EBAY_DEAL_TRIGGER, isHeldReason } from "../scoring.js";
import type { AlertLog, SyncEvent } from "../types.js";
import { nowIso, type DbContext, type Row } from "./context.js";

export type NewAlertLog = Omit<AlertLog, "id" | "createdAt" | "repeatCount" | "lastSeenAt">;
export type NewSyncEvent = Omit<SyncEvent, "id" | "createdAt">;

export interface AlertLogFilters {
  limit?: number;
  status?: AlertLog["status"] | "all";
  itemId?: number;
}

function mapSyncEvent(row: Row): SyncEvent {
  return {
    id: Number(row.id),
    source: String(row.source),
    bucket: String(row.bucket),
    itemsSeen: Number(row.items_seen),
    itemsAdded: Number(row.items_added),
    itemsUpdated: Number(row.items_updated),
    itemsArchived: Number(row.items_archived),
    alertsSent: Number(row.alerts_sent),
    status: row.status as SyncEvent["status"],
    detail: row.detail ? String(row.detail) : null,
    createdAt: String(row.created_at),
  };
}

export function recordSyncEvent(ctx: DbContext, event: NewSyncEvent): SyncEvent {
  const createdAt = nowIso();
  const res = ctx
    .prepare(
      `INSERT INTO sync_events (source, bucket, items_seen, items_added, items_updated, items_archived, alerts_sent, status, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      event.source,
      event.bucket,
      event.itemsSeen,
      event.itemsAdded,
      event.itemsUpdated,
      event.itemsArchived,
      event.alertsSent,
      event.status,
      event.detail ?? null,
      createdAt,
    );
  return { id: Number(res.lastInsertRowid), createdAt, ...event };
}

/** One price cycle. A second empty result of the same kind updates the last row instead of adding one. */
export function recordPriceCycle(ctx: DbContext, event: NewSyncEvent): SyncEvent {
  return ctx.transaction(() => {
    const row = ctx
      .prepare("SELECT * FROM sync_events WHERE source = ? ORDER BY created_at DESC, id DESC LIMIT 1")
      .get(event.source) as Row | undefined;
    const previous = row ? mapSyncEvent(row) : null;
    if (!previous || previous.itemsUpdated !== 0 || event.itemsUpdated !== 0 || previous.status !== event.status) {
      return recordSyncEvent(ctx, event);
    }
    const createdAt = nowIso();
    ctx
      .prepare("UPDATE sync_events SET items_seen = ?, alerts_sent = ?, detail = ?, created_at = ? WHERE id = ?")
      .run(event.itemsSeen, event.alertsSent, event.detail ?? null, createdAt, previous.id);
    return { ...event, id: previous.id, createdAt };
  });
}

export function listSyncEvents(ctx: DbContext, limit = 30): SyncEvent[] {
  const rows = ctx.prepare("SELECT * FROM sync_events ORDER BY created_at DESC, id DESC LIMIT ?").all(limit) as Row[];
  return rows.map(mapSyncEvent);
}

function mapAlertLog(row: Row): AlertLog {
  return {
    id: Number(row.id),
    itemId: row.item_id === null ? null : Number(row.item_id),
    radarDealId: row.radar_deal_id === null ? null : Number(row.radar_deal_id),
    channel: "discord",
    title: String(row.title),
    effectivePrice: row.effective_price === null ? null : Number(row.effective_price),
    currency: String(row.currency),
    dealScore: row.deal_score === null ? null : Number(row.deal_score),
    triggerReason: String(row.trigger_reason),
    status: row.status as AlertLog["status"],
    detail: row.detail ? String(row.detail) : null,
    repeatCount: Number(row.repeat_count ?? 1),
    lastSeenAt: String(row.last_seen_at ?? row.created_at),
    createdAt: String(row.created_at),
  };
}

/** Day counters in a reason grow on their own and must not make a repeat look new. */
function sameReason(a: string, b: string): boolean {
  const steady = (text: string) => text.replace(/\d+ days?/g, "N days");
  return steady(a) === steady(b);
}

export function recordAlertLog(ctx: DbContext, log: NewAlertLog): AlertLog {
  return ctx.transaction(() => {
    const now = nowIso();
    if (log.status === "suppressed") {
      const newest = (
        ctx
          .prepare(
            `SELECT * FROM alert_logs WHERE item_id IS ? AND radar_deal_id IS ? AND title = ?
             ORDER BY created_at DESC, id DESC LIMIT 20`,
          )
          .all(log.itemId ?? null, log.radarDealId ?? null, log.title) as Row[]
      ).find((row) => sameReason(String(row.trigger_reason), log.triggerReason));
      if (newest && newest.status === "suppressed") {
        ctx
          .prepare(
            `UPDATE alert_logs SET repeat_count = repeat_count + 1, last_seen_at = ?,
               trigger_reason = ?, detail = ?, effective_price = ?, deal_score = ?
             WHERE id = ?`,
          )
          .run(
            now,
            log.triggerReason,
            log.detail ?? null,
            log.effectivePrice ?? null,
            log.dealScore ?? null,
            Number(newest.id),
          );
        return mapAlertLog(ctx.prepare("SELECT * FROM alert_logs WHERE id = ?").get(Number(newest.id)) as Row);
      }
    }

    const res = ctx
      .prepare(
        `INSERT INTO alert_logs (item_id, radar_deal_id, channel, title, effective_price, currency, deal_score,
           trigger_reason, status, detail, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        log.itemId ?? null,
        log.radarDealId ?? null,
        log.channel,
        log.title,
        log.effectivePrice ?? null,
        log.currency,
        log.dealScore ?? null,
        log.triggerReason,
        log.status,
        log.detail ?? null,
        now,
        now,
      );
    return { ...log, id: Number(res.lastInsertRowid), createdAt: now, repeatCount: 1, lastSeenAt: now };
  });
}

/** Newest first. The item filter runs before the limit, so one item keeps its own history. */
export function listAlertLogs(ctx: DbContext, filters: AlertLogFilters = {}): AlertLog[] {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (filters.itemId !== undefined) {
    clauses.push("item_id = ?");
    params.push(filters.itemId);
  }
  if (filters.status && filters.status !== "all") {
    clauses.push("status = ?");
    params.push(filters.status);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = ctx
    .prepare(`SELECT * FROM alert_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...params, filters.limit ?? 60) as Row[];
  return rows.map(mapAlertLog);
}

/** Drops old log rows. Price history is never touched. */
export function isAlertHeld(ctx: DbContext, of: { itemId: number } | { radarDealId: number }): boolean {
  const [column, id] = "itemId" in of ? ["item_id", of.itemId] : ["radar_deal_id", of.radarDealId];
  const row = ctx
    .prepare(
      // The eBay deals found for an item are logged under it too, but say nothing about its own alert.
      `SELECT status, detail FROM alert_logs WHERE ${column} = ? AND trigger_reason NOT LIKE ? || '%'
       ORDER BY last_seen_at DESC, id DESC LIMIT 1`,
    )
    .get(id, EBAY_DEAL_TRIGGER) as Row | undefined;
  return row?.status === "suppressed" && isHeldReason(row.detail === null ? null : String(row.detail));
}

export function pruneLogs(ctx: DbContext, retentionDays: number): { syncEvents: number; alertLogs: number } {
  if (!(retentionDays > 0)) return { syncEvents: 0, alertLogs: 0 };
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  return ctx.transaction(() => ({
    syncEvents: Number(ctx.prepare("DELETE FROM sync_events WHERE created_at < ?").run(cutoff).changes),
    alertLogs: Number(
      ctx.prepare("DELETE FROM alert_logs WHERE COALESCE(last_seen_at, created_at) < ?").run(cutoff).changes,
    ),
  }));
}
