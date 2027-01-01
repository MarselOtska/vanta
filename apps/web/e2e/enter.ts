import { expect, type Page } from "@playwright/test";

export async function enter(page: Page, role: string) {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: role }).click();
  await expect(page).toHaveURL(/overview/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}
