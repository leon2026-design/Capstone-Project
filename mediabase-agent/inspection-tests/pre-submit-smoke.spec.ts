import { expect, test, type BrowserContext, type Route } from "@playwright/test";
import { syntheticMediabaseFields } from "../scripts/smokeMediabasePreSubmit";
import { inspectPreSubmitDom, installPreSubmitGuard, reviewedMediabaseFields } from "../src/browser/mediabasePreSubmit";
import { MEDIABASE_INSPECTION_URL } from "../src/browser/mediabaseReadOnlyInspection";

const form = `
  <form id="app-frm-new-music-notification" action="${MEDIABASE_INSPECTION_URL}" method="POST" enctype="multipart/form-data">
    ${["Name", "Company", "Phone", "Email", "ExactArtist", "FeaturedArtist", "ExactTitle", "MixVersion", "TrackIsrc",
      "LabelListing", "OfficialReleaseDate", "CdTitle", "CdUpc", "AlbumReleaseDate", "ArtistWebUrl", "HideUntil"]
      .map(name => `<input name="${name}" type="text">`).join("")}
    <textarea name="AdditionalComments"></textarea>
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
  const result = await inspectPreSubmitDom(page, syntheticMediabaseFields);
  expect(result.textFieldsVerified).toHaveLength(17);
  expect(result.radioGroupsVerified).toHaveLength(5);
  expect(result.audioFilesSelected).toBe(0);
  expect(result.submitEvents).toBe(0);
  await expect(page.locator('[name="HasAIContent"][value="true"]')).toBeChecked();
  await expect(page.locator('[name="verification"]')).toHaveValue("untouched-opaque-fixture");
  await expect(page.locator('button[type="submit"]')).toBeDisabled();
  await expect(page.locator('[name="AudioFile"]')).toBeDisabled();
  await expect(page.locator('form')).toHaveAttribute("action", "about:blank");
  await expect(page.locator('h2')).toHaveText("Mediabase preview · Upload and submission disabled");
  expect(await page.locator("body").getAttribute("data-input-event")).toBeNull();
  expect(await page.locator("body").getAttribute("data-change-event")).toBeNull();
});

test("a changed control stops before any fictional values are entered", async ({ page }) => {
  await page.setContent(form.replace('name="OfficialReleaseDate"', 'name="differentControl"'));
  await expect(inspectPreSubmitDom(page, syntheticMediabaseFields)).rejects.toThrow("LIVE_TEXT_CONTROL_CHANGED:OfficialReleaseDate");
  await expect(page.locator('[name="Name"]')).toHaveValue("");
  await expect(page.locator('[name="HasAIContent"][value="true"]')).not.toBeChecked();
});

for (const maxlength of ['maxlength="5"', 'data-val-length-max="5"']) {
  test(`declared ${maxlength.split('=')[0]} rejects the field before populating the form`, async ({ page }) => {
    await page.setContent(form.replace('name="ExactTitle"', `name="ExactTitle" ${maxlength}`));
    await expect(inspectPreSubmitDom(page, syntheticMediabaseFields)).rejects.toThrow(/^LIVE_TEXT_TOO_LONG:ExactTitle$/);
    await expect(page.locator('[name="ExactTitle"]')).toHaveValue("");
    await expect(page.locator('[name="Name"]')).toHaveValue("");
  });
}

test("reviewed text and declarations map into live controls without local provenance or audio", async ({ page }) => {
  const fields = reviewedMediabaseFields({
    text: { title: "Reviewed Title", officialReleaseDate: "12/29/2026", comments: "Reviewed comments", submissionId: "local-only" },
    radios: { rememberInformation: "false", generativeAiAudioDeclaration: "no", canadianContentDeclaration: "yes" },
    upload: { fileName: "local-only.mp3", size: 41, sha256: "local-only" },
    submissionId: "local-only"
  });
  expect(fields).toEqual({
    text: { ExactTitle: "Reviewed Title", OfficialReleaseDate: "12/29/2026", AdditionalComments: "Reviewed comments" },
    radios: { RememberMe: "false", HasAIContent: "false", HasCanadianContent: "true" }
  });
  await page.setContent(form.replace('name="OfficialReleaseDate" type="text"', 'name="OfficialReleaseDate" type="date"'));
  await inspectPreSubmitDom(page, fields);
  await expect(page.locator('[name="OfficialReleaseDate"]')).toHaveValue("2026-12-29");
  await expect(page.locator('[name="AdditionalComments"]')).toHaveValue("Reviewed comments");
  await expect(page.locator('[name="HasCanadianContent"][value="true"]')).toBeChecked();
  await expect(page.locator('[name="HasCanadianContent"][value="true"]')).toBeDisabled();
  await expect(page.locator('[name="ExactTitle"]')).toHaveAttribute("readonly", "");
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
