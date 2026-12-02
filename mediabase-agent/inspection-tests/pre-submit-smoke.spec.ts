import { expect, test, type BrowserContext, type Route } from "@playwright/test";
import { inspectPreSubmitDom, installPreSubmitGuard } from "../scripts/smokeMediabasePreSubmit";
import { MEDIABASE_INSPECTION_URL } from "../src/browser/mediabaseReadOnlyInspection";

const form = `
  <form id="app-frm-new-music-notification" action="${MEDIABASE_INSPECTION_URL}" method="POST" enctype="multipart/form-data">
    ${["Name", "Company", "Phone", "Email", "ExactArtist", "ExactTitle", "LabelListing", "OfficialReleaseDate"]
      .map(name => `<input name="${name}" type="text">`).join("")}
    ${["RememberMe", "HasAIContent", "IsIndependentLabel", "IsChristmasOrHanukah", "HasCanadianContent"]
      .map(name => `<input name="${name}" type="radio" value="true"><input name="${name}" type="radio" value="false" checked>`).join("")}
    <input name="AudioFile" type="file">
    <input name="verification" type="hidden" value="untouched-opaque-fixture">
    <button type="submit">Submit</button>
  </form>`;

test("synthetic values populate the expected controls without file selection, input events or submission", async ({ page }) => {
  await page.setContent(form);
  await page.evaluate(() => {
    document.addEventListener("input", () => { document.body.dataset.inputEvent = "seen"; }, true);
    document.addEventListener("change", () => { document.body.dataset.changeEvent = "seen"; }, true);
  });
  const result = await inspectPreSubmitDom(page);
  expect(result.textFieldsVerified).toHaveLength(8);
  expect(result.radioGroupsVerified).toHaveLength(5);
  expect(result.audioFilesSelected).toBe(0);
  expect(result.submitEvents).toBe(0);
  await expect(page.locator('[name="HasAIContent"][value="true"]')).toBeChecked();
  await expect(page.locator('[name="verification"]')).toHaveValue("untouched-opaque-fixture");
  expect(await page.locator("body").getAttribute("data-input-event")).toBeNull();
  expect(await page.locator("body").getAttribute("data-change-event")).toBeNull();
});

test("a changed control stops before any fictional values are entered", async ({ page }) => {
  await page.setContent(form.replace('name="OfficialReleaseDate"', 'name="differentControl"'));
  await expect(inspectPreSubmitDom(page)).rejects.toThrow("LIVE_TEXT_CONTROL_CHANGED:OfficialReleaseDate");
  await expect(page.locator('[name="Name"]')).toHaveValue("");
  await expect(page.locator('[name="HasAIContent"][value="true"]')).not.toBeChecked();
});

test("only a single exact public GET reaches the existing redirect-blocked guard", async () => {
  const handlers: ((route: Route) => Promise<void>)[] = [];
  const context = { route: async (_pattern: string, handler: (route: Route) => Promise<void>) => { handlers.push(handler); } } as unknown as BrowserContext;
  const { activity, base } = await installPreSubmitGuard(context);
  let fetchAttempts = 0, fulfilled = 0, aborted = 0;
  const request = async (url: string, method: string, resourceType: string) => {
    const route = {
      request: () => ({ url: () => url, method: () => method, resourceType: () => resourceType }),
      fallback: async () => handlers[0](route as unknown as Route),
      fetch: async (options: unknown) => {
        fetchAttempts++;
        expect(options).toMatchObject({ maxRedirects: 0, maxRetries: 0 });
        return { status: () => 302, dispose: async () => {} };
      },
      fulfill: async () => { fulfilled++; },
      abort: async () => { aborted++; }
    };
    await handlers[1](route as unknown as Route);
  };
  await request(MEDIABASE_INSPECTION_URL, "POST", "document");
  await request(MEDIABASE_INSPECTION_URL + "?unexpected", "GET", "document");
  await request(MEDIABASE_INSPECTION_URL, "GET", "document");
  await request(MEDIABASE_INSPECTION_URL, "GET", "document");
  await request("https://www2.mediabase.com/site.css", "GET", "stylesheet");
  expect(fetchAttempts).toBe(1);
  expect(fulfilled).toBe(0);
  expect(aborted).toBe(5);
  expect(activity).toEqual({ documentGets: 1, blockedRequests: 4, attemptedWrites: 1 });
  expect(base.blocked).toEqual([{ method: "GET", resourceType: "document" }]);
});
