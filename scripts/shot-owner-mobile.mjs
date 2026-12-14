/* global document, window, localStorage */
import puppeteer from "puppeteer-core";
const BASE = process.env.BASE_URL;
const CONV = process.env.CONV;
const COOKIE = process.env.SESSION_COOKIE;
const OUT = process.env.OUT || "/downloads/owner-mobile-attachments.png";
const browser = await puppeteer.launch({
  executablePath: "/usr/bin/google-chrome",
  headless: "new",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const url = new URL(BASE);
await page.setCookie({ name: "hws_session", value: COOKIE, domain: url.hostname, path: "/", httpOnly: true, secure: true });
await page.evaluateOnNewDocument(() => {
  localStorage.setItem("hw.theme", "dark");
  localStorage.setItem("hw.lang", "ar");
});
await page.goto(BASE + "/c/" + CONV, { waitUntil: "networkidle2", timeout: 45000 });
await new Promise((r) => setTimeout(r, 2500));
await page.evaluate(() => {
  for (const el of Array.from(document.querySelectorAll("*"))) {
    if (el.scrollHeight > el.clientHeight + 40) el.scrollTop = 0;
  }
  window.scrollTo(0, 0);
});
await new Promise((r) => setTimeout(r, 1200));
await page.screenshot({ path: OUT, fullPage: false });
const seen = await page.evaluate(() => {
  const imgs = Array.from(document.querySelectorAll("img")).filter((i) => (i.currentSrc || i.src).includes("/api/files/"));
  return { count: imgs.length, boxes: imgs.map((i) => { const r = i.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.width), Math.round(r.height)]; }) };
});
console.log("FILE_THUMBNAILS", JSON.stringify(seen));
console.log("WROTE", OUT);
await browser.close();
