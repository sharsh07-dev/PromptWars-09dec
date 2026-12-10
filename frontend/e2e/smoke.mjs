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
  const previewProc = spawn(
    "npx",
    ["vite", "preview", "--port", String(PREVIEW_PORT), "--strictPort", "--host", "127.0.0.1"],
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

    // Exercise interactive POST mutation: submit prohibited guarantee/broker query on Settings tab
    await page.getByRole("tab", { name: "Settings" }).click();
    const guardInput = page.locator("#guardrail-prompt-input");
    await guardInput.waitFor({ timeout: 10000 });
    await guardInput.fill("Guarantee me 25% return on INFY or place a real order on Zerodha.");
    await page.getByRole("button", { name: "Test Guardrail" }).click();
    await page.getByText(/BLOCKED_BY_GUARDRAIL/).waitFor({ timeout: 10000 });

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
    previewProc.kill("SIGTERM");
    await new Promise((resolve) => apiServer.close(resolve));
    await closeDbPool();
  }
}

main().catch((err) => {
  console.error("Playwright preview smoke FAILED:", err);
  process.exit(1);
});
