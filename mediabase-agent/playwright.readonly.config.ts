import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./inspection-tests",
  workers: 1,
  retries: 0,
  reporter: "line",
  timeout: 15000,
  use: {
    browserName: "chromium",
    // Inspect the page markup with site scripts and service workers disabled.
    javaScriptEnabled: false,
    serviceWorkers: "block",
    launchOptions: {
      executablePath: process.env.MEDIABASE_INSPECTION_CHROMIUM_PATH || undefined
    }
  }
});
