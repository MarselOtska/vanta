import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";
import path from "node:path";
import { enter } from "./enter";

// Images come from the locally downloaded dataset, which is not redistributed with this repository.
const images = path.join(__dirname, "../../../data/mvtec/metal_nut/test");
const shots = process.env.SHOTS;

async function send(page: Page, file: string) {
  await page.goto("/capture");
  await page.getByLabel("Choose an image").setInputFiles(path.join(images, file));
  await page.getByRole("button", { name: "Send for analysis" }).click();
  await expect(page).toHaveURL(/inspections\/.+/);
}

test("a flagged part goes from capture to a simulated work order", async ({ browser }) => {
  const technician = await (await browser.newContext()).newPage();
  await enter(technician, "Technician");
  await send(technician, "bent/000.png");
  // The result arrives over the live connection, without a reload.
  await expect(technician.getByRole("heading", { name: "Visual anomaly" })).toBeVisible({ timeout: 60_000 });
  await expect(technician.getByRole("button", { name: /Confirm anomaly/ })).toHaveCount(0);

  const supervisor = await (await browser.newContext()).newPage();
  await enter(supervisor, "Supervisor");
  await supervisor.goto(technician.url());
  await expect(supervisor.locator(".heat")).toBeVisible();
  await supervisor.getByLabel("Component").selectOption("rotor");
  await supervisor.getByLabel("Note for the record").fill("Bent tooth, seen on the original image.");
  await supervisor.getByRole("button", { name: "Confirm anomaly, create work order" }).click();
  await expect(supervisor.getByText("Simulated work order")).toBeVisible({ timeout: 30_000 });
  await expect(technician.locator("main").getByText(/WO-SIM-/).first()).toBeVisible({ timeout: 30_000 });

  await supervisor.goto("/digital-twin");
  await supervisor.getByRole("button", { name: /^Rotor/ }).click();
  await expect(supervisor.locator(`.linked a[href="${new URL(technician.url()).pathname}"]`)).toBeVisible();
});

test("a photo that cannot be read is refused with a reason", async ({ page }) => {
  await enter(page, "Technician");
  await page.goto("/capture");
  await page.getByLabel("Choose an image").setInputFiles({ name: "x.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  await page.getByRole("button", { name: "Send for analysis" }).click();
  await expect(page.locator(".notice")).toBeVisible();
  await expect(page).toHaveURL(/capture/);
});

for (const [width, height] of [[390, 844], [768, 1024], [1440, 900], [1920, 1080]]) {
  test(`pages fit and pass axe at ${width}x${height}`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width, height });
    await page.goto("/sign-in");
    if (shots) await page.screenshot({ path: `${shots}/sign-in-${width}.png` });
    await enter(page, "Supervisor");
    await send(page, "scratch/000.png");
    await expect(page.locator(".score")).toBeVisible({ timeout: 60_000 });
    const detail = new URL(page.url()).pathname;
    for (const [name, url] of [["inspection", detail], ["overview", "/overview"], ["inspections", "/inspections"], ["capture", "/capture"], ["model-lab", "/model-lab"],
      ["reviews", "/reviews"], ["compare", "/compare"], ["live", "/live"], ["assets", "/assets"], ["digital-twin", "/digital-twin"], ["automation", "/automation"], ["reports", "/reports"]]) {
      await page.goto(url);
      await expect(page.locator("main h1")).toBeVisible();
      await page.waitForLoadState("networkidle");
      if (shots) await page.screenshot({ path: `${shots}/${name}-${width}.png`, fullPage: true });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${name} overflows`).toBeLessThanOrEqual(0);
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.map((v) => `${name}: ${v.id} ${v.nodes[0].target}`)).toEqual([]);
    }
  });
}
