import { createHash, randomBytes } from "node:crypto";
import { roundMoney } from "../scoring.js";
import { normalizeProvinceCode, resolveTaxProfile } from "../tax.js";
import type { AppSettings, CanadianProvinceCode, RegionCode, SensitivityPreset } from "../types.js";
import { recalculateAllCrossMarketLinks } from "./comparisons.js";
import { nowIso, type DbContext } from "./context.js";

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function maskWebhookUrl(url: string | null | undefined): string | null {
  const raw = String(url ?? "").trim();
  if (!raw) return null;
  const match = raw.match(/^(https:\/\/(?:discord\.com|discordapp\.com)\/api\/webhooks\/\d+\/)([A-Za-z0-9_-]+)$/);
  if (!match) {
    return "https://discord.com/api/webhooks/••••••••";
  }
  const token = match[2];
  const suffix = token.length >= 6 ? token.slice(-6) : token;
  return `${match[1]}••••••${suffix}`;
}

export function getSettingRaw(ctx: DbContext, key: string): string | null {
  return ctx.settingValues().get(key) ?? null;
}

export function setSettingRaw(ctx: DbContext, key: string, value: string): void {
  ctx
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, nowIso());
  ctx.clearSettingsCache();
}

export function deleteSettingRaw(ctx: DbContext, key: string): void {
  ctx.prepare("DELETE FROM settings WHERE key = ?").run(key);
  ctx.clearSettingsCache();
}

export function ensureSettingDefaults(ctx: DbContext): void {
  const defaults: Record<string, string> = {
    default_region: ctx.defaults.region,
    default_currency: ctx.defaults.currency,
    default_sensitivity: "strict",
    cooldown_hours: "168",
    quiet_hours_enabled: "0",
    quiet_hours_start: "23:00",
    quiet_hours_end: "07:30",
    tax_province: ctx.defaults.taxProvince,
    custom_tax_rate_pct: "",
    apply_tax_on_ebay: "1",
    ebay_import_fee_pct: "0",
    amazon_non_prime_shipping: "6.99",
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (getSettingRaw(ctx, key) === null) setSettingRaw(ctx, key, value);
  }
}

