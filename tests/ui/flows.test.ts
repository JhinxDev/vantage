/** Opens the built app in a real browser with demo data and uses it the way a person would. */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { type Browser, type BrowserContextOptions, chromium, type Page } from "playwright";
import { seedDemo, startDemo } from "../../scripts/demo.js";

const WEBHOOK = "https://discord.com/api/webhooks/123456789012345678/demo-token";
const PAGES = [
  "/", "/items", "/items/1", "/items?show=archived", "/compare", "/compare/3", "/find", "/find/radar", "/alerts",
  "/alerts?show=suppressed", "/settings/general", "/settings/alerts", "/settings/costs", "/settings/ebay",
  "/settings/extension", "/settings/agents", "/settings/activity", "/does-not-exist",
];
const SIZES = { desktop: [1440, 900], vertical: [1080, 1800], tablet: [768, 1024], phone: [390, 844] } as const;

let browser: Browser;
let dataDir: string;
let demo: Awaited<ReturnType<typeof startDemo>>;
const discordCalls: string[] = [];

/** Shops are "unavailable"; Discord accepts everything. */
const fakeFetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith("https://discord.com/")) {
    discordCalls.push(url);
    return new Response(null, { status: 204 });
  }
  return new Response("", { status: 503 });
}) as typeof fetch;

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "vantage-ui-"));
  await seedDemo(dataDir);
  demo = await startDemo(dataDir, 0, fakeFetch);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await demo?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function open(path: string, options: BrowserContextOptions = {}, theme = "dark"): Promise<{ page: Page; problems: string[] }> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options });
  await context.addInitScript((value) => localStorage.getItem("vantage-theme") ?? localStorage.setItem("vantage-theme", value), theme);
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    // A refused form is expected in some flows and is checked there by its message.
    if (message.type() === "error" && !message.text().includes("status of 400")) problems.push(message.text());
  });
  await page.goto(demo.url + path, { waitUntil: "networkidle" });
  return { page, problems };
}

const read = async (path: string) => (await fetch(demo.url + path)).json() as Promise<any>;
const toast = (page: Page, text: string | RegExp) => page.getByText(text).last().waitFor();

describe("every page", { concurrency: 4 }, () => {
  for (const [size, [width, height]] of Object.entries(SIZES)) {
    for (const theme of ["dark", "light"]) {
      test(`${size}, ${theme}: loads clean, fits, and is readable`, async () => {
        const { page, problems } = await open("/", { viewport: { width, height } }, theme);
        for (const path of PAGES) {
          await page.goto(demo.url + path, { waitUntil: "networkidle" });
          const found = await page.evaluate(() => {
            const visible = [...document.querySelectorAll<HTMLElement>("body *")].filter((el) => el.offsetParent !== null);
            const withText = visible.filter((el) => [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent?.trim()));
            return {
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              small: withText.filter((el) => Number.parseFloat(getComputedStyle(el).fontSize) < 12).map((el) => el.textContent),
              monospace: withText.filter((el) => !el.closest("pre") && /mono/i.test(getComputedStyle(el).fontFamily)).map((el) => el.textContent),
              nameless: visible
                .filter((el) => el.matches("button, a[href], select, input"))
                .filter((el) => !(el.textContent?.trim() || el.getAttribute("aria-label") || (el as HTMLInputElement).labels?.length))
                .map((el) => el.outerHTML.slice(0, 120)),
              heading: document.querySelectorAll("h1, main h2").length,
            };
          });
          assert.ok(found.overflow <= 0, `${path} is ${found.overflow}px too wide`);
          assert.deepEqual(found.small, [], `${path} has text below 12px`);
          assert.deepEqual(found.monospace, [], `${path} uses monospace text`);
          assert.deepEqual(found.nameless, [], `${path} has controls without a name`);
        }
        assert.deepEqual(problems, []);
        await page.context().close();
      });
    }
  }
});

test("search opens an item from the keyboard, and back returns", async () => {
  const { page, problems } = await open("/");
  await page.keyboard.press("Control+k");
  await page.keyboard.type("harbour");
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/items\/\d+/);
  await page.getByRole("heading", { name: /Harbour K75/ }).waitFor();
  await page.goBack();
  await page.getByRole("heading", { name: "Overview" }).waitFor();
  assert.deepEqual(problems, []);
  await page.context().close();
});

test("a hidden deal leaves the overview", async () => {
  const { page } = await open("/");
  const list = page.locator("section", { has: page.getByRole("heading", { name: "Worth buying now" }) });
  const before = await list.getByRole("listitem").count();
  await list.getByRole("button", { name: "Hide until it drops further" }).last().click();
  await toast(page, "Hidden until the price drops further.");
  await assert.doesNotReject(page.waitForFunction((count) => {
    const heading = [...document.querySelectorAll("h2")].find((el) => el.textContent === "Worth buying now");
    return heading?.closest("section")?.querySelectorAll("li").length === count;
  }, before - 1));
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await list.getByRole("listitem").count(), before - 1);
  await page.context().close();
});

