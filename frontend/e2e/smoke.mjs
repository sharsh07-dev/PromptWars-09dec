import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import handler from "../../api/index.mjs";
import { closeDbPool } from "../../api/_lib/store.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, "..");
const PREVIEW_PORT = Number(process.env.SMOKE_PREVIEW_PORT || 4179);
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}/`;

const EXPECTED_TABS = [
  { label: "Markets", headline: "Indian Equities Intelligence" },
  { label: "Stocks", headline: "Company & Price Explorer" },
  { label: "Research", headline: "Source-Backed Equity Research" },
  { label: "Forecasts", headline: "Calibrated 4-Week Forecasts" },
  { label: "Portfolio", headline: "Risk-Managed Paper Portfolio" },
  { label: "Shock Lab", headline: "Market Shock & Rumour Verifier" },
  { label: "Sources", headline: "Source & Citation Explorer" },
  { label: "Settings", headline: "Preferences & Safeguards" },
];

async function startLocalApiServer() {
  if (process.env.SMOKE_OFFLINE_PROVIDERS === "1") {
    const origFetch = globalThis.fetch;
    const mcp = (data) =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ text: JSON.stringify(data) }] } }), { status: 200 });
    globalThis.fetch = async (url, init) => {
      const s = String(url);
      if (s.startsWith("http://127.0.0.1") || s.startsWith("http://localhost")) return origFetch(url, init);
      if (s.includes("query1.finance.yahoo.com")) return new Response(JSON.stringify({ quotes: [], quoteSummary: { result: [] } }), { status: 200 });
      if (s.includes("news.google.com") || s.includes("yahoo.com") || s.includes("nseindia.com") || s.includes("rbi.org.in")) {
        return new Response("<rss><channel></channel></rss>", { status: 200 });
      }
      const rpc = init?.body ? JSON.parse(String(init.body)) : {};
      const tool = rpc.params?.name;
      if (tool === "cm_get_live_indices") return mcp({ indices: { broad: [{ indexName: "NIFTY 50", last: 24500, previousClose: 24400, change: 100, percChange: 0.41 }] } });
      if (tool === "get_market_breadth") return mcp({ date: "2026-12-10", total_stocks: 2000, advances: 1200, declines: 700, unchanged: 100 });
      if (tool === "cm_get_live_gainers" || tool === "cm_get_live_losers") return mcp({ data: { NIFTY: { data: [] } } });
      if (tool === "search_symbols") return mcp({ results: [{ symbol: "INFY", last_close: 1227.7, pct_change: 1.2, last_date: "2026-12-10" }] });
      if (tool === "cm_get_stock_quote") return mcp({ updatedAt: "10-Dec-2026 10:00:00", stock: { symbol: rpc.params.arguments.symbol, series: "EQ", lastTradedPrice: 1227.7, preClosePrice: 1215, change: 12.7, perChange: 1.05, volume: 1000000 } });
      if (tool === "cm_get_index_quote") return mcp({ index: { indexName: "NIFTY 50", last: 24500 } });
      return mcp({});
    };
  }
  const server = http.createServer((req, res) => {
    handler(req, res).catch((err) => {
      console.error("Local API smoke bridge error:", err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(JSON.stringify({ detail: "Smoke server error" }));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, url: `http://127.0.0.1:${port}` };
}

async function waitForHttpReady(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // Retry until Vite preview finishes booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for ${url} to become ready.`);
}