export function getEbayCredentials(ctx: DbContext): { clientId: string; clientSecret: string } | null {
  const dbId = getSettingRaw(ctx, "ebay_client_id")?.trim();
  const dbSecret = getSettingRaw(ctx, "ebay_client_secret")?.trim();
  const clientId = dbId || ctx.defaults.ebayClientId?.trim() || "";
  const clientSecret = dbSecret || ctx.defaults.ebayClientSecret?.trim() || "";
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

function readSettings(ctx: DbContext): AppSettings {
  const raw = (key: string) => getSettingRaw(ctx, key);
  const region = (raw("default_region") || ctx.defaults.region) as RegionCode;
  const currency = raw("default_currency") || ctx.defaults.currency;
  const sensitivity = (raw("default_sensitivity") || "strict") as SensitivityPreset;
  const cooldownHours = Number.parseInt(raw("cooldown_hours") || "168", 10) || 168;
  const webhookUrl = raw("discord_webhook_url");

  const taxProvince = normalizeProvinceCode(raw("tax_province"), ctx.defaults.taxProvince);
  const rawCustomTax = raw("custom_tax_rate_pct");
  const parsedCustomTax =
    rawCustomTax !== null && rawCustomTax.trim() !== "" ? Number.parseFloat(rawCustomTax) : null;
  const customTaxRatePct = parsedCustomTax !== null && Number.isFinite(parsedCustomTax) ? parsedCustomTax : null;
  const taxProfile = resolveTaxProfile({ taxProvince, customTaxRatePct });
  const rawImportPct = Number.parseFloat(raw("ebay_import_fee_pct") || "0");
  const ebayImportFeePct = Number.isFinite(rawImportPct) ? Math.max(0, Math.min(35, rawImportPct)) : 0;
  const rawNonPrime = Number.parseFloat(raw("amazon_non_prime_shipping") || "6.99");
  const amazonNonPrimeShipping =
    Number.isFinite(rawNonPrime) && rawNonPrime >= 0 ? roundMoney(rawNonPrime) : 6.99;

  return {
    defaultRegion: region,
    defaultCurrency: currency,
    defaultSensitivity: sensitivity,
    cooldownHours,
    quietHoursEnabled: raw("quiet_hours_enabled") === "1",
    quietHoursStart: raw("quiet_hours_start") || "23:00",
    quietHoursEnd: raw("quiet_hours_end") || "07:30",
    discordWebhookConfigured: Boolean(webhookUrl),
    discordWebhookMasked: maskWebhookUrl(webhookUrl),
    apiTokenConfigured: Boolean(raw("api_token_hash")),
    apiTokenHint: raw("api_token_hint"),
    ebayApiConfigured: Boolean(getEbayCredentials(ctx)),
    taxProvince: taxProfile.province,
    customTaxRatePct,
    effectiveTaxRatePct: taxProfile.ratePct,
    taxLabel: taxProfile.label,
    applyTaxOnEbay: raw("apply_tax_on_ebay") !== "0",
    ebayImportFeePct,
    amazonNonPrimeShipping,
  };
}

export function getSettings(ctx: DbContext): AppSettings {
  // Reading the values first drops the parsed copy when another process wrote.
  ctx.settingValues();
  ctx.appSettings ??= readSettings(ctx);
  return { ...ctx.appSettings };
}

export interface SettingsPatch {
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
}

export function updateSettings(ctx: DbContext, patch: SettingsPatch): AppSettings {
  return ctx.transaction(() => {
    let taxChanged = false;
    const set = (key: string, value: string) => setSettingRaw(ctx, key, value);
    const setOrClear = (key: string, value: string | null) => {
      const cleaned = value ? value.trim() : "";
      if (cleaned) set(key, cleaned);
      else deleteSettingRaw(ctx, key);
    };
    const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value));

    if (patch.defaultRegion) set("default_region", patch.defaultRegion);
    if (patch.defaultCurrency) set("default_currency", patch.defaultCurrency.toUpperCase());
    if (patch.defaultSensitivity) set("default_sensitivity", patch.defaultSensitivity);
    if (patch.cooldownHours !== undefined && Number.isFinite(patch.cooldownHours)) {
      set("cooldown_hours", String(Math.max(1, Math.min(720, Math.round(patch.cooldownHours)))));
    }
    if (patch.quietHoursEnabled !== undefined) set("quiet_hours_enabled", patch.quietHoursEnabled ? "1" : "0");
    if (patch.quietHoursStart) set("quiet_hours_start", patch.quietHoursStart);
    if (patch.quietHoursEnd) set("quiet_hours_end", patch.quietHoursEnd);
    if (patch.discordWebhookUrl !== undefined) setOrClear("discord_webhook_url", patch.discordWebhookUrl);
    if (patch.ebayClientId !== undefined) setOrClear("ebay_client_id", patch.ebayClientId);
    if (patch.ebayClientSecret !== undefined) setOrClear("ebay_client_secret", patch.ebayClientSecret);
    if (patch.taxProvince !== undefined) {
      set("tax_province", normalizeProvinceCode(patch.taxProvince, "ON"));
      taxChanged = true;
    }
    if (patch.customTaxRatePct !== undefined) {
      const rate = patch.customTaxRatePct;
      set(
        "custom_tax_rate_pct",
        rate === null || !Number.isFinite(rate) ? "" : String(clamp(Math.round(rate * 1000) / 1000, 35)),
      );
      taxChanged = true;
    }
    if (patch.applyTaxOnEbay !== undefined) {
      set("apply_tax_on_ebay", patch.applyTaxOnEbay ? "1" : "0");
      taxChanged = true;
    }
    if (patch.ebayImportFeePct !== undefined && Number.isFinite(patch.ebayImportFeePct)) {
      set("ebay_import_fee_pct", String(clamp(roundMoney(patch.ebayImportFeePct), 35)));
      taxChanged = true;
    }
    if (patch.amazonNonPrimeShipping !== undefined && Number.isFinite(patch.amazonNonPrimeShipping)) {
      set("amazon_non_prime_shipping", String(clamp(roundMoney(patch.amazonNonPrimeShipping), 100)));
      taxChanged = true;
    }
    if (taxChanged) recalculateAllCrossMarketLinks(ctx);
    return getSettings(ctx);
  });
}

export function rotateApiToken(ctx: DbContext): { token: string; hint: string } {
  const token = `vtg_${randomBytes(24).toString("base64url")}`;
  const hint = `••••${token.slice(-4)}`;
  ctx.transaction(() => {
    setSettingRaw(ctx, "api_token_hash", hashApiToken(token));
    setSettingRaw(ctx, "api_token_hint", hint);
  });
  return { token, hint };
}

export function verifyApiToken(ctx: DbContext, candidate: string | null | undefined): boolean {
  const storedHash = getSettingRaw(ctx, "api_token_hash");
  if (!storedHash || !candidate) return false;
  return hashApiToken(candidate.trim()) === storedHash;
}