test("an item can be tuned, bought, archived, brought back and deleted", async () => {
  const { page, problems } = await open("/items/8");
  const target = page.getByLabel("Target price");
  await target.fill("-4");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Enter a price above 0").waitFor();
  await target.fill("49,50");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await toast(page, /Alert set at/);
  assert.equal((await read("/api/items/8")).item.targetPrice, 49.5);

  await page.getByLabel("Also alert me about").selectOption("muted");
  await toast(page, "Saved.");
  await page.getByRole("button", { name: "7 days" }).click();
  await page.getByRole("button", { name: "Turn alerts back on" }).click();
  await page.getByRole("button", { name: "30 days", exact: true }).last().waitFor();

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "I bought this" }).click();
  await toast(page, "Marked as bought.");
  assert.equal((await read("/api/items/8")).item.status, "purchased");
  await page.getByRole("button", { name: "Undo" }).click();
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 30 && (await read("/api/items/8")).item.status !== "active"; i += 1) await page.waitForTimeout(100);
    assert.equal((await read("/api/items/8")).item.status, "active");
  });

  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await toast(page, "Archived.");
  await page.goto(`${demo.url}/items?show=archived`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /Alder Desk Lamp/ }).click();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete with history" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await toast(page, "Item and its price history deleted.");
  assert.equal((await fetch(`${demo.url}/api/items/8`)).status, 404);
  assert.deepEqual(problems.filter((text) => !text.includes("404")), []);
  await page.context().close();
});

test("archiving offers Undo even when the item leaves the page first", async () => {
  const { page } = await open("/items");
  // The list answers before the overview, so the archived item's page is gone when the action ends.
  await page.route("**/api/overview", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 600));
    await route.continue();
  });
  const active = async () => (await read("/api/items?status=active")).items.length;
  const count = await active();
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await toast(page, "Archived.");
  assert.equal(await active(), count - 1);
  await page.getByRole("button", { name: "Undo" }).click();
  for (let i = 0; i < 30 && (await active()) !== count; i += 1) await page.waitForTimeout(100);
  assert.equal(await active(), count);
  await page.context().close();
});

test("price history has ranges, exact values and a list", async () => {
  const { page } = await open("/items/1");
  await page.getByRole("button", { name: "30 days", exact: true }).first().click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await page.getByRole("img", { name: /Price over time/ }).hover({ position: { x: 200, y: 100 } });
  await page.locator("[role=status]", { hasText: "$" }).first().waitFor();
  await page.getByRole("button", { name: "Show as a list" }).click();
  assert.ok((await page.getByRole("row").count()) >= 6);
  await page.context().close();
});

test("tracking a link checks the address first", async () => {
  const { page } = await open("/");
  await page.getByRole("button", { name: "Track an item" }).click();
  await page.getByLabel("Link", { exact: true }).fill("https://example.com/thing");
  await page.getByRole("button", { name: "Track item" }).click();
  await page.getByText("Paste the address of an Amazon or eBay product page.").waitFor();
  await page.getByLabel("Link", { exact: true }).fill("https://www.amazon.ca/dp/B0DEMO0099");
  await page.getByRole("button", { name: "Track item" }).click();
  await page.waitForURL(/\/items\/\d+/);
  await page.context().close();
});

test("a comparison can be narrowed and its offers sorted out", async () => {
  const { page, problems } = await open("/compare?show=ebay");
  await page.getByRole("heading", { name: /less on eBay/ }).waitFor();
  const offers = page.getByRole("button", { name: "Not the same product, hide it" });
  const before = await offers.count();
  await offers.last().click();
  await toast(page, "Offer hidden.");
  await page.getByRole("button", { name: "Undo" }).click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('[aria-label="Not the same product, hide it"]').length === count,
    before,
  );
  await page.getByRole("button", { name: "Edit search" }).click();
  await page.getByRole("textbox", { name: "Search for" }).fill("");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByText("Enter what to search for.").waitFor();
  await page.getByRole("button", { name: "Use Amazon title" }).click();
  await toast(page, /taken from the Amazon title/);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await toast(page, "Search saved.");
  await page.getByRole("button", { name: "Track this offer" }).first().click();
  await toast(page, "Now tracking this offer.");
  await page.getByRole("button", { name: "Compare all" }).click();
  await toast(page, /waiting/);
  assert.deepEqual(problems, []);
  await page.context().close();
});

