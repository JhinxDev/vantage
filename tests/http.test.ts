import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingHttpHeaders, type OutgoingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { loadConfig } from "../src/config.js";
import { VantageDatabase } from "../src/db.js";
import { VantageScheduler } from "../src/scheduler.js";
import { createVantageServer } from "../src/server.js";

const productPage = `<html><span id="productTitle">Sample Desk Lamp</span><div id="corePriceDisplay_desktop_feature_div"><span class="a-offscreen">$49.99</span></div></html>`;

const fakeFetch: typeof fetch = async (input) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("amazon.ca/dp/")) return new Response(productPage, { status: 200 });
  if (url.includes("api.ebay.com/identity")) return Response.json({ access_token: "test", expires_in: 7200 });
  if (url.includes("api.ebay.com/buy/browse")) return Response.json({ itemSummaries: [] });
  return new Response("", { status: 404 });
};

async function startServer(
  t: TestContext,
  { fetchImpl = fakeFetch, webDistDir }: { fetchImpl?: typeof fetch; webDistDir?: string } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "vantage-http-test-"));
  const config = loadConfig({ VANTAGE_DATA_DIR: dir, VANTAGE_DEFAULT_REGION: "CA" });
  const db = new VantageDatabase(config);
  const scheduler = new VantageScheduler(db, config, fetchImpl);
  const server = createVantageServer({
    config,
    db,
    scheduler,
    fetchImpl,
    webDistDir: webDistDir ?? join(dir, "no-web"),
    extensionZipPath: join(dir, "missing.zip"),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  t.after(async () => {
    scheduler.stop();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${port}`;

  async function call(path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await res.text();
    let data: any = text;
    try {
      data = JSON.parse(text);
    } catch {
      // Not JSON.
    }
    return { status: res.status, headers: res.headers, data };
  }

  return { dir, config, db, scheduler, server, port, base, call };
}

interface RawAnswer {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

/** Sends the path exactly as written and leaves the body compressed. */
function raw(
  port: number,
  path: string,
  { method = "GET", headers = {} as OutgoingHttpHeaders, chunks = [] as Array<string | Buffer> } = {},
): Promise<RawAnswer> {
  return new Promise((resolve, reject) => {
    let answered = false;
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers, agent: false }, (res) => {
      answered = true;
      const parts: Buffer[] = [];
      res.on("data", (part) => parts.push(part));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts) }));
    });
    // A refused upload may see the socket close while it is still writing.
    req.on("error", (error) => {
      if (!answered) reject(error);
    });
    for (const chunk of chunks) req.write(chunk);
    req.end();
  });
}

const rule = { name: "Lamps", keywords: ["lamp"] };

test("writes from other websites are refused, everything else passes", async (t) => {
  const app = await startServer(t);
  const { token } = app.db.rotateApiToken();
  const post = (headers: Record<string, string>) => app.call("/api/radar/rules", "POST", rule, headers);

  for (const headers of [
    { "sec-fetch-site": "cross-site", origin: "https://other.example.net" },
    { "sec-fetch-site": "same-site" },
    { origin: "https://other.example.net" },
    { origin: "null" },
  ] as Array<Record<string, string>>) {
    const refused = await post(headers);
    assert.equal(refused.status, 403, JSON.stringify(headers));
    assert.equal(refused.data.code, "forbidden");
  }
  assert.equal(app.db.listRadarRules().length, 0);

  for (const headers of [
    { "sec-fetch-site": "same-origin" },
    { "sec-fetch-site": "none" },
    { origin: app.base },
    { origin: "https://deals.example.com", "x-forwarded-host": "deals.example.com" },
    { origin: "https://deals.example.com", "x-forwarded-host": "deals.example.com:443" },
    { "sec-fetch-site": "cross-site", authorization: `Bearer ${token}` },
    {},
  ] as Array<Record<string, string>>) {
    assert.equal((await post(headers)).status, 201, JSON.stringify(headers));
  }

  const cross = { "sec-fetch-site": "cross-site" };
  const id = app.db.listRadarRules()[0].id;
  assert.equal((await app.call(`/api/radar/rules/${id}`, "PATCH", { enabled: false }, cross)).status, 403);
  assert.equal((await app.call(`/api/radar/rules/${id}`, "DELETE", undefined, cross)).status, 403);
  assert.equal((await app.call("/api/settings", "PUT", { cooldownHours: 5 }, cross)).status, 403);
  assert.equal((await app.call("/api/settings/token", "POST", undefined, cross)).status, 403);
  assert.equal(app.db.verifyApiToken(token), true);

  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  assert.equal((await app.call("/mcp", "POST", ping, cross)).status, 403);
  assert.equal((await app.call("/mcp", "DELETE", undefined, cross)).status, 403);
  assert.equal((await app.call("/mcp", "POST", ping)).status, 200);

  const plain = await app.call("/api/radar/rules", "POST", JSON.stringify(rule), {
    "content-type": "text/plain",
    "sec-fetch-site": "same-origin",
  });
  assert.equal(plain.status, 400);
  assert.match(plain.data.error, /content-type/);
});

test("extension origins reach only the extension routes, with their token rules", async (t) => {
  const app = await startServer(t);
  const { token } = app.db.rotateApiToken();
  const origin = "chrome-extension://abcdefghijklmnop";
  const browser = { origin, "sec-fetch-site": "cross-site" };
  const authed = { ...browser, authorization: `Bearer ${token}` };

  const health = await app.call("/api/health", "GET", undefined, browser);
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), origin);

  assert.equal((await app.call("/api/sync/amazon", "POST", { cart: [] }, browser)).status, 401);
  assert.equal((await app.call("/api/sync/amazon", "POST", { cart: [] }, authed)).status, 200);
  assert.equal((await app.call("/api/items", "POST", { url: "https://www.amazon.ca/dp/B0SAMPLE01" }, browser)).status, 401);
  assert.equal((await app.call("/api/compare/queue", "GET", undefined, browser)).status, 401);
  assert.equal((await app.call("/api/compare/queue", "GET", undefined, authed)).status, 200);

  assert.equal((await app.call("/api/settings", "GET", undefined, browser)).status, 403);
  assert.equal((await app.call("/api/settings", "PUT", {}, browser)).status, 403);
  assert.equal((await app.call("/api/items", "GET", undefined, browser)).status, 403);
  assert.equal((await app.call("/api/settings", "GET", undefined, authed)).status, 200);

  const preflight = await raw(app.port, "/api/sync/amazon", { method: "OPTIONS", headers: { origin } });
  assert.equal(preflight.status, 204);
  assert.match(String(preflight.headers["access-control-allow-headers"]), /x-vantage-extension/);
  const webPreflight = await raw(app.port, "/api/sync/amazon", {
    method: "OPTIONS",
    headers: { origin: "https://other.example.net" },
  });
  assert.equal(webPreflight.headers["access-control-allow-origin"], undefined);
});

test("bad values get 400 and a message that names the field", async (t) => {
  const app = await startServer(t);
  const item = app.db.upsertItem({
    marketplace: "amazon",
    region: "CA",
    externalId: "B0SAMPLE01",
    bucket: "amazon_cart",
    url: "https://www.amazon.ca/dp/B0SAMPLE01",
    title: "Sample Desk Lamp",
    currency: "CAD",
    listedPrice: 50,
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
  }).item;
  const ruleId = (await app.call("/api/radar/rules", "POST", rule)).data.rule.id;
  const huntId = (await app.call("/api/hunts/ebay", "POST", { query: "sample lamp" })).data.hunt.id;
  const { token } = app.db.rotateApiToken();
  const auth = { authorization: `Bearer ${token}` };

  const itemPath = `/api/items/${item.id}`;
  const cases: Array<[string, string, unknown, RegExp]> = [
    ["PATCH", itemPath, { sensitivity: "loud" }, /sensitivity.*strict/],
    ["PATCH", itemPath, { bucket: null }, /bucket.*amazon_cart/],
    ["PATCH", itemPath, { status: "gone" }, /status.*active/],
    ["PATCH", itemPath, { targetPrice: -5 }, /targetPrice/],
    ["PATCH", itemPath, { targetPrice: "-$5" }, /targetPrice/],
    ["PATCH", itemPath, { targetPrice: "cheap" }, /targetPrice/],
    ["PATCH", itemPath, { snoozeDays: -1 }, /snoozeDays/],
    ["PATCH", itemPath, { snoozedUntil: "some day" }, /snoozedUntil/],
    ["PATCH", itemPath, { dismissDeal: "yes" }, /dismissDeal/],
    ["POST", "/api/items", {}, /url/],
    ["POST", "/api/items", { url: "https://deals.example.com/lamp" }, /url/],
    ["POST", "/api/items", { url: "ftp://www.amazon.ca/dp/B0SAMPLE01" }, /url/],
    ["POST", "/api/items", { url: "https://www.amazon.ca/dp/B0SAMPLE01", bucket: "shelf" }, /bucket/],
    ["POST", "/api/radar/rules", { name: "x" }, /keywords/],
    ["PATCH", `/api/radar/rules/${ruleId}`, { sources: ["news"] }, /sources.*rfd/],
    ["PATCH", `/api/radar/rules/${ruleId}`, { minDropPct: 500 }, /minDropPct/],
    ["PATCH", `/api/radar/rules/${ruleId}`, { maxPrice: {} }, /maxPrice/],
    ["PATCH", `/api/radar/rules/${ruleId}`, { keywords: [] }, /keywords/],
    ["PATCH", `/api/radar/rules/${ruleId}`, { name: "  " }, /name/],
    ["PATCH", `/api/radar/rules/${ruleId}`, { enabled: "false" }, /enabled/],
    ["PATCH", "/api/radar/deals/1", { status: "bought" }, /status.*tracked/],
    ["POST", "/api/hunts/ebay", {}, /query/],
    ["POST", "/api/hunts/ebay", { query: "lamp", conditionFilter: "mint" }, /conditionFilter.*open_box/],
    ["PATCH", `/api/hunts/ebay/${huntId}`, { buyingFormat: "raffle" }, /buyingFormat/],
    ["PATCH", `/api/hunts/ebay/${huntId}`, { query: "x".repeat(300) }, /query/],
    ["PATCH", "/api/hunts/ebay/listings/1", { status: "sold" }, /status/],
    ["PATCH", "/api/compare/matches/1", { status: "sold" }, /status/],
    ["PATCH", `/api/compare/${item.id}`, { query: "" }, /query/],
    ["PATCH", `/api/compare/${item.id}`, { includeKeywords: [{}] }, /includeKeywords/],
    ["PUT", "/api/settings", { cooldownHours: 0 }, /cooldownHours/],
    ["PUT", "/api/settings", { cooldownHours: "often" }, /cooldownHours/],
    ["PUT", "/api/settings", { quietHoursStart: "25:00" }, /quietHoursStart.*HH:MM/],
    ["PUT", "/api/settings", { quietHoursEnabled: "yes" }, /quietHoursEnabled/],
    ["PUT", "/api/settings", { taxProvince: "XX" }, /taxProvince.*ON/],
    ["PUT", "/api/settings", { defaultRegion: "ZZ" }, /defaultRegion.*CA/],
    ["PUT", "/api/settings", { defaultSensitivity: "all" }, /defaultSensitivity/],
    ["PUT", "/api/settings", { customTaxRatePct: 80 }, /customTaxRatePct/],
    ["PUT", "/api/settings", { amazonNonPrimeShipping: -2 }, /amazonNonPrimeShipping/],
    ["PUT", "/api/settings", { discordWebhookUrl: "https://deals.example.com/hook" }, /discordWebhookUrl/],
    ["POST", "/api/alerts/test", { webhookUrl: "https://deals.example.com/hook" }, /Webhook URL/],
    ["POST", "/api/sync/amazon", { cart: {} }, /cart/],
    ["POST", "/api/sync/amazon", { complete: { cart: "yes" } }, /complete\.cart/],
    ["POST", "/api/sync/amazon", { region: "ZZ" }, /region/],
    ["GET", "/api/items?bucket=shelf", undefined, /bucket/],
    ["GET", "/api/items?include=all", undefined, /include.*trend/],
    ["GET", "/api/alerts?limit=500", undefined, /limit.*200/],
    ["GET", "/api/alerts?status=lost", undefined, /status/],
    ["GET", "/api/alerts?itemId=abc", undefined, /itemId/],
    ["GET", "/api/radar/deals?status=old", undefined, /status/],
    ["GET", "/api/compare?winner=me", undefined, /winner/],
    ["PUT", "/api/settings", "{not json", /JSON/],
    ["PATCH", itemPath, "[1]", /JSON object/],
  ];
  for (const [method, path, body, message] of cases) {
    const res = await app.call(path, method, body, auth);
    const label = `${method} ${path} ${JSON.stringify(body)}`;
    assert.equal(res.status, 400, label);
    assert.equal(res.data.code, "bad_request", label);
    assert.match(res.data.error, message, label);
  }

  // Unknown fields are ignored, prices of 0 mean none, price text still works.
  const patched = await app.call(`/api/radar/rules/${ruleId}`, "PATCH", { maxPrice: 0, id: 999, colour: "red" });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.rule.id, ruleId);
  assert.equal(patched.data.rule.maxPrice, null);
  assert.equal((await app.call(itemPath, "PATCH", { targetPrice: "$1,299.99" })).data.item.targetPrice, 1299.99);
  assert.equal((await app.call(itemPath, "PATCH", { targetPrice: 0 })).data.item.targetPrice, null);
  const settings = await app.call("/api/settings", "PUT", { quietHoursStart: "22:15", taxProvince: "qc" });
  assert.equal(settings.data.settings.quietHoursStart, "22:15");
  assert.equal(settings.data.settings.taxProvince, "QC");
});

test("unknown addresses, wrong methods, large bodies and crashes", async (t) => {
  const app = await startServer(t);

  for (const [path, method] of [
    ["/api/nothing", "GET"],
    ["/api/items/abc", "GET"],
    ["/api/items/999", "GET"],
    ["/api/items/999", "DELETE"],
    ["/api/items/999/refresh", "POST"],
    ["/api/items/999/history-chart", "GET"],
    ["/api/radar/rules/999", "DELETE"],
    ["/api/hunts/ebay/999", "GET"],
    ["/api/hunts/ebay/999/research", "POST"],
    ["/api/compare/999", "GET"],
    ["/api/compare/999/scan", "POST"],
  ]) {
    const res = await app.call(path, method);
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.data.code, "not_found");
  }
  assert.equal((await app.call("/api/items/999", "PATCH", { status: "archived" })).status, 404);
  assert.equal((await app.call("/api/radar/deals/999", "PATCH", { status: "new" })).status, 404);
  assert.equal((await app.call("/api/compare/matches/999", "PATCH", { status: "active" })).status, 404);
  assert.equal((await app.call("/api/extension/download")).status, 404);

  const wrong = await app.call("/api/items", "DELETE");
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.get("allow"), "GET, HEAD, POST");
  assert.equal((await app.call("/api/settings/token", "GET")).headers.get("allow"), "POST");
  const mcpGet = await app.call("/mcp");
  assert.equal(mcpGet.status, 405);
  assert.equal(mcpGet.headers.get("allow"), "POST, DELETE");

  const head = await raw(app.port, "/api/settings", { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.ok(Number(head.headers["content-length"]) > 0);

  // 413, both when the length is announced and when the body just keeps coming.
  const half = Buffer.alloc(1024 * 1024 + 1, "a");
  const announced = await raw(app.port, "/api/radar/rules", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": half.length * 2 },
    chunks: [half, half],
  });
  assert.equal(announced.status, 413);
  assert.equal(JSON.parse(announced.body.toString()).code, "too_large");
  const chunked = await raw(app.port, "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", "transfer-encoding": "chunked" },
    chunks: [half, half],
  });
  assert.equal(chunked.status, 413);
  assert.equal((await app.call("/api/health")).status, 200);

  // An upload that never ends is cut off, not read for ever.
  const cut = await new Promise<number>((resolve, reject) => {
    let status = 0;
    const req = httpRequest({
      host: "127.0.0.1",
      port: app.port,
      path: "/api/radar/rules",
      method: "POST",
      headers: { "content-type": "application/json" },
      agent: false,
    });
    const guard = setTimeout(() => reject(new Error("the connection stayed open")), 8000);
    req.on("response", (res) => {
      status = res.statusCode!;
      res.resume();
    });
    req.on("error", () => {});
    req.on("close", () => {
      clearTimeout(guard);
      resolve(status);
    });
    req.write(half);
    req.write(half);
  });
  assert.equal(cut, 413);

  const log = t.mock.method(console, "error", () => {});
  t.mock.method(app.db, "listRadarRules", () => {
    throw new Error("disk I/O error at a private path");
  });
  const crash = await app.call("/api/radar/rules");
  assert.equal(crash.status, 500);
  assert.deepEqual(crash.data, { error: "Something went wrong on the server.", code: "internal" });
  assert.equal(log.mock.callCount(), 1);
  assert.match(String(log.mock.calls[0].arguments[1]), /disk I\/O error/);

  const rpc = await app.call("/mcp", "POST", {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "vantage_list_radar_rules" },
  });
  assert.equal(rpc.data.result.isError, true);
  assert.doesNotMatch(rpc.data.result.content[0].text, /private path/);
  assert.equal((await app.call("/mcp", "POST", "{nope")).data.error.code, -32700);
  assert.equal((await app.call("/mcp", "POST", "null")).data.error.code, -32600);
});

test("health reports a database that does not answer", async (t) => {
  const app = await startServer(t);
  const healthy = await app.call("/api/health");
  assert.equal(healthy.status, 200);
  assert.equal(healthy.data.dbOk, true);

  t.mock.method(app.db, "checkHealth", () => false);
  const sick = await app.call("/api/health");
  assert.equal(sick.status, 503);
  assert.equal(sick.data.status, "error");
  assert.equal(sick.data.dbOk, false);
  assert.equal((await raw(app.port, "/api/health", { method: "HEAD" })).status, 503);
});

const themeScript = "\n      document.documentElement.dataset.theme = 'dark';\n    ";

function buildWeb(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "vantage-web-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const web = join(root, "web");
  mkdirSync(join(web, "assets"), { recursive: true });
  // A sibling whose name starts like the web folder's.
  mkdirSync(join(root, "web-private"));
  writeFileSync(join(root, "web-private", "secret.txt"), "TOPSECRET");
  writeFileSync(join(root, "secret.txt"), "TOPSECRET");
  const index = `<!doctype html>\r\n<html><head><script>${themeScript.replace(/\n/g, "\r\n")}</script><script type="module" src="/assets/index-Ab12Cd34.js"></script></head><body>${"<p>Vantage</p>".repeat(100)}</body></html>`;
  writeFileSync(join(web, "index.html"), index);
  const script = `console.log("app");\n`.repeat(200);
  writeFileSync(join(web, "assets", "index-Ab12Cd34.js"), script);
  writeFileSync(join(web, "assets", "plain.js"), script);
  writeFileSync(join(web, "icon.svg"), "<svg></svg>");
  return { web, index, script };
}

test("static files: caching, compression, app addresses and security headers", async (t) => {
  const { web, index, script } = buildWeb(t);
  const app = await startServer(t, { webDistDir: web });
  const get = (path: string, headers: OutgoingHttpHeaders = {}, method = "GET") =>
    raw(app.port, path, { headers, method });

  const page = await get("/");
  assert.equal(page.status, 200);
  assert.equal(page.body.toString(), index);
  assert.equal(page.headers["cache-control"], "no-cache");
  assert.equal(page.headers.vary, "accept-encoding");
  assert.match(String(page.headers.etag), /^"[^"]+"$/);
  assert.equal(page.headers["x-content-type-options"], "nosniff");
  assert.equal(page.headers["referrer-policy"], "same-origin");
  assert.equal(page.headers["x-frame-options"], "SAMEORIGIN");
  const hash = createHash("sha256").update(themeScript).digest("base64");
  const csp = String(page.headers["content-security-policy"]);
  assert.ok(csp.includes(`script-src 'self' 'sha256-${hash}';`), csp);
  assert.ok(csp.startsWith("default-src 'self';"));
  assert.ok(csp.includes("frame-ancestors 'self'"));

  const api = await get("/api/health");
  assert.equal(api.headers["x-content-type-options"], "nosniff");
  assert.equal(api.headers["x-frame-options"], "SAMEORIGIN");
  assert.equal(api.headers["cache-control"], "no-store");

  const hashed = "/assets/index-Ab12Cd34.js";
  const br = await get(hashed, { "accept-encoding": "gzip, deflate, br" });
  assert.equal(br.headers["content-encoding"], "br");
  assert.equal(brotliDecompressSync(br.body).toString(), script);
  assert.equal(br.headers["cache-control"], "public, max-age=31536000, immutable");
  const gz = await get(hashed, { "accept-encoding": "gzip, br;q=0" });
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.equal(gunzipSync(gz.body).toString(), script);
  const identity = await get(hashed);
  assert.equal(identity.headers["content-encoding"], undefined);
  assert.equal(identity.headers.vary, "accept-encoding");
  assert.equal(new Set([br.headers.etag, gz.headers.etag, identity.headers.etag]).size, 3);

  const cached = await get(hashed, { "accept-encoding": "br", "if-none-match": `"x", W/${br.headers.etag}` });
  assert.equal(cached.status, 304);
  assert.equal(cached.body.length, 0);
  assert.equal(cached.headers.etag, br.headers.etag);
  assert.equal(cached.headers.vary, "accept-encoding");
  assert.equal((await get(hashed, { "if-none-match": br.headers.etag })).status, 200);

  assert.equal((await get("/assets/plain.js")).headers["cache-control"], "public, max-age=3600");
  assert.equal((await get("/icon.svg")).headers["cache-control"], "public, max-age=3600");

  for (const path of ["/items/12", "/radar", "/index.html?x=1"]) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.body.toString(), index, path);
  }
  for (const path of ["/missing.js", "/assets/gone-Ab12Cd34.js", "/favicon.ico"]) {
    assert.equal((await get(path)).status, 404, path);
  }

  const head = await get("/", {}, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(Number(head.headers["content-length"]), Buffer.byteLength(index));

  const post = await get("/items/12", {}, "POST");
  assert.equal(post.status, 405);
  assert.equal(post.headers.allow, "GET, HEAD");

  for (const path of [
    "/../secret.txt",
    "/..%2fsecret.txt",
    "/%2e%2e/secret.txt",
    "/%2e%2e%2fsecret.txt",
    "/..%5csecret.txt",
    "/..\\secret.txt",
    "/..%2fweb-private%2fsecret.txt",
    "/assets/..%2f..%2fsecret.txt",
    "/%252e%252e%252fsecret.txt",
    "/index.html%00.txt",
    "//..%2fsecret.txt",
  ]) {
    const res = await get(path);
    assert.equal(res.status, 404, path);
    assert.doesNotMatch(res.body.toString(), /TOPSECRET/, path);
  }
  assert.equal((await get("/%E0%A4%A")).status, 400);
  // A broken Host header must not take the server down.
  assert.equal((await get("/api/health", { host: "[bad" })).status, 200);

  // A rebuild is picked up through index.html.
  writeFileSync(join(web, "assets", "new-Zz99Yy88.js"), "export {};");
  writeFileSync(join(web, "index.html"), "<!doctype html><title>Rebuilt</title>");
  assert.match((await get("/")).body.toString(), /Rebuilt/);
  assert.equal((await get("/assets/new-Zz99Yy88.js")).status, 200);
});

test("without a built web app the root still answers", async (t) => {
  const app = await startServer(t);
  const root = await app.call("/");
  assert.equal(root.status, 200);
  assert.match(String(root.data), /npm run build:web/);
  assert.equal((await app.call("/missing.js")).status, 404);
});

test("JSON answers over 1 KB are compressed for clients that accept it", async (t) => {
  const app = await startServer(t);
  for (let i = 0; i < 12; i++) app.db.createRadarRule({ name: `Rule ${i}`, keywords: ["lamp", "desk"] });
  const get = (path: string, encoding?: string) =>
    raw(app.port, path, { headers: encoding ? { "accept-encoding": encoding } : {} });

  const br = await get("/api/radar/rules", "br, gzip");
  assert.equal(br.headers["content-encoding"], "br");
  assert.match(String(br.headers.vary), /accept-encoding/);
  assert.equal(JSON.parse(brotliDecompressSync(br.body).toString()).rules.length, 12);
  assert.equal(Number(br.headers["content-length"]), br.body.length);
  const gz = await get("/api/radar/rules", "gzip");
  assert.equal(JSON.parse(gunzipSync(gz.body).toString()).rules.length, 12);
  assert.equal((await get("/api/radar/rules")).headers["content-encoding"], undefined);
  assert.equal((await get("/api/health", "br, gzip")).headers["content-encoding"], undefined);
});

test("long jobs answer at once, wait on request and are listed", async (t) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const app = await startServer(t, {
    fetchImpl: async (input, init) => {
      if (String(input).includes("amazon.ca/dp/")) await gate;
      return fakeFetch(input, init);
    },
  });
  app.db.upsertItem({
    marketplace: "amazon",
    region: "CA",
    externalId: "B0SAMPLE01",
    bucket: "manual",
    url: "https://www.amazon.ca/dp/B0SAMPLE01",
    title: "Sample Desk Lamp",
    currency: "CAD",
    listedPrice: 60,
    freshnessStatus: "extension_sync",
    snapshotSource: "extension",
  });
  t.after(() => release());

  const started = await app.call("/api/sync/refresh-all", "POST");
  assert.equal(started.status, 202);
  assert.equal(started.data.ok, true);
  assert.equal(started.data.alreadyRunning, false);
  assert.equal(started.data.job.kind, "price_refresh");
  assert.equal(started.data.job.status, "running");

  const again = await app.call("/api/sync/refresh-all", "POST");
  assert.equal(again.status, 202);
  assert.equal(again.data.alreadyRunning, true);
  assert.equal((await app.call("/api/jobs")).data.jobs[0].status, "running");

  const waiting = app.call("/api/sync/refresh-all?wait=1", "POST");
  release();
  const done = await waiting;
  assert.equal(done.status, 200);
  assert.equal(done.data.ok, true);
  assert.equal(done.data.job.status, "done");
  for (const field of ["checked", "throttled", "alertsSent"]) assert.equal(typeof done.data[field], "number", field);

  const radar = await app.call("/api/radar/scan?wait=1", "POST");
  assert.equal(radar.status, 200);
  assert.equal(radar.data.job.kind, "radar_scan");
  assert.equal(radar.data.job.trigger, "manual");
  for (const field of ["candidatesScanned", "matchedDeals", "newDeals", "alertsSent"]) {
    assert.equal(typeof radar.data[field], "number", field);
  }
  assert.ok(Array.isArray(radar.data.deals));

  const kinds = (await app.call("/api/jobs")).data.jobs.map((j: { kind: string }) => j.kind).sort();
  assert.deepEqual(kinds, ["price_refresh", "radar_scan"]);
  const overview = await app.call("/api/overview");
  assert.equal(overview.data.freshness.nextCheckAt, app.scheduler.nextPriceCheckAt());
  assert.equal(overview.data.extension.latestVersion, (await app.call("/api/health")).data.version);
});

test("comparison scan answers at once without an eBay key and runs a job with one", async (t) => {
  const app = await startServer(t);
  const without = await app.call("/api/compare/scan-all", "POST");
  assert.equal(without.status, 200);
  assert.equal(without.data.mode, "extension_research");
  assert.equal(without.data.job, undefined);

  app.db.updateSettings({ ebayClientId: "test-client", ebayClientSecret: "test-secret" });
  const started = await app.call("/api/compare/scan-all", "POST");
  assert.equal(started.status, 202);
  assert.equal(started.data.mode, "ebay_api");
  assert.equal(started.data.queueLength, 0);
  assert.equal(started.data.job.kind, "comparison_scan");
  const done = await app.call("/api/compare/scan-all?wait=1", "POST");
  assert.equal(done.status, 200);
  assert.equal(done.data.mode, "ebay_api");
  assert.equal(typeof done.data.scanned, "number");
});

const cartRow = (asin: string, listedPrice: unknown = 25) => ({ asin, title: `Sample ${asin}`, listedPrice });

test("cart sync archives only lists the extension saw in full", async (t) => {
  const app = await startServer(t);
  const { token } = app.db.rotateApiToken();
  const auth = { authorization: `Bearer ${token}` };
  const sync = async (body: Record<string, unknown>) =>
    (await app.call("/api/sync/amazon", "POST", { region: "CA", ...body }, auth)).data;
  const active = () => app.db.listItems({ status: "active" }).map((i) => i.externalId).sort();
  const both = [cartRow("B0SAMPLE01"), cartRow("B0SAMPLE02")];

  await sync({ cart: both, savedForLater: [cartRow("B0SAMPLE03")] });
  assert.equal(active().length, 3);

  // An old extension: an empty list may be a page that had not loaded.
  assert.equal((await sync({ cart: [], savedForLater: [] })).archived, 0);
  // Partly loaded, and the new extension says so.
  const partial = await sync({ cart: [both[0]], complete: { cart: false, saved: false } });
  assert.equal(partial.archived, 0);
  assert.equal((await sync({ cart: [both[0]], complete: {} })).archived, 0);
  // Rows that cannot be read do not empty the list.
  assert.equal((await sync({ cart: [{ asin: "?" }], complete: { cart: true, saved: false } })).archived, 0);
  assert.equal(active().length, 3);
  // The empty cart of another country says nothing about this one.
  assert.equal((await sync({ region: "US", cart: [], complete: { cart: true, saved: true } })).archived, 0);
  assert.equal(active().length, 3);

  // Only the complete bucket loses what is gone.
  assert.equal((await sync({ cart: [], savedForLater: [], complete: { cart: true, saved: false } })).archived, 2);
  assert.deepEqual(active(), ["B0SAMPLE03"]);

  // An old extension does not say whether it saw everything. Only an explicit order archives then.
  await sync({ cart: both });
  assert.equal((await sync({ cart: [both[0]] })).archived, 0);
  assert.equal((await sync({ cart: [both[0]], archiveMissing: true })).archived, 1);
});

test("pasting a link never changes what is known when the shop refuses", async (t) => {
  const refused = (async () => new Response("", { status: 503 })) as unknown as typeof fetch;
  const app = await startServer(t, { fetchImpl: refused });
  const { token } = app.db.rotateApiToken();
  const row = { ...cartRow("B0SAMPLE01", 40), inStock: false, isPrime: true };
  await app.call("/api/sync/amazon", "POST", { savedForLater: [row] }, { authorization: `Bearer ${token}` });

  const { data } = await app.call("/api/items", "POST", { url: "https://www.amazon.ca/dp/B0SAMPLE01", targetPrice: 50 });
  const { inStock, isPrime, bucket, effectivePrice } = data.item;
  assert.deepEqual({ inStock, isPrime, bucket, effectivePrice }, { inStock: false, isPrime: true, bucket: "amazon_saved", effectivePrice: 40 });
  assert.equal(app.db.listAlertLogs({ status: "sent" }).length, 0);
});

test("a price of 0 or less is no price, shipping may be 0", async (t) => {
  const app = await startServer(t);
  const { token } = app.db.rotateApiToken();
  const auth = { authorization: `Bearer ${token}` };

  await app.call("/api/sync/amazon", "POST", { cart: [cartRow("B0SAMPLE01", 0), cartRow("B0SAMPLE02", "-$4")] }, auth);
  await app.call(
    "/api/sync/ebay",
    "POST",
    { watchlist: [{ itemId: "123456789012", title: "Sample", listedPrice: 0, shippingCost: 0 }] },
    auth,
  );
  for (const item of app.db.listItems({ status: "active" })) {
    assert.equal(item.listedPrice, null, item.externalId);
    assert.equal(item.effectivePrice, null, item.externalId);
    assert.equal(item.shippingCost, 0, item.externalId);
  }

  const tracked = await app.call("/api/items", "POST", {
    url: "https://www.amazon.ca/dp/B0SAMPLE03",
    listedPrice: 0,
  });
  assert.equal(tracked.data.item.listedPrice, 49.99);

  const ingest = t.mock.method(app.scheduler, "ingestEbayHuntListings", async () => ({ listings: [] }));
  await app.call(
    "/api/hunts/ebay/ingest-by-query",
    "POST",
    { query: "lamp", listings: [{ itemId: "123456789012", listedPrice: -1, shippingCost: 0 }] },
    auth,
  );
  const [, listings] = ingest.mock.calls[0].arguments as unknown as [number, Array<Record<string, unknown>>];
  assert.equal(listings[0].listedPrice, null);
  assert.equal(listings[0].shippingCost, 0);

  // An empty watchlist archives only when the extension says it is empty.
  const empty = async (body: Record<string, unknown>, version = "0.6.0") =>
    (await app.call("/api/sync/ebay", "POST", body, version ? { ...auth, "x-vantage-extension": version } : auth)).data.archived;
  assert.equal(await empty({ watchlist: [] }), 0);
  assert.equal(await empty({ watchlist: [], archiveMissing: false }), 0);
  // Version 0.5.2 claimed to have seen everything on every page, and did not say who it is.
  const other = [{ itemId: "123456789013", title: "Other", listedPrice: 5 }];
  assert.equal(await empty({ watchlist: other, archiveMissing: true }, ""), 0);
  assert.equal(await empty({ watchlist: other, archiveMissing: true }), 1);
  assert.equal(await empty({ watchlist: [], archiveMissing: true }), 1);
});

test("every tokened extension call records the extension and its version", async (t) => {
  const app = await startServer(t);
  const { token } = app.db.rotateApiToken();
  const origin = "moz-extension://1f2e3d";
  const headers = { authorization: `Bearer ${token}`, origin, "x-vantage-extension": "0.6.0" };
  const seen = t.mock.method(app.db, "noteExtensionSeen");

  const calls: Array<[string, string, unknown?]> = [
    ["/api/sync/verify", "GET"],
    ["/api/sync/amazon", "POST", { cart: [] }],
    ["/api/sync/ebay", "POST", { watchlist: [] }],
    ["/api/items", "POST", { url: "https://www.amazon.ca/dp/B0SAMPLE01" }],
    ["/api/compare/queue", "GET"],
    ["/api/hunts/ebay/ingest-by-query", "POST", { query: "lamp", listings: [] }],
    ["/api/hunts/ebay/1/ingest", "POST", { listings: [] }],
    ["/api/compare/1/ingest", "POST", { listings: [] }],
  ];
  for (const [path, method, body] of calls) {
    const before = seen.mock.callCount();
    const res = await app.call(path, method, body, headers);
    assert.ok(res.status < 300, `${path} ${res.status}`);
    assert.equal(seen.mock.callCount(), before + 1, path);
    assert.deepEqual(seen.mock.calls.at(-1)!.arguments, ["0.6.0"], path);
  }
  assert.equal(app.db.getExtensionStatus("9.9.9").version, "0.6.0");

  // A GET may arrive without an origin. Old extensions send no version.
  await app.call("/api/compare/queue", "GET", undefined, {
    authorization: `Bearer ${token}`,
    "x-vantage-extension": "0.6.1",
  });
  assert.deepEqual(seen.mock.calls.at(-1)!.arguments, ["0.6.1"]);
  await app.call("/api/sync/verify", "GET", undefined, { authorization: `Bearer ${token}` });
  assert.deepEqual(seen.mock.calls.at(-1)!.arguments, [null]);
  await app.call("/api/sync/verify", "GET", undefined, {
    authorization: `Bearer ${token}`,
    "x-vantage-extension": "<b>latest</b>",
  });
  assert.deepEqual(seen.mock.calls.at(-1)!.arguments, [null]);

  const count = seen.mock.callCount();
  await app.call("/api/sync/verify", "GET", undefined, { authorization: "Bearer wrong", origin });
  await app.call("/api/compare/queue");
  await app.call("/api/health", "GET", undefined, headers);
  assert.equal(seen.mock.callCount(), count);
});

test("payloads of extension 0.5.2 are still accepted", async (t) => {
  const app = await startServer(t);
  const { token } = app.db.rotateApiToken();
  const headers = { authorization: `Bearer ${token}`, origin: "chrome-extension://abcdef" };
  const post = (path: string, body: unknown) => app.call(path, "POST", body, headers);

  const amazonPage = await post("/api/items", {
    marketplace: "amazon",
    region: "CA",
    asin: "B0SAMPLE01",
    url: "https://www.amazon.ca/dp/B0SAMPLE01",
    title: "Sample Desk Lamp",
    imageUrl: null,
    listedPrice: null,
    couponText: null,
    inStock: true,
    isPrime: false,
  });
  assert.equal(amazonPage.status, 201);
  const ebayPage = await post("/api/items", {
    marketplace: "ebay",
    region: "CA",
    itemId: "123456789012",
    url: "https://www.ebay.ca/itm/123456789012",
    title: "Sample Stand",
    imageUrl: null,
    listedPrice: 20,
    shippingCost: 0,
    listingType: "fixed",
    inStock: true,
  });
  assert.equal(ebayPage.status, 201);

  const cart = await post("/api/sync/amazon", {
    region: "CA",
    syncCart: true,
    syncSaved: true,
    cart: [
      {
        asin: "B0SAMPLE02",
        region: "CA",
        currency: "CAD",
        url: "https://www.amazon.ca/dp/B0SAMPLE02",
        title: "Sample Chair",
        imageUrl: null,
        listedPrice: 80,
        couponText: null,
        quantity: 1,
        inStock: true,
        isPrime: true,
      },
    ],
    savedForLater: [],
  });
  assert.equal(cart.status, 200);
  assert.equal(cart.data.added, 1);

  const watch = await post("/api/sync/ebay", {
    region: "CA",
    watchlist: [{ itemId: "123456789013", title: "Sample Rug", listedPrice: null, shippingCost: 0, sellerLocation: null }],
    archiveMissing: true,
  });
  assert.equal(watch.status, 200);

  const search = await post("/api/hunts/ebay/ingest-by-query", {
    region: "CA",
    query: "sample rug",
    huntId: null,
    compareItemId: null,
    isSoldComp: false,
    listings: [
      {
        itemId: "123456789014",
        title: "Sample Rug Blue",
        url: "https://www.ebay.ca/itm/123456789014",
        imageUrl: null,
        conditionLabel: null,
        listingType: "fixed",
        listedPrice: 30,
        shippingCost: 0,
        importCharges: 0,
        sellerLocation: null,
        isCrossBorder: false,
        currency: "CAD",
        isSoldComp: false,
      },
    ],
  });
  assert.equal(search.status, 200);
  assert.equal(search.data.ok, true);
});

test("alerts of one item are all found, however many others are newer", async (t) => {
  const app = await startServer(t);
  const add = (externalId: string) =>
    app.db.upsertItem({
      marketplace: "amazon",
      region: "CA",
      externalId,
      bucket: "manual",
      url: `https://www.amazon.ca/dp/${externalId}`,
      title: `Sample ${externalId}`,
      currency: "CAD",
      listedPrice: 10,
      freshnessStatus: "extension_sync",
      snapshotSource: "extension",
    }).item.id;
  const quiet = add("B0SAMPLE01");
  const busy = add("B0SAMPLE02");
  const alert = (itemId: number, title: string) =>
    app.db.recordAlertLog({
      itemId,
      radarDealId: null,
      channel: "discord",
      title,
      effectivePrice: 10,
      currency: "CAD",
      dealScore: 90,
      triggerReason: "Target hit",
      status: "sent",
      detail: null,
    });
  alert(quiet, "Old alert");
  await new Promise((resolve) => setTimeout(resolve, 5));
  for (let i = 0; i < 120; i++) alert(busy, `Alert ${i}`);

  const detail = await app.call(`/api/items/${quiet}`);
  assert.deepEqual(detail.data.alerts.map((a: { title: string }) => a.title), ["Old alert"]);
  assert.ok("comparison" in detail.data);
  assert.equal((await app.call(`/api/alerts?itemId=${quiet}`)).data.alerts.length, 1);
  assert.equal((await app.call(`/api/alerts?itemId=${busy}&limit=5`)).data.alerts.length, 5);
  assert.equal((await app.call("/api/alerts")).data.alerts.length, 100);
  assert.equal((await app.call("/api/alerts?limit=200&status=sent")).data.alerts.length, 121);
});

test("the webhook test works with a URL that is not saved yet", async (t) => {
  const posted: string[] = [];
  const app = await startServer(t, {
    fetchImpl: async (input) => {
      posted.push(String(input));
      return new Response(null, { status: 204 });
    },
  });
  const url = "https://discordapp.com/api/webhooks/1/short";
  const res = await app.call("/api/alerts/test", "POST", { webhookUrl: url });
  assert.equal(res.status, 200);
  assert.deepEqual(posted, [url]);
  assert.equal(app.db.getSettings().discordWebhookConfigured, false);
  assert.equal((await app.call("/api/alerts/test", "POST", {})).status, 400);
  assert.equal(posted.length, 1);
});
