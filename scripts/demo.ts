/**
 * Fills an empty data folder with made-up products and 80 days of prices, so the app can be tried,
 * tested and photographed without a shop account.
 *
 *   npm run demo                                  http://localhost:4730, data in ./data-demo
 *   node --import tsx scripts/demo.ts <folder> --port 4731
 *
 * The demo never contacts a shop: every outgoing request answers "unavailable".
 */
import { existsSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { mock } from "node:test";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { VantageScheduler } from "../src/scheduler.js";
import { createVantageServer } from "../src/server.js";
import type { ItemBucket, Marketplace } from "../src/types.js";

const offline = (async () => new Response("", { status: 503 })) as typeof fetch;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface DemoItem {
  id: string;
  title: string;
  icon: string;
  bucket: ItemBucket;
  /** [days ago, listed price] from oldest to newest. The price holds until the next entry. */
  prices: Array<[number, number]>;
  /** Hours since the price was last confirmed. */
  age?: number;
  coupon?: number;
  target?: number;
  shipping?: number;
  soldOut?: boolean;
}

const ITEMS: DemoItem[] = [
  { id: "B0DEMO0001", icon: "headphones", bucket: "amazon_cart", title: "Northwind Quiet 45 Wireless Noise Cancelling Headphones, 40 Hour Battery, USB-C Fast Charge, Foldable, Midnight Black", prices: [[80, 329.99], [61, 299.99], [52, 329.99], [20, 279.99], [16, 329.99], [1, 219.99]] },
  { id: "B0DEMO0002", icon: "keyboard", bucket: "amazon_cart", title: "Harbour K75 Mechanical Keyboard, Hot-Swappable, Aluminium Frame, Tactile Switches", prices: [[80, 159], [40, 149], [30, 159], [3, 139]], coupon: 10 },
  { id: "B0DEMO0003", icon: "hard-drive", bucket: "amazon_saved", title: "Basalt P5 2TB NVMe SSD, PCIe 4.0, up to 7,100 MB/s, with Heatsink", prices: [[80, 189.99], [55, 174.99], [35, 199.99], [9, 184.99]] },
  { id: "B0DEMO0004", icon: "monitor", bucket: "amazon_saved", title: "Lumina 27 Inch 1440p IPS Monitor, 165 Hz, Height Adjustable Stand, Two HDMI and One DisplayPort", prices: [[70, 349.99], [44, 299.99], [38, 349.99]], age: 30 },
  { id: "B0DEMO0005", icon: "mouse", bucket: "amazon_saved", title: "Fathom Air Wireless Mouse, 58 g, 26K Sensor", prices: [[66, 129.99], [28, 109.99], [21, 129.99], [5, 119.99]], target: 95 },
  { id: "B0DEMO0006", icon: "lamp-desk", bucket: "amazon_saved", title: "Alder Desk Lamp with Wireless Charging, Dimmable, Warm to Cool White", prices: [[48, 64.99]], age: 110 },
  { id: "B0DEMO0007", icon: "router", bucket: "amazon_saved", title: "Meridian BE9300 Wi-Fi 7 Router, Tri-Band, Four 2.5G Ports, Quiet Fanless Design", prices: [[34, 289.99], [12, 309.99]], age: 96 },
  { id: "B0DEMO0008", icon: "cable", bucket: "amazon_saved", title: "Corda USB4 Cable 1 m, 40 Gbps, 240 W", prices: [[26, 24.99], [8, 19.99]], age: 5 },
  { id: "B0DEMO0009", icon: "coffee", bucket: "manual", title: "Brewhaus Pour Over Set, Glass Server 600 ml, Steel Filter", prices: [[60, 54.5], [31, 49.95], [18, 54.5]], soldOut: true },
  { id: "325000000010", icon: "camera", bucket: "ebay_watchlist", title: "Vantor 35mm f/1.8 Prime Lens, Excellent Condition", prices: [[25, 265], [10, 240]], shipping: 14.5 },
];

const PURCHASED: DemoItem = { id: "B0DEMO0011", icon: "backpack", bucket: "amazon_saved", title: "Trailhead 24L Commuter Backpack, Water Resistant, Laptop Sleeve", prices: [[50, 119], [22, 89]] };

async function picture(name: string): Promise<string> {
  const icon = (await import(`lucide-react/dist/esm/icons/${name}.mjs`).catch(
    () => import(`lucide-react/dist/esm/icons/${name}.js`),
  )) as { __iconNode?: Array<[string, Record<string, string>]>; __iconData?: { node: Array<[string, Record<string, string>]> } };
  const nodes = icon.__iconNode ?? icon.__iconData?.node ?? [];
  const shapes = nodes
    .map(([tag, { key: _key, ...attrs }]) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}/>`)
    .join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-6 -6 36 36" fill="none" stroke="#3b3550" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round">${shapes}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export async function seedDemo(dataDir: string): Promise<void> {
  const file = resolve(dataDir, "vantage.sqlite");
  if (existsSync(file)) throw new Error(`${file} already exists. The demo only fills an empty folder.`);

  const now = Date.now();
  mock.timers.enable({ apis: ["Date"], now: now - 81 * DAY });
  const db = new VantageDatabase({ dataDir, defaultRegion: "CA", defaultCurrency: "CAD" });
  const ids = new Map<string, number>();
  const all = [...ITEMS, PURCHASED];

  const times = [...Array.from({ length: 160 }, (_, step) => 80 * 24 - step * 12), 5, 2];
  for (const hoursAgo of times) {
    mock.timers.setTime(now - hoursAgo * HOUR);
    for (const item of all) {
      if (hoursAgo < (item.age ?? 2) || hoursAgo > item.prices[0][0] * 24) continue;
      const listed = item.prices.filter(([daysAgo]) => daysAgo * 24 >= hoursAgo).at(-1)?.[1];
      if (listed === undefined) continue;
      const marketplace: Marketplace = item.bucket === "ebay_watchlist" ? "ebay" : "amazon";
      const { item: saved } = db.upsertItem({
        marketplace,
        region: "CA",
        externalId: item.id,
        bucket: item.bucket,
        url: marketplace === "ebay" ? `https://www.ebay.ca/itm/${item.id}` : `https://www.amazon.ca/dp/${item.id}`,
        title: item.title,
        currency: "CAD",
        quantity: 1,
        listedPrice: listed,
        couponDiscount: item.coupon && hoursAgo <= 72 ? item.coupon : 0,
        shippingCost: item.shipping ?? 0,
        inStock: !(item.soldOut && hoursAgo < 96),
        isPrime: marketplace === "amazon",
        freshnessStatus: "extension_sync",
        snapshotSource: "extension",
      });
      ids.set(item.id, saved.id);
    }
    if (hoursAgo % 72 === 0 && hoursAgo > 0) {
      db.recordSyncEvent({ source: "extension", bucket: "amazon", itemsSeen: 9, itemsAdded: 0, itemsUpdated: 9, itemsArchived: 0, alertsSent: 0, status: "ok", detail: "2 in cart, 7 saved for later" });
    }
  }
  mock.timers.setTime(now - 2 * HOUR);

  const setImage = db.db.prepare("UPDATE tracked_items SET image_url = ? WHERE id = ?");
  for (const item of all) setImage.run(await picture(item.icon), ids.get(item.id) as number);
  for (const item of ITEMS) if (item.target) db.patchItem(ids.get(item.id) as number, { targetPrice: item.target });
  db.patchItem(ids.get(PURCHASED.id) as number, { status: "purchased" });

  const [drive, keyboard, mouse, lens] = await Promise.all(["hard-drive", "keyboard", "mouse", "camera"].map(picture));
  const PHOTOS = [null, drive, drive, drive, keyboard, mouse, null, null, null, null, null, lens, lens, lens, lens, lens];
  const listing = (n: number, title: string, price: number, extra: Record<string, unknown> = {}) => ({
    itemId: String(406000000000 + n),
    title,
    url: `https://www.ebay.ca/itm/${406000000000 + n}`,
    imageUrl: PHOTOS[n] ?? null,
    conditionLabel: "Brand New",
    listingType: "fixed" as const,
    listedPrice: price,
    shippingCost: 0,
    importCharges: 0,
    sellerLocation: "Toronto, Canada",
    currency: "CAD",
    isSoldComp: false,
    ...extra,
  });

  const scheduler = new VantageScheduler(db, { ...loadConfig({}), dataDir }, offline);
  await scheduler.ingestCrossMarketListings(ids.get("B0DEMO0003") as number, [
    listing(1, "Basalt P5 2TB NVMe SSD PCIe 4.0 with Heatsink New Sealed", 142),
    listing(2, "Basalt P5 2TB NVMe SSD PCIe 4.0 Heatsink", 156.5, { shippingCost: 9.99, conditionLabel: "Open box" }),
    listing(3, "Basalt P5 2TB NVMe PCIe 4.0 SSD", 149, { importCharges: 22.4, isCrossBorder: true, sellerLocation: "United States" }),
  ]);
  await scheduler.ingestCrossMarketListings(ids.get("B0DEMO0002") as number, [
    listing(4, "Harbour K75 Mechanical Keyboard Hot-Swappable Aluminium Tactile", 151, { shippingCost: 18 }),
  ]);
  await scheduler.ingestCrossMarketListings(ids.get("B0DEMO0005") as number, [
    listing(5, "Fathom Air Wireless Mouse 58 g 26K Sensor Used", 88, { conditionLabel: "Pre-Owned", shippingCost: 12 }),
  ]);

  db.createRadarRule({ name: "2 TB drives", keywords: ["2tb nvme", "2tb ssd"], excludeKeywords: ["enclosure"], maxPrice: 180, sources: ["rfd", "camel"], notifyDiscord: true });
  db.createRadarRule({ name: "Wi-Fi 7 gear", keywords: ["wi-fi 7", "wifi 7"], excludeKeywords: [], maxPrice: 300, sources: ["rfd"], notifyDiscord: false });
  const rule = db.listRadarRules()[0];
  for (const [key, title, price, votes, drop] of [
    ["demo-1", "Basalt P5 2TB NVMe SSD with Heatsink", 149.99, 84, 24],
    ["demo-2", "Granite S3 2TB SATA SSD", 119, 31, 18],
  ] as const) {
    db.upsertRadarDeal({ ruleId: rule.id, source: "rfd", externalKey: key, title, url: `https://forums.example.com/${key}`, merchant: "Example Store", imageUrl: drive, price, currency: "CAD", communityScore: votes, dropPct: drop, dealScore: 82 - votes % 20, reasons: [`${votes} votes`, `${drop}% off`] });
  }

  const hunt = db.createEbayHunt({ name: "Vantor 35mm lens", query: "vantor 35mm f1.8 lens", includeKeywords: ["35mm"], excludeKeywords: ["for parts", "broken"], canadaOnly: true, conditionFilter: "any", buyingFormat: "bin", targetPrice: 220, notifyDiscord: true });
  await scheduler.ingestEbayHuntListings(hunt.id, [
    listing(11, "Vantor 35mm f/1.8 Prime Lens with Caps", 189, { conditionLabel: "Pre-Owned" }),
    listing(12, "Vantor 35mm f/1.8 Lens Boxed", 255, { shippingCost: 12 }),
    listing(13, "Vantor 35mm f/1.8 Prime Lens Mint", 268),
    listing(14, "Vantor 35mm f/1.8 Prime", 249, { shippingCost: 15, conditionLabel: "Pre-Owned" }),
    listing(15, "Vantor 35mm f/1.8 Lens Tested", 262, { isSoldComp: true }),
  ]);

  const headphones = ids.get("B0DEMO0001") as number;
  db.recordAlertLog({ itemId: headphones, radarDealId: null, channel: "discord", title: ITEMS[0].title, effectivePrice: 279.99, currency: "CAD", dealScore: 81, triggerReason: "15% below its usual price", status: "sent", detail: null });
  db.recordAlertLog({ itemId: headphones, radarDealId: null, channel: "discord", title: ITEMS[0].title, effectivePrice: 219.99, currency: "CAD", dealScore: 88, triggerReason: "Lowest price in 79 days of tracking, 33% below usual", status: "sent", detail: null });
  db.recordAlertLog({ itemId: ids.get("B0DEMO0002") as number, radarDealId: null, channel: "discord", title: ITEMS[1].title, effectivePrice: 129, currency: "CAD", dealScore: 67, triggerReason: "19% below its usual price", status: "suppressed", detail: "Does not meet strict threshold (Score 67, tier strong)" });
  db.recordSyncEvent({ source: "extension", bucket: "amazon", itemsSeen: 9, itemsAdded: 0, itemsUpdated: 6, itemsArchived: 0, alertsSent: 1, status: "ok", detail: "2 in cart, 7 saved for later" });

  for (const table of ["cross_market_matches", "ebay_hunt_listings"]) {
    const setPhoto = db.db.prepare(`UPDATE ${table} SET image_url = ? WHERE external_id = ?`);
    PHOTOS.forEach((photo, n) => photo && setPhoto.run(photo, String(406000000000 + n)));
  }

  mock.timers.reset();
  db.close();
}

/** Serves a data folder without ever contacting a shop. Port 0 picks a free one. */
export async function startDemo(dataDir: string, port: number, fetchImpl: typeof fetch = offline) {
  const config = { ...loadConfig({}), dataDir, port, host: "127.0.0.1" };
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, fetchImpl);
  scheduler.start();
  const server = createVantageServer({ config, db, scheduler, fetchImpl });
  await new Promise<void>((ready) => server.listen(port, config.host, ready));
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    close: async () => {
      scheduler.stop();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      db.close();
    },
  };
}

if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { port: { type: "string", default: "4730" } },
  });
  const dataDir = resolve(positionals[0] ?? "data-demo");
  if (!existsSync(resolve(dataDir, "vantage.sqlite"))) await seedDemo(dataDir);
  console.log(`Vantage demo on ${(await startDemo(dataDir, Number(values.port))).url}`);
}