test("a hunt can be created, edited, paused and deleted", async () => {
  const { page, problems } = await open("/find");
  await page.getByRole("button", { name: "New hunt" }).click();
  await page.getByRole("button", { name: "Create hunt" }).click();
  await page.getByText("Enter what to search for.").waitFor();
  await page.getByRole("textbox", { name: "Search for" }).fill("harbour k75 keyboard");
  await page.getByLabel("Target price, optional").fill("90");
  await page.getByRole("button", { name: "Create hunt" }).click();
  await page.waitForURL(/\/find\/hunts\/\d+/);
  await page.getByRole("heading", { name: "harbour k75 keyboard" }).waitFor();
  const more = page.getByRole("button", { name: "More actions" });
  await more.click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await page.getByLabel("Name, optional").fill("Desk keyboard");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("heading", { name: "Desk keyboard" }).waitFor();
  await more.click();
  await page.getByRole("menuitem", { name: "Pause" }).click();
  await toast(page, "Hunt paused.");
  await more.click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await toast(page, "Hunt deleted.");
  assert.equal((await read("/api/hunts/ebay")).hunts.length, 1);
  assert.deepEqual(problems.filter((text) => !text.includes("404")), []);
  await page.context().close();
});

test("a radar rule finds deals that can be kept or hidden", async () => {
  const { page, problems } = await open("/find/radar");
  await page.getByRole("button", { name: "New rule" }).click();
  await page.getByRole("button", { name: "Monitors" }).click();
  await page.getByLabel("Highest price").fill("abc");
  await page.getByRole("button", { name: "Create rule" }).click();
  await page.getByText("Enter a number, or leave it empty.").waitFor();
  await page.getByLabel("Highest price").fill("400");
  await page.getByRole("button", { name: "Create rule" }).click();
  await toast(page, /Rule created/);
  await page.getByRole("button", { name: "Actions for Monitors" }).click();
  await page.getByRole("menuitem", { name: "Pause" }).click();
  await toast(page, "Rule paused.");
  await page.getByRole("button", { name: "Actions for Monitors" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await toast(page, "Rule deleted.");
  await page.getByRole("button", { name: "Hide this deal" }).first().click();
  await toast(page, "Deal hidden.");
  await page.getByRole("button", { name: "Undo" }).click();
  await page.getByRole("button", { name: "Hide this deal" }).nth(1).waitFor();
  assert.deepEqual(problems, []);
  await page.context().close();
});

test("settings are kept", async () => {
  const { page, problems } = await open("/settings/general");
  await page.getByRole("button", { name: "Light" }).click();
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "light");

  await page.getByRole("link", { name: "Taxes and fees" }).click();
  await page.getByRole("combobox", { name: "Sales tax" }).selectOption("CUSTOM");
  await page.getByLabel("Rate in %").fill("9,5");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await toast(page, /worked out again/);
  assert.equal((await read("/api/settings")).settings.effectiveTaxRatePct, 9.5);

  await page.getByRole("navigation", { name: "Settings" }).getByRole("link", { name: "Alerts" }).click();
  await page.getByLabel("Webhook address").fill("https://example.com/hook");
  await page.getByRole("button", { name: "Connect" }).click();
  await page.getByText("This is not a Discord webhook.").waitFor();
  assert.equal((await read("/api/settings")).settings.discordWebhookConfigured, false);
  await page.getByLabel("Webhook address").fill(WEBHOOK);
  await page.getByRole("button", { name: "Connect" }).click();
  await toast(page, "Discord is connected.");
  await page.getByRole("button", { name: "Send a test" }).click();
  await toast(page, /Test alert sent/);
  assert.equal(discordCalls.length, 1);
  await page.getByRole("switch", { name: /Quiet hours/ }).click();
  await page.getByLabel("From").fill("22:30");
  await page.getByLabel("Until").focus();
  await toast(page, "Saved.");
  await page.getByRole("button", { name: "Disconnect" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Disconnect" }).click();
  await toast(page, "Discord is disconnected.");

  await page.getByRole("link", { name: "Browser extension" }).click();
  await page.getByRole("button", { name: "Create a token" }).click();
  await page.getByText("It is shown only this once.").waitFor();
  assert.equal((await read("/api/settings")).settings.apiTokenConfigured, true);
  assert.equal((await fetch(`${demo.url}/api/extension/download`)).status < 500, true);
  assert.deepEqual(problems, []);
  await page.context().close();
});

test("checking all prices runs in the background and reports back", async () => {
  const { page, problems } = await open("/items");
  await page.getByRole("button", { name: "Check prices" }).click();
  await page.waitForFunction(async () => {
    const { jobs } = await (await fetch("/api/jobs")).json();
    return jobs.some((job: { kind: string; status: string }) => job.kind === "price_refresh" && job.status !== "running");
  }, undefined, { timeout: 45_000 });
  await page.getByRole("button", { name: "Check prices" }).waitFor();
  const { items } = await read("/api/items?status=active");
  assert.ok(items.filter((item: any) => item.trackingDays > 0).every((item: any) => item.effectivePrice > 0), "a refused check must keep the last price");
  assert.deepEqual(problems, []);
  await page.context().close();
});
