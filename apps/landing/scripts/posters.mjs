// Renders the two still pictures of the motor from the built page (npm run preview first).
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";

const dir = mkdtempSync(join(tmpdir(), "vanta-")), browser = await chromium.launch(), page = await browser.newPage({ viewport: { width: 1200, height: 1200 } });
await page.goto("http://127.0.0.1:3030/", { waitUntil: "networkidle" });
await page.waitForSelector(".live");
await page.addStyleTag({ content: "html,body{background:transparent!important}main,header,.beam,.labels{display:none!important}body{height:12000px}.stage{width:1200px!important;height:1200px!important}" });
await page.waitForTimeout(1500);
const shot = async (name, chapter) => {
  await page.evaluate(async (c) => {
    const { scene } = window.__vanta; window.__vanta.motor().set(scene(c)); document.getElementById("machine").style.opacity = "1";
    await new Promise((r) => setTimeout(r, 400));
  }, chapter);
  const png = join(dir, `${name}.png`);
  await page.locator("#machine").screenshot({ path: png, omitBackground: true });
  execFileSync("cwebp", ["-quiet", "-q", "82", png, "-o", new URL(`../public/${name}.webp`, import.meta.url).pathname]);
};
await shot("motor", 0);
await shot("motor-open", 3.4);
await browser.close();
