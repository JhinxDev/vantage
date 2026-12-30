import type { VantageDatabase } from "../db.js";
import type { JobState, Marketplace, SyncEvent, TrackedItem } from "../types.js";

export type CheckOutcome = "ok" | "no_price" | "throttled" | "error";

/** Refusals in a row after which one shop is left alone for the rest of a cycle. */
const REFUSALS_PER_CYCLE = 3;
/** Items tried at a shop that refused last time, until it answers again. */
const CAUTIOUS_ATTEMPTS = 3;
const SHOP_NAMES: Record<Marketplace, string> = { amazon: "Amazon", ebay: "eBay" };
const SHOPS = Object.keys(SHOP_NAMES) as Marketplace[];

/** Never tried first, then the one that has waited longest. */
export function inCheckOrder(items: TrackedItem[]): TrackedItem[] {
  return [...items].sort((a, b) => (a.lastCheckedAt ?? "").localeCompare(b.lastCheckedAt ?? "") || a.id - b.id);
}

interface Shop {
  asked: number;
  refused: number;
  refusedInRow: number;
  answered: boolean;
}

export class CycleTally {
  private readonly shops = new Map<Marketplace, Shop>();
  confirmed = 0;
  noPrice = 0;
  failed = 0;
  skipped = 0;
  alertsSent = 0;

  constructor(private readonly cautious: ReadonlySet<Marketplace> = new Set()) {}

  private shop(name: Marketplace): Shop {
    let shop = this.shops.get(name);
    if (!shop) {
      shop = { asked: 0, refused: 0, refusedInRow: 0, answered: false };
      this.shops.set(name, shop);
    }
    return shop;
  }

  get asked(): number {
    return [...this.shops.values()].reduce((sum, shop) => sum + shop.asked, 0);
  }

  get refused(): number {
    return [...this.shops.values()].reduce((sum, shop) => sum + shop.refused, 0);
  }

  mayAsk(name: Marketplace): boolean {
    const shop = this.shop(name);
    if (shop.refusedInRow >= REFUSALS_PER_CYCLE) return false;
    return !(this.cautious.has(name) && !shop.answered && shop.asked >= CAUTIOUS_ATTEMPTS);
  }

  record(name: Marketplace, outcome: CheckOutcome): void {
    const shop = this.shop(name);
    shop.asked += 1;
    if (outcome === "throttled") {
      shop.refused += 1;
      shop.refusedInRow += 1;
    } else if (outcome === "error") {
      this.failed += 1;
    } else {
      shop.refusedInRow = 0;
      shop.answered = true;
      if (outcome === "ok") this.confirmed += 1;
      else this.noPrice += 1;
    }
  }

  private refusals(): Array<{ name: string; shop: Shop }> {
    return SHOPS.flatMap((key) => {
      const shop = this.shops.get(key);
      return shop && shop.refused > 0 ? [{ name: SHOP_NAMES[key], shop }] : [];
    });
  }

  /** The line shown while and after a cycle runs. */
  message(): string {
    if (this.asked === 0) return "No items to check";
    const parts = [`${this.confirmed} of ${this.asked} prices confirmed`];
    for (const { name, shop } of this.refusals()) parts.push(`${name} refused ${shop.refused}`);
    if (this.skipped > 0) parts.push(`${this.skipped} left for the next check`);
    return parts.join(", ");
  }

  event(): Pick<SyncEvent, "status" | "detail"> {
    const asked = this.asked;
    const status = asked > 0 && this.confirmed === 0 ? "error" : this.refused > 0 ? "partial" : "ok";
    const refusals = this.refusals().map(({ name, shop }) => {
      if (shop.refused < shop.asked) return `${name} refused ${shop.refused} of ${shop.asked} price checks`;
      return shop.asked === 1 ? `${name} refused the price check` : `${name} refused all ${shop.asked} price checks`;
    });
    if (refusals.length > 0) return { status, detail: refusals.join(". ") };
    const detail = status === "error" ? `No price could be read from ${asked} check${asked === 1 ? "" : "s"}` : null;
    return { status, detail };
  }
}

export interface PriceCycleHost {
  db: VantageDatabase;
  check(itemId: number): Promise<{ status: CheckOutcome | "not_found"; alertSent: boolean }>;
  /** For an item that is not checked this time. */
  sendHeldAlert(item: TrackedItem): Promise<boolean>;
  stopped(): boolean;
}

export async function runPriceCycle(host: PriceCycleHost, job: JobState, delayMs: number): Promise<void> {
  const { db } = host;
  const items = inCheckOrder(db.listItems({ status: "active" }));
  const tally = new CycleTally(new Set(SHOPS.filter((shop) => db.shopRefusalStreak(shop) > 0)));
  job.total = items.length;
  let first = true;

  for (const item of items) {
    if (host.stopped()) break;
    if (!tally.mayAsk(item.marketplace)) {
      tally.skipped += 1;
      try {
        if (await host.sendHeldAlert(item)) tally.alertsSent += 1;
      } catch (error) {
        console.error(`[vantage] held alert of item ${item.id} failed`, error);
      }
      continue;
    }
    if (!first && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, Math.round(delayMs * (0.7 + Math.random() * 0.6))));
    }
    first = false;

    try {
      const result = await host.check(item.id);
      if (result.status === "not_found") continue;
      tally.record(item.marketplace, result.status);
      if (result.alertSent) tally.alertsSent += 1;
    } catch (error) {
      console.error(`[vantage] price check of item ${item.id} failed`, error);
      tally.record(item.marketplace, "error");
    }
    job.done = tally.asked;
    job.updated = tally.confirmed;
    job.blocked = tally.refused;
    job.failed = tally.noPrice + tally.failed;
    job.alertsSent = tally.alertsSent;
    job.message = tally.message();
  }

  job.alertsSent = tally.alertsSent;
  job.message = tally.message();
  db.recordPriceCycle({
    source: "scheduler",
    bucket: "all",
    itemsSeen: tally.asked,
    itemsAdded: 0,
    itemsUpdated: tally.confirmed,
    itemsArchived: 0,
    alertsSent: tally.alertsSent,
    ...tally.event(),
  });
}
