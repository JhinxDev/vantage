/** Turns the rows the browser extension scraped into listings. Unreadable rows are skipped. */
import type { RawEbaySearchListing } from "../collectors/ebay-hunts.js";
import { badRequest } from "./errors.js";
import { scrapedFee, scrapedHttpUrl, scrapedPrice, type Input } from "./validate.js";

const MAX_ROWS = 2000;

/** A list of rows from a request body. Missing means empty. */
export function rowList(body: Input, field: string): Input[] {
  const value = body[field];
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw badRequest(`${field} must be a list`);
  if (value.length > MAX_ROWS) throw badRequest(`${field} may hold at most ${MAX_ROWS} rows`);
  return value.map((row) => (row && typeof row === "object" ? (row as Input) : {}));
}

export function rowText(value: unknown): string | null {
  return typeof value === "string" ? value.slice(0, 1000) : null;
}

export function mapEbayListings(rows: Input[]): RawEbaySearchListing[] {
  const out: RawEbaySearchListing[] = [];
  for (const raw of rows) {
    const itemId = String(raw.itemId ?? raw.externalId ?? "").trim();
    if (!/^\d{9,15}$/.test(itemId)) continue;
    out.push({
      itemId,
      title: (rowText(raw.title) ?? "").trim(),
      url: scrapedHttpUrl(raw.url) ?? undefined,
      imageUrl: scrapedHttpUrl(raw.imageUrl),
      conditionLabel: rowText(raw.conditionLabel),
      listingType: raw.listingType === "auction" ? "auction" : "fixed",
      listedPrice: scrapedPrice(raw.listedPrice),
      shippingCost: scrapedFee(raw.shippingCost),
      importCharges: scrapedFee(raw.importCharges),
      isCrossBorder: typeof raw.isCrossBorder === "boolean" ? raw.isCrossBorder : undefined,
      sellerLocation: rowText(raw.sellerLocation),
      currency: rowText(raw.currency) ?? "CAD",
      isSoldComp: Boolean(raw.isSoldComp),
    });
  }
  return out;
}
