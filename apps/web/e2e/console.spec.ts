import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { enter } from "./enter";

const shots = process.env.SHOTS;

test("an administrator adds a person, who has to choose a password", async ({ page, browser }) => {
  await enter(page, "Administrator");
  await page.goto("/settings");
  const email = `e2e-${Date.now()}@example.com`;
  await page.getByLabel("Name", { exact: true }).fill("Test Person");
  await page.getByLabel("Email").fill(email);
  await page.locator("select[name=role]").selectOption("PlantManager");
  await page.getByRole("button", { name: "Add person" }).click();
  const temporary = (await page.locator(".secret b").textContent())!;
  await page.getByRole("button", { name: "Done" }).click();

  const other = await (await browser.newContext()).newPage();
  await other.goto("/sign-in");
  await other.getByLabel("Email").fill(email);
  await other.getByLabel("Password", { exact: true }).fill("wrong password 1");
  await other.getByRole("button", { name: "Sign in" }).click();
  await expect(other.locator(".notice")).toContainText("wrong");
  await other.getByLabel("Password", { exact: true }).fill(temporary);
  await other.getByRole("button", { name: "Sign in" }).click();
  await other.getByLabel(/New password/).fill("a long passphrase 42");
  await other.getByRole("button", { name: "Save and sign in" }).click();
  await expect(other).toHaveURL(/overview/);
  // A plant manager reads, and is offered neither capture nor settings.
  await expect(other.locator(".rail").getByRole("link", { name: "Reports" })).toBeVisible();
  await expect(other.locator(".rail").getByRole("link", { name: "Capture" })).toHaveCount(0);
  await expect(other.locator(".rail").getByRole("link", { name: "Settings" })).toHaveCount(0);

  const row = page.getByRole("row", { name: new RegExp(email) }).first(); // later rows are the audit trail
  await row.getByRole("button", { name: "Block" }).click();
  await expect(row).toContainText("Blocked");
  await other.goto("/reports");
  await expect(other).toHaveURL(/sign-in/);
});

test("an administrator deletes the images of a closed inspection", async ({ page }) => {
  await enter(page, "Administrator");
  await page.goto("/inspections?state=WorkOrderCreated");
  await page.locator(".rows li", { has: page.locator("img") }).last().getByRole("link").click();
  await page.getByText("Delete the images").first().click();
  await page.getByLabel("Reason").fill("End to end test");
  await page.getByRole("button", { name: "Delete the images" }).click();
  await expect(page.getByText("The images of this inspection were deleted")).toBeVisible();
  await expect(page.locator(".score")).toBeVisible();
});

test("readings arrive and the twin opens up", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await enter(page, "Plant manager");
  await page.goto("/live");
  await expect(page.getByText("Receiving, simulated")).toBeVisible();
  const value = page.locator(".trend", { hasText: "Winding temperature" }).locator("b");
  const before = await value.textContent();
  await expect(value).not.toHaveText(before!, { timeout: 30_000 });
  await page.goto("/digital-twin");
  await expect(page.locator(".stage canvas")).toBeVisible();
  await page.getByRole("button", { name: "Take apart" }).click();
  await page.getByRole("button", { name: /^Stator/ }).click();
  await page.waitForTimeout(1600);
  if (shots) await page.screenshot({ path: `${shots}/twin-exploded.png` });
  await page.getByRole("button", { name: "Show only this part" }).click();
  await page.waitForTimeout(800);
  if (shots) await page.screenshot({ path: `${shots}/twin-isolated.png` });
  expect(errors).toEqual([]);
});

test("a requested report is compiled by the workflow", async ({ page }) => {
  await enter(page, "Quality engineer");
  await page.goto("/reports");
  await page.getByRole("button", { name: "Compile the daily report" }).click();
  await expect(page.getByText("Requested.")).toBeVisible();
  await expect(page.getByText("Requested.")).toHaveCount(0, { timeout: 90_000 });
  await expect(page.getByRole("heading", { name: /Daily report/ })).toBeVisible();
});

test("the small screen reaches every page, and settings passes axe", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await enter(page, "Administrator");
  await page.getByRole("button", { name: "More" }).click();
  await page.locator("#more").getByRole("link", { name: "Settings" }).click();
  await expect(page.locator("#more")).toBeHidden();
  await expect(page.getByRole("heading", { name: "People" })).toBeVisible();
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.waitForLoadState("networkidle");
    if (shots) await page.screenshot({ path: `${shots}/settings-${width}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.map((v) => `${v.id} ${v.nodes[0].target}`)).toEqual([]);
  }
});
