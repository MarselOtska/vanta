import { defineConfig } from "@playwright/test";
// Runs against the real stack: Postgres, the inspection API, the vision service and this app must be up.
export default defineConfig({
  testDir: "e2e", workers: 1, timeout: 180_000, expect: { timeout: 20_000 }, reporter: "list",
  use: { baseURL: process.env.WEB_URL ?? "http://127.0.0.1:3020", viewport: { width: 1440, height: 900 } },
});
