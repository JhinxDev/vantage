import { roundMoney } from "./scoring.js";
import type {
  AmazonAllInBreakdown,
  AppSettings,
  CanadianProvinceCode,
  EbayAllInBreakdown,
  TaxProfile,
  TrackedItem,
} from "./types.js";

export interface ProvinceTaxSpec {
  code: Exclude<CanadianProvinceCode, "CUSTOM">;
  name: string;
  ratePct: number;
  label: string;
}

export const CANADIAN_TAX_RATES: Record<Exclude<CanadianProvinceCode, "CUSTOM">, ProvinceTaxSpec> = {
  AB: { code: "AB", name: "Alberta", ratePct: 5, label: "AB 5% GST" },
  BC: { code: "BC", name: "British Columbia", ratePct: 12, label: "BC 12% GST+PST" },
  MB: { code: "MB", name: "Manitoba", ratePct: 12, label: "MB 12% GST+RST" },
  NB: { code: "NB", name: "New Brunswick", ratePct: 15, label: "NB 15% HST" },
  NL: { code: "NL", name: "Newfoundland & Labrador", ratePct: 15, label: "NL 15% HST" },
  NS: { code: "NS", name: "Nova Scotia", ratePct: 14, label: "NS 14% HST" },
  NT: { code: "NT", name: "Northwest Territories", ratePct: 5, label: "NT 5% GST" },
  NU: { code: "NU", name: "Nunavut", ratePct: 5, label: "NU 5% GST" },
  ON: { code: "ON", name: "Ontario", ratePct: 13, label: "ON 13% HST" },
  PE: { code: "PE", name: "Prince Edward Island", ratePct: 15, label: "PE 15% HST" },
  QC: { code: "QC", name: "Quebec", ratePct: 14.975, label: "QC 14.975% GST+QST" },
  SK: { code: "SK", name: "Saskatchewan", ratePct: 11, label: "SK 11% GST+PST" },
  YT: { code: "YT", name: "Yukon", ratePct: 5, label: "YT 5% GST" },
};

export function normalizeProvinceCode(
  raw: string | null | undefined,
  fallback: CanadianProvinceCode = "ON",
): CanadianProvinceCode {
  const upper = String(raw ?? "").trim().toUpperCase();
  if (upper === "CUSTOM") return "CUSTOM";
  if (upper in CANADIAN_TAX_RATES) {
    return upper as Exclude<CanadianProvinceCode, "CUSTOM">;
  }
  return fallback;
}

export function resolveTaxProfile(settings: {
  taxProvince: CanadianProvinceCode;
  customTaxRatePct: number | null;
}): TaxProfile {
  const province = normalizeProvinceCode(settings.taxProvince, "ON");
  if (province === "CUSTOM") {
    const rawRate = settings.customTaxRatePct;
    const ratePct =
      rawRate !== null && Number.isFinite(rawRate) && rawRate >= 0 && rawRate <= 35
        ? Math.round(rawRate * 1000) / 1000
        : 0;
    return {
      province: "CUSTOM",
      ratePct,
      label: `Custom ${ratePct}% tax`,
    };
  }
  const spec = CANADIAN_TAX_RATES[province];
  return {
    province: spec.code,
    ratePct: spec.ratePct,
    label: spec.label,
  };
}

export type TaxFeeSettingsInput = Pick<
  AppSettings,
  "taxProvince" | "customTaxRatePct" | "applyTaxOnEbay" | "ebayImportFeePct" | "amazonNonPrimeShipping"
>;

