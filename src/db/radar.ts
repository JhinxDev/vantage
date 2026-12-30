import type { RadarDeal, RadarRule } from "../types.js";
import { nowIso, parseJsonArray, positivePrice, type DbContext, type Row } from "./context.js";

export interface NewRadarRule {
  name: string;
  keywords: string[];
  excludeKeywords?: string[];
  maxPrice?: number | null;
  minRfdScore?: number | null;
  minDropPct?: number | null;
  sources?: Array<"rfd" | "camel" | "ebay">;
  notifyDiscord?: boolean;
  enabled?: boolean;
}

export type RadarRulePatch = Partial<Required<NewRadarRule>>;

export interface RadarDealInput {
  ruleId: number | null;
  source: RadarDeal["source"];
  externalKey: string;
  title: string;
  url: string;
  merchant?: string | null;
  imageUrl?: string | null;
  price?: number | null;
  currency: string;
  communityScore?: number | null;
  dropPct?: number | null;
  dealScore: number;
  reasons: string[];
}

function mapRadarRule(row: Row): RadarRule {
  return {
    id: Number(row.id),
    name: String(row.name),
    keywords: parseJsonArray<string>(row.keywords_json, []),
    excludeKeywords: parseJsonArray<string>(row.exclude_keywords_json, []),
    maxPrice: row.max_price === null ? null : Number(row.max_price),
    minRfdScore: row.min_rfd_score === null ? null : Number(row.min_rfd_score),
    minDropPct: row.min_drop_pct === null ? null : Number(row.min_drop_pct),
    sources: parseJsonArray<"rfd" | "camel" | "ebay">(row.sources_json, ["rfd", "camel"]),
    notifyDiscord: Number(row.notify_discord ?? 1) === 1,
    enabled: Number(row.enabled ?? 1) === 1,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function getRadarRule(ctx: DbContext, ruleId: number): RadarRule | null {
  const row = ctx.prepare("SELECT * FROM radar_rules WHERE id = ?").get(ruleId) as Row | undefined;
  return row ? mapRadarRule(row) : null;
}

export function listRadarRules(ctx: DbContext): RadarRule[] {
  return (ctx.prepare("SELECT * FROM radar_rules ORDER BY id DESC").all() as Row[]).map(mapRadarRule);
}

export function createRadarRule(ctx: DbContext, input: NewRadarRule): RadarRule {
  const now = nowIso();
  const res = ctx
    .prepare(
      `INSERT INTO radar_rules (
         name, keywords_json, exclude_keywords_json, max_price, min_rfd_score, min_drop_pct,
         sources_json, notify_discord, enabled, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.name.trim(),
      JSON.stringify(input.keywords.map((k) => k.trim()).filter(Boolean)),
      JSON.stringify((input.excludeKeywords ?? []).map((k) => k.trim()).filter(Boolean)),
      input.maxPrice ?? null,
      input.minRfdScore ?? null,
      input.minDropPct ?? null,
      JSON.stringify(input.sources ?? ["rfd", "camel"]),
      input.notifyDiscord === false ? 0 : 1,
      input.enabled === false ? 0 : 1,
      now,
      now,
    );
  return getRadarRule(ctx, Number(res.lastInsertRowid))!;
}

export function patchRadarRule(ctx: DbContext, ruleId: number, patch: RadarRulePatch): RadarRule | null {
  const existing = getRadarRule(ctx, ruleId);
  if (!existing) return null;
  ctx
    .prepare(
      `UPDATE radar_rules SET
         name = ?, keywords_json = ?, exclude_keywords_json = ?, max_price = ?, min_rfd_score = ?,
         min_drop_pct = ?, sources_json = ?, notify_discord = ?, enabled = ?, updated_at = ?
       WHERE id = ?`,
    )
    .run(
      patch.name !== undefined ? patch.name.trim() : existing.name,
      JSON.stringify(patch.keywords ?? existing.keywords),
      JSON.stringify(patch.excludeKeywords ?? existing.excludeKeywords),
      patch.maxPrice !== undefined ? patch.maxPrice : existing.maxPrice,
      patch.minRfdScore !== undefined ? patch.minRfdScore : existing.minRfdScore,
      patch.minDropPct !== undefined ? patch.minDropPct : existing.minDropPct,
      JSON.stringify(patch.sources ?? existing.sources),
      (patch.notifyDiscord ?? existing.notifyDiscord) ? 1 : 0,
      (patch.enabled ?? existing.enabled) ? 1 : 0,
      nowIso(),
      ruleId,
    );
  return getRadarRule(ctx, ruleId);
}

export function deleteRadarRule(ctx: DbContext, ruleId: number): boolean {
  return ctx.prepare("DELETE FROM radar_rules WHERE id = ?").run(ruleId).changes > 0;
}

function mapRadarDeal(row: Row): RadarDeal {
  return {
    id: Number(row.id),
    ruleId: row.rule_id === null ? null : Number(row.rule_id),
    source: row.source as RadarDeal["source"],
    externalKey: String(row.external_key),
    title: String(row.title),
    url: String(row.url),
    merchant: row.merchant ? String(row.merchant) : null,
    imageUrl: row.image_url ? String(row.image_url) : null,
    price: row.price === null ? null : Number(row.price),
    currency: String(row.currency),
    communityScore: row.community_score === null ? null : Number(row.community_score),
    dropPct: row.drop_pct === null ? null : Number(row.drop_pct),
    dealScore: Number(row.deal_score ?? 0),
    reasons: parseJsonArray<string>(row.reasons_json, []),
    status: row.status as RadarDeal["status"],
    alertedAt: row.alerted_at ? String(row.alerted_at) : null,
    discoveredAt: String(row.discovered_at),
  };
}

function getRadarDeal(ctx: DbContext, dealId: number): RadarDeal | null {
  const row = ctx.prepare("SELECT * FROM radar_deals WHERE id = ?").get(dealId) as Row | undefined;
  return row ? mapRadarDeal(row) : null;
}

export function upsertRadarDeal(ctx: DbContext, input: RadarDealInput): { deal: RadarDeal; isNew: boolean } {
  return ctx.transaction(() => {
    const existing = ctx.prepare("SELECT id FROM radar_deals WHERE external_key = ?").get(input.externalKey) as
      | Row
      | undefined;

    if (existing) {
      ctx
        .prepare(
          `UPDATE radar_deals SET
             rule_id = COALESCE(?, rule_id), price = COALESCE(?, price),
             community_score = COALESCE(?, community_score), drop_pct = COALESCE(?, drop_pct),
             deal_score = ?, reasons_json = ?
           WHERE id = ?`,
        )
        .run(
          input.ruleId,
          positivePrice(input.price),
          input.communityScore ?? null,
          input.dropPct ?? null,
          input.dealScore,
          JSON.stringify(input.reasons),
          Number(existing.id),
        );
      return { deal: getRadarDeal(ctx, Number(existing.id))!, isNew: false };
    }

    const res = ctx
      .prepare(
        `INSERT INTO radar_deals (
           rule_id, source, external_key, title, url, merchant, image_url, price, currency,
           community_score, drop_pct, deal_score, reasons_json, status, discovered_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?)`,
      )
      .run(
        input.ruleId,
        input.source,
        input.externalKey,
        input.title,
        input.url,
        input.merchant ?? null,
        input.imageUrl ?? null,
        positivePrice(input.price),
        input.currency,
        input.communityScore ?? null,
        input.dropPct ?? null,
        input.dealScore,
        JSON.stringify(input.reasons),
        nowIso(),
      );
    return { deal: getRadarDeal(ctx, Number(res.lastInsertRowid))!, isNew: true };
  });
}

export function listRadarDeals(ctx: DbContext, status: RadarDeal["status"] | "all" = "new", limit = 100): RadarDeal[] {
  const where = status === "all" ? "" : "WHERE status = ?";
  const params: Array<string | number> = status === "all" ? [limit] : [status, limit];
  const rows = ctx
    .prepare(`SELECT * FROM radar_deals ${where} ORDER BY deal_score DESC, discovered_at DESC LIMIT ?`)
    .all(...params) as Row[];
  return rows.map(mapRadarDeal);
}

export function patchRadarDealStatus(ctx: DbContext, dealId: number, status: RadarDeal["status"]): RadarDeal | null {
  const res = ctx.prepare("UPDATE radar_deals SET status = ? WHERE id = ?").run(status, dealId);
  return res.changes === 0 ? null : getRadarDeal(ctx, dealId);
}

export function markRadarDealAlerted(ctx: DbContext, dealId: number): void {
  ctx.prepare("UPDATE radar_deals SET alerted_at = ? WHERE id = ?").run(nowIso(), dealId);
}
