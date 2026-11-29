/** Separate public-form observation. Does not import MB-10 or its coordinator. */
import { chromium } from "@playwright/test";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MEDIABASE_INSPECTION_URL, installReadOnlyInspectionGuard, snapshotMediabaseForm, compareInspectionWithMock } from "../src/browser/mediabaseReadOnlyInspection";

async function main() {
  if (!process.argv.includes("--inspect-public-form")) {
    console.log("Read-only inspector is opt-in. Use --inspect-public-form to GET the public Mediabase form. No uploads or submissions.");
    return;
  }
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.MEDIABASE_INSPECTION_CHROMIUM_PATH || undefined });
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false });
    const guard = await installReadOnlyInspectionGuard(context);
    const page = await context.newPage();
    const response = await page.goto(MEDIABASE_INSPECTION_URL, { waitUntil: "domcontentloaded", timeout: 30000 });
    if (!response?.ok() || page.url().toLowerCase() !== MEDIABASE_INSPECTION_URL) {
      throw new Error("Form navigation did not reach the expected public page.");
    }
    const snapshot = await snapshotMediabaseForm(page);
    const mockPage = await context.newPage();
    await mockPage.setContent(await readFile(join(__dirname, "../fixtures/mock-mediabase.html"), "utf8"));
    const comparison = compareInspectionWithMock(snapshot, await snapshotMediabaseForm(mockPage));
    const report = { observedAt: new Date().toISOString(), url: MEDIABASE_INSPECTION_URL,
      mode: "READ_ONLY_PUBLIC_FORM", javaScriptEnabled: false, uploads: 0, submissions: 0,
      ...snapshot, comparison, blockedRequests: guard.blocked };
    const directory = await mkdtemp(join(tmpdir(), "mediabase-readonly-"));
    const path = join(directory, "form-observation.json");
    await writeFile(path, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    console.log(`Read-only observation saved: ${path}`);
    console.log("No fields filled, files selected, validation handlers invoked, or forms submitted.");
  } finally { await browser.close(); }
}
main().catch(() => {
  console.error("Read-only inspection could not complete. Stop and report the access/browser issue; do not try submitting the form.");
  process.exitCode = 1;
});
