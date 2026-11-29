import { test, expect, type BrowserContext, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { MEDIABASE_INSPECTION_URL, permitsInspectionRequest,
  installReadOnlyInspectionGuard, snapshotMediabaseForm, compareInspectionWithMock } from "../src/browser/mediabaseReadOnlyInspection";

const fixture = `<!doctype html><form id="public-form" method="post" action="/mbapp/NewMusicNotification" novalidate>
<input type="hidden" name="token" value="do-not-record-secret">
<span>Name:*</span><input id="Name" name="Name" data-val-required="Required" value="private-name">
<input id="TrackIsrc" name="TrackIsrc" data-val-length-max="20">
<input id="HasAIContent" name="HasAIContent" type="radio" value="false" checked>
<input id="HasAIContent" name="HasAIContent" type="radio" value="true">
<input id="AudioFile" name="AudioFile" type="file"><button type="submit">Submit</button></form>`;

test("permits only the exact public document and passive same-origin GET assets", () => {
  expect(permitsInspectionRequest(MEDIABASE_INSPECTION_URL, "GET", "document")).toBe(true);
  expect(permitsInspectionRequest("https://www2.mediabase.com/site.css", "GET", "stylesheet")).toBe(true);
  for (const [url, method, type] of [
    [MEDIABASE_INSPECTION_URL, "POST", "document"], [MEDIABASE_INSPECTION_URL, "GET", "fetch"],
    [MEDIABASE_INSPECTION_URL, "GET", "script"], [MEDIABASE_INSPECTION_URL + "?token=private", "GET", "document"],
    ["https://other.example/", "GET", "image"], ["https://www2.mediabase.com/mbapp/other", "GET", "document"],
    ["http://www2.mediabase.com/mbapp/newmusicnotification", "GET", "document"]
  ]) expect(permitsInspectionRequest(url, method, type)).toBe(false);
});

test("snapshots declared validation and radio defaults without text values or CSRF tokens", async ({ page }) => {
  await page.setContent(fixture);
  const result = await snapshotMediabaseForm(page);
  expect(result.form.noValidate).toBe(true);
  expect(result.fields.find(f => f.name === "Name")).toMatchObject({ required: false, declaredRequired: "Required" });
  expect(result.fields.find(f => f.name === "TrackIsrc")?.declaredMaxLength).toBe("20");
  expect(result.fields.filter(f => f.type === "radio").map(f => f.defaultChecked)).toEqual([true, false]);
  expect(result.fields.find(f => f.type === "file")).toMatchObject({ accept: null, multiple: false });
  expect(JSON.stringify(result)).not.toContain("do-not-record-secret");
  expect(JSON.stringify(result)).not.toContain("private-name");
});

test("guard aborts a POST and third-party resource before either can reach the network", async ({ context, page }) => {
  let escaped = 0;
  // Older route is a fake transport; the newer guard must run first.
  await context.route("**/*", async route => { escaped++; await route.fulfill({ body: fixture }); });
  const guard = await installReadOnlyInspectionGuard(context);
  await expect(page.goto(MEDIABASE_INSPECTION_URL, { waitUntil: "domcontentloaded" })).resolves.toBeTruthy();
  expect(escaped).toBe(1);
  await page.locator("button").click().catch(() => {}); // Synthetic fixture only: the POST must be aborted.
  expect(guard.blocked.some(r => r.method === "POST")).toBe(true);
  expect(escaped).toBe(1);
  await page.goto("https://other.example/").catch(() => {});
  expect(escaped).toBe(1);
});

test("live inspector source exposes no fill, upload or submit operations", () => {
  const source = readFileSync("scripts/inspectMediabaseReadOnly.ts", "utf8");
  expect(source).not.toMatch(/\.fill\(|\.click\(|\.setInputFiles\(|\.requestSubmit\(|\.submit\(/);
  expect(source).toContain("javaScriptEnabled: false");
  expect(source).not.toContain("submissionCoordinator");
});


test("route guard blocks actual write requests before invoking a transport", async () => {
  let handler!: (route: Route) => Promise<void>;
  const context = { route: async (_pattern: string, callback: typeof handler) => { handler = callback; } } as unknown as BrowserContext;
  const report = await installReadOnlyInspectionGuard(context);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    let continued = false; let aborted = false;
    await handler({ request: () => ({ url: () => MEDIABASE_INSPECTION_URL,
      method: () => method, resourceType: () => "document" }),
      fallback: async () => { continued = true; }, abort: async () => { aborted = true; }
    } as unknown as Route);
    expect(continued).toBe(false); expect(aborted).toBe(true);
  }
  expect(report.blocked).toHaveLength(4);
});

test("comparison reports explicit radio and validation differences", async ({ page }) => {
  await page.setContent(fixture);
  const live = await snapshotMediabaseForm(page);
  await page.setContent(readFileSync("fixtures/mock-mediabase.html", "utf8"));
  const comparison = compareInspectionWithMock(live, await snapshotMediabaseForm(page));
  const declaration = comparison.fields.find(f => f.liveName === "HasAIContent")!;
  expect(declaration.live.radioOptions.map(o => o.value)).toEqual(["false", "true"]);
  expect(declaration.mock.radioOptions.map(o => o.value)).toEqual(["yes", "no"]);
  expect(comparison.fields.find(f => f.liveName === "Name")?.live.nativeRequired).toBe(false);
  expect(comparison.fields.find(f => f.liveName === "Name")?.mock.nativeRequired).toBe(true);
});
