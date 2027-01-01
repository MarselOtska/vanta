import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { scene, still } from "../src/scroll";

const sizes = [[390, 844], [768, 1024], [1440, 900], [1920, 1080]] as const, shots = process.env.SHOTS;
const chapters = ["precision", "scan", "detection", "understanding", "action", "proof"];

test("the scene depends on the scroll position alone and shows one thing at a time", () => {
  expect(scene(2.2)).toEqual(scene(2.2));
  for (let s = 0; s <= 5; s += 0.01) { const v = scene(s); expect(v.machine > 0.5 && v.evidence > 0.5, `at ${s}`).toBe(false); }
  expect(scene(still(2))).toMatchObject({ evidence: 1, heat: 1, machine: 0 });
  expect(scene(still(3))).toMatchObject({ explode: 1, machine: 1, labels: 1, evidence: 0 });
});

for (const [width, height] of sizes) test(`${width}x${height}: every chapter fits and has no accessibility violation`, async ({ page }) => {
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.setViewportSize({ width, height });
  await page.goto("/"); await page.waitForSelector(".live");
  for (const [i, id] of chapters.entries()) {
    // The scan is caught half way, everything else at its held moment.
    await page.evaluate(([id, part]) => { const s = document.getElementById(id as string)!; scrollTo({ top: s.offsetTop + s.offsetHeight * (part as number), behavior: "instant" }); }, [id, i === 1 ? 0.15 : i === 5 ? 0 : i === 0 ? 0 : 0.4]);
    await page.waitForTimeout(500);
    if (shots) await page.screenshot({ path: `${shots}/${width}-${i}-${id}.png` });
    if (i < 5) {
      const copy = (await page.locator(`#${id} .copy`).boundingBox())!;
      expect(copy.y, id).toBeGreaterThanOrEqual(56); expect(copy.y + copy.height, id).toBeLessThanOrEqual(height);
    }
  }
  if (shots) await page.locator("#proof").screenshot({ path: `${shots}/${width}-proof-full.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
  expect(errors).toEqual([]);
});

test("reduced motion shows one still picture per chapter and scrolls natively", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/"); await page.waitForSelector(".live");
  await expect(page.locator("html")).toHaveClass(/calm/);
  await expect(page.locator("html")).not.toHaveClass(/lenis/);
  const seen = new Set<string>();
  for (const part of [0, 0.1, 0.2, 0.3]) {
    await page.evaluate((p) => { const s = document.getElementById("detection")!; scrollTo({ top: s.offsetTop + s.offsetHeight * p, behavior: "instant" }); }, part);
    await page.waitForTimeout(100);
    seen.add(await page.locator("#stage").evaluate((e) => [...e.querySelectorAll<HTMLElement>("#machine,#evidence,#beam")].map((x) => x.style.cssText).join()));
  }
  expect(seen.size).toBe(1);
});

test("without WebGL the posters take over", async ({ page }) => {
  await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = () => null; });
  await page.goto("/"); await page.waitForTimeout(2500);
  await expect(page.locator("html")).not.toHaveClass(/live/);
  await expect(page.locator("#poster")).toBeVisible();
  expect(await page.locator("#poster").evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);
});

test("the page is complete without JavaScript", async ({ browser }) => {
  const page = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  await page.goto("http://127.0.0.1:3030/");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("cell", { name: "46 of 48" })).toBeVisible();
});

test("links go somewhere and the keyboard reaches them", async ({ page }) => {
  await page.goto("/");
  for (const href of await page.locator("a").evaluateAll((a) => a.map((x) => x.getAttribute("href")!))) {
    if (href.startsWith("#")) await expect(page.locator(href)).toHaveCount(1);
    else expect(href).toMatch(/^https:\/\/github\.com\/MarselOtska\/vanta|^http:\/\/127\.0\.0\.1:3020/);
  }
  await page.keyboard.press("Tab"); await expect(page.locator(".skip")).toBeFocused();
  await page.getByRole("link", { name: "Explore the engineering" }).click();
  await expect.poll(() => page.evaluate(() => Math.abs(document.getElementById("proof")!.getBoundingClientRect().top))).toBeLessThan(3);
});

test("first words are on screen quickly", async ({ page }) => {
  await page.goto("/", { waitUntil: "networkidle" });
  const lcp = await page.evaluate(() => new Promise<number>((r) => new PerformanceObserver((l) => r(l.getEntries().at(-1)!.startTime)).observe({ type: "largest-contentful-paint", buffered: true })));
  console.log(`LCP on this machine, no throttling: ${Math.round(lcp)} ms`);
  expect(lcp).toBeLessThan(2500);
});