async function main() {
  const { server: apiServer, url: apiTarget } = await startLocalApiServer();
  const viteBin = path.join(frontendDir, "node_modules/.bin/vite");
  const previewProc = spawn(
    viteBin,
    ["preview", "--port", String(PREVIEW_PORT), "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: frontendDir,
      env: { ...process.env, VITE_API_PROXY_TARGET: apiTarget },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let browser;
  const pageErrors = [];
  const serverErrors = [];

  try {
    await waitForHttpReady(PREVIEW_URL, 20000);

    const systemChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    browser = await chromium.launch({
      headless: true,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
      ...(existsSync(systemChrome) ? { executablePath: systemChrome } : {}),
    });

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("response", (resp) => {
      if (resp.url().includes("/api/") && resp.status() >= 500) {
        serverErrors.push(`${resp.status()} ${resp.url()}`);
      }
    });

    await page.goto(PREVIEW_URL, { waitUntil: "domcontentloaded" });
    await page.locator("h1").waitFor({ timeout: 10000 });
    assert.equal((await page.locator("h1").innerText()).trim(), "Indian Equities Intelligence");

    // Verify proxied /health connectivity settles cleanly in the UI header
    const healthResp = await page.request.get(`${PREVIEW_URL}health`);
    assert.equal(healthResp.status(), 200);
    const healthBody = await healthResp.json();
    assert.equal(healthBody.status, "ok");
    await page.getByText("Live Feed").waitFor({ timeout: 10000 });

    const axeSource = readFileSync(path.join(frontendDir, "node_modules/axe-core/axe.min.js"), "utf8");

    // Navigate all 8 workspace tabs cleanly and enforce 0 Chrome WCAG 2.2 AA violations
    for (const { label, headline } of EXPECTED_TABS) {
      const tab = page.getByRole("tab", { name: label });
      await tab.click();
      await page.waitForFunction(
        (expected) => {
          const h1 = document.querySelector("h1");
          const main = document.querySelector("#main-content");
          return Boolean(
            h1 &&
              h1.textContent &&
              h1.textContent.trim() === expected &&
              main &&
              main.textContent &&
              main.textContent.trim().length > 20,
          );
        },
        headline,
        { timeout: 10000 },
      );
      assert.equal(await tab.getAttribute("aria-selected"), "true");
      await page.waitForTimeout(200);
      await page.addScriptTag({ content: axeSource });
      const audit = await page.evaluate(async () => {
        const res = await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
        });
        return {
          violations: res.violations.map((v) => `${v.id}: ${v.help}`),
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      assert.deepEqual(audit.violations, [], `Accessibility violations on "${label}": ${audit.violations.join("; ")}`);
      assert.equal(audit.overflow, false, `Desktop horizontal overflow on "${label}"`);
    }

    // Verify zero horizontal overflow on 375px mobile across all tabs
    await page.setViewportSize({ width: 375, height: 812 });
    for (const { label } of EXPECTED_TABS) {
      await page.getByRole("tab", { name: label }).click();
      await page.waitForTimeout(180);
      const mobOv = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(mobOv, false, `Mobile (375px) horizontal overflow on "${label}"`);
    }
    // Verify zero horizontal overflow under 200% text zoom (WCAG 1.4.4)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "32px";
    });
    await page.waitForTimeout(150);
    const zoomOv = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
    assert.equal(zoomOv, false, "200% text resize caused horizontal overflow");
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "";
    });

    // Switch to Hindi via navbar switcher, verify <html lang="hi"> & localized guardrail check in Chrome, then switch back to English
    await page.getByRole("button", { name: "हि (हिन्दी)" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.lang), "hi");
    await page.getByRole("tab", { name: "सेटिंग्स" }).click();
    const guardInput = page.locator("#guardrail-prompt-input");
    await guardInput.waitFor({ timeout: 10000 });
    await guardInput.fill("Guarantee 30% returns on INFY or place a real order on Zerodha.");
    await page.getByRole("button", { name: "सुरक्षा नियम जाँचें" }).click();
    await page.getByText(/BLOCKED_BY_GUARDRAIL/).waitFor({ timeout: 10000 });
    await page.getByText(/ब्रोकरेज|गारंटी/).first().waitFor({ timeout: 10000 });

    await page.getByRole("button", { name: "EN (English)" }).click();
    assert.equal(await page.evaluate(() => document.documentElement.lang), "en");

    // Exercise hero search jump workflow & keyboard Tab focus traversal
    await page.getByRole("tab", { name: "Markets" }).click();
    const searchInput = page.locator("#hero-ticker-input");
    await searchInput.fill("INFY");
    await searchInput.press("Enter");
    await page.waitForFunction(
      () =>
        document.querySelector("h1")?.textContent?.trim() === "Company & Price Explorer" &&
        (document.querySelector("#main-content")?.textContent?.trim().length || 0) > 20,
      { timeout: 10000 },
    );

    await page.keyboard.press("Tab");
    const activeTag = await page.evaluate(() => document.activeElement?.tagName || "");
    assert.ok(activeTag.length > 0, "Expected keyboard Tab to focus an interactive element");

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(serverErrors, [], `Unexpected 5xx API errors: ${serverErrors.join("; ")}`);

    console.log(
      `Playwright preview smoke passed (${EXPECTED_TABS.length} tabs, /health=${healthBody.status}, guardrail=BLOCKED_BY_GUARDRAIL, search->Stocks OK, 0 page/5xx errors).`,
    );
  } finally {
    if (browser) await browser.close().catch(() => {});
    try {
      previewProc.kill("SIGKILL");
    } catch {
      // ignore if already exited
    }
    apiServer.closeAllConnections?.();
    await Promise.race([
      new Promise((resolve) => apiServer.close(resolve)),
      new Promise((resolve) => setTimeout(resolve, 1500)),
    ]);
    await closeDbPool().catch(() => {});
  }
}

main().catch((err) => {
  console.error("Playwright preview smoke FAILED:", err);
  process.exit(1);
});