export function computeAmazonAllIn(
  item: Pick<
    TrackedItem,
    "listedPrice" | "couponDiscount" | "shippingCost" | "effectivePrice" | "isPrime" | "median90d" | "camelAvg90d"
  >,
  settings: TaxFeeSettingsInput,
): AmazonAllInBreakdown {
  const tax = resolveTaxProfile(settings);
  const couponDiscount =
    Number.isFinite(item.couponDiscount) && item.couponDiscount > 0 ? roundMoney(item.couponDiscount) : 0;

  let subtotal: number | null = null;
  if (item.listedPrice !== null && Number.isFinite(item.listedPrice) && item.listedPrice >= 0) {
    subtotal = roundMoney(Math.max(0, item.listedPrice - couponDiscount));
  } else if (item.effectivePrice !== null && Number.isFinite(item.effectivePrice) && item.effectivePrice >= 0) {
    subtotal = roundMoney(item.effectivePrice);
  }

  let shipping = 0;
  if (subtotal !== null) {
    if (Number.isFinite(item.shippingCost) && item.shippingCost > 0) {
      shipping = roundMoney(item.shippingCost);
    } else if (!item.isPrime && subtotal < 35) {
      const fallbackShip =
        Number.isFinite(settings.amazonNonPrimeShipping) && settings.amazonNonPrimeShipping >= 0
          ? settings.amazonNonPrimeShipping
          : 0;
      shipping = roundMoney(fallbackShip);
    }
  }

  const taxableBase = subtotal !== null ? subtotal + shipping : null;
  const estimatedTax = taxableBase !== null ? roundMoney((taxableBase * tax.ratePct) / 100) : 0;
  const allInPrice = taxableBase !== null ? roundMoney(taxableBase + estimatedTax) : null;

  const refBaseRaw = item.median90d ?? item.camelAvg90d ?? item.effectivePrice;
  let normalReferenceAllIn: number | null = null;
  if (refBaseRaw !== null && Number.isFinite(refBaseRaw) && refBaseRaw > 0) {
    const refShip = item.isPrime || refBaseRaw >= 35 ? 0 : Math.max(0, settings.amazonNonPrimeShipping || 0);
    const refTaxable = refBaseRaw + refShip;
    normalReferenceAllIn = roundMoney(refTaxable + (refTaxable * tax.ratePct) / 100);
  }

  return {
    listedPrice: item.listedPrice !== null && Number.isFinite(item.listedPrice) ? roundMoney(item.listedPrice) : null,
    couponDiscount,
    subtotal,
    shipping,
    estimatedTax,
    taxRatePct: tax.ratePct,
    allInPrice,
    normalReferenceAllIn,
  };
}

export function computeEbayAllIn(
  listing: {
    listedPrice: number;
    shippingCost?: number;
    importCharges?: number;
    isCrossBorder?: boolean;
  },
  settings: TaxFeeSettingsInput,
): EbayAllInBreakdown {
  const tax = resolveTaxProfile(settings);
  const listedPrice = roundMoney(Math.max(0, listing.listedPrice));
  const shipping =
    listing.shippingCost !== undefined && Number.isFinite(listing.shippingCost) && listing.shippingCost > 0
      ? roundMoney(listing.shippingCost)
      : 0;

  let importCharges = 0;
  if (listing.importCharges !== undefined && Number.isFinite(listing.importCharges) && listing.importCharges > 0) {
    importCharges = roundMoney(listing.importCharges);
  } else if (
    listing.isCrossBorder &&
    Number.isFinite(settings.ebayImportFeePct) &&
    settings.ebayImportFeePct > 0
  ) {
    const bufferPct = Math.min(35, Math.max(0, settings.ebayImportFeePct));
    importCharges = roundMoney((listedPrice * bufferPct) / 100);
  }

  const taxRatePct = settings.applyTaxOnEbay ? tax.ratePct : 0;
  const taxableBase = listedPrice + shipping;
  const estimatedTax = taxRatePct > 0 ? roundMoney((taxableBase * taxRatePct) / 100) : 0;
  const allInPrice = roundMoney(taxableBase + importCharges + estimatedTax);

  return {
    listedPrice,
    shipping,
    importCharges,
    estimatedTax,
    taxRatePct,
    allInPrice,
  };
}
