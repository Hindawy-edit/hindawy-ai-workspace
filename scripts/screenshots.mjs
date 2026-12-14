#!/usr/bin/env node
/* global localStorage, document */
/**
 * Captures screenshots of the running app into docs/screenshots/.
 * Requires a dev server at BASE_URL (default http://127.0.0.1:8788) and Google Chrome.
 */
import puppeteer from "puppeteer-core";
import { mkdir } from "node:fs/promises";

const BASE = process.env.BASE_URL || "http://127.0.0.1:8788";
const OUT = "docs/screenshots";
const CHROME = process.env.CHROME_PATH || "/usr/bin/google-chrome";

const shots = [
  { name: "01-workspace-dark.png", path: "/c/cnv_demo" },
  { name: "02-workspace-light.png", path: "/c/cnv_demo", theme: "light" },
  { name: "03-projects.png", path: "/projects" },
  { name: "04-project-detail.png", path: "/projects/prj_demo" },
  { name: "05-agent-studio.png", path: "/agents" },
  { name: "06-models.png", path: "/models" },
  { name: "07-workflows.png", path: "/workflows" },
  { name: "08-research.png", path: "/research" },
  { name: "09-references.png", path: "/references" },
  { name: "10-files.png", path: "/files" },
  { name: "11-usage.png", path: "/usage" },
  { name: "12-settings.png", path: "/settings" },
  { name: "13-workspace-arabic-rtl.png", path: "/c/cnv_demo", lang: "ar" },
  { name: "14-mobile-workspace.png", path: "/c/cnv_demo", mobile: true },
  { name: "15-model-team.png", path: "/model-team" },
];

const only = (process.env.SHOTS || "").split(",").filter(Boolean);
const selected = only.length ? shots.filter((s) => only.some((name) => s.name.startsWith(name))) : shots;

async function main() {
  await mkdir(OUT, { recursive: true });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: "new",
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
  });
  let count = 0;
  for (const shot of selected) {
    const page = await browser.newPage();
    await page.setViewport(
      shot.mobile ? { width: 390, height: 844, deviceScaleFactor: 2 } : { width: 1440, height: 1000, deviceScaleFactor: 1 },
    );
    const theme = shot.theme || "dark";
    const lang = shot.lang || "en";
    await page.evaluateOnNewDocument(
      (t, l) => {
        localStorage.setItem("hw.theme", t);
        localStorage.setItem("hw.lang", l);
      },
      theme,
      lang,
    );
    const url = BASE + shot.path;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
    await new Promise((r) => setTimeout(r, 900));
    const text = await page.evaluate(() => document.body.innerText);
    if (!text || text.trim().length < 20) {
      console.log("WARN empty page for " + shot.name);
    }
    await page.screenshot({ path: OUT + "/" + shot.name, fullPage: !shot.mobile });
    console.log("captured " + shot.name + " (" + text.length + " chars of text)");
    count += 1;
    await page.close();
  }
  await browser.close();
  console.log("\n" + count + " screenshots written to " + OUT);
}

main().catch((err) => {
  console.error("screenshot script failed:", err);
  process.exitCode = 1;
});
