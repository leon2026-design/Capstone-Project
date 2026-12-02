/** Opt-in smoke check of the public form using fictional values and a one-GET network boundary. */
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { installReadOnlyInspectionGuard, MEDIABASE_INSPECTION_URL } from "../src/browser/mediabaseReadOnlyInspection";

const values = {
  Name: "Capstone Test Submitter",
  Company: "Fictional Records",
  Phone: "6145550100",
  Email: "mediabase-smoke@example.invalid",
  ExactArtist: "Fictional Artist",
  ExactTitle: "Fictional Track",
  LabelListing: "Fictional Label",
  OfficialReleaseDate: "11/30/2026"
};
const declarations = {
  RememberMe: "false",
  HasAIContent: "true",
  IsIndependentLabel: "true",
  IsChristmasOrHanukah: "false",
  HasCanadianContent: "false"
};

export async function inspectPreSubmitDom(page: Page) {
  return page.evaluate(({ values, declarations, url }) => {
    const forms = document.querySelectorAll<HTMLFormElement>("form#app-frm-new-music-notification");
    const form = forms[0];
    if (forms.length !== 1 || form.method !== "post" || form.enctype !== "multipart/form-data" ||
        form.action.toLowerCase() !== url) throw new Error("EXPECTED_FORM_MISSING_OR_CHANGED");

    const fileInputs = form.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const audio = fileInputs[0];
    if (fileInputs.length !== 1 || audio.name !== "AudioFile" || audio.files?.length !== 0) {
      throw new Error("EXPECTED_EMPTY_AUDIO_INPUT_MISSING");
    }

    // Resolve and validate all controls before setting any test values.
    const text = Object.entries(values).map(([name, supplied]) => {
      const matches = form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`);
      const field = matches[0];
      if (matches.length !== 1 || field.form !== form || field.matches(":disabled") || field.readOnly ||
          !["text", "email", "tel", "date"].includes(field.type)) {
        throw new Error("LIVE_TEXT_CONTROL_CHANGED:" + name);
      }
      const value = name === "OfficialReleaseDate" && field.type === "date" ? "2026-11-30" : supplied;
      return { name, field, value };
    });
    const radios = Object.entries(declarations).map(([name, value]) => {
      const options = [...form.querySelectorAll<HTMLInputElement>(`input[type="radio"][name="${name}"]`)];
      const field = options.find(option => option.value === value);
      if (options.length !== 2 || options.map(option => option.value).sort().join(",") !== "false,true" || !field ||
          options.some(option => option.form !== form || option.matches(":disabled"))) {
        throw new Error("LIVE_RADIO_CONTROL_CHANGED:" + name);
      }
      return { name, field, options };
    });

    let submitEvents = 0;
    form.addEventListener("submit", event => {
      submitEvents++;
      event.preventDefault();
    }, true);
    for (const item of text) item.field.value = item.value;
    for (const item of radios) item.field.checked = true;

    if (text.some(item => item.field.value !== item.value) ||
        radios.some(item => !item.field.checked || item.options.some(option => option !== item.field && option.checked))) {
      throw new Error("LIVE_DOM_READBACK_MISMATCH");
    }
    if (audio.files?.length !== 0 || submitEvents !== 0) throw new Error("UNEXPECTED_FORM_ACTIVITY");
    return { textFieldsVerified: text.map(item => item.name), radioGroupsVerified: radios.map(item => item.name),
      audioFilesSelected: audio.files.length, submitEvents };
  }, { values, declarations, url: MEDIABASE_INSPECTION_URL });
}

export async function installPreSubmitGuard(context: BrowserContext) {
  const base = await installReadOnlyInspectionGuard(context);
  const activity = { documentGets: 0, blockedRequests: 0, attemptedWrites: 0 };
  // The last registered handler runs first. Send just the first exact GET to the shared
  // guard, which fetches it with redirects disabled. Disallow even passive assets here.
  await context.route("**/*", async route => {
    const request = route.request();
    if (activity.documentGets === 0 && request.method() === "GET" && request.resourceType() === "document" &&
        request.url() === MEDIABASE_INSPECTION_URL) {
      activity.documentGets++;
      await route.fallback();
      return;
    }
    activity.blockedRequests++;
    if (request.method() !== "GET") activity.attemptedWrites++;
    await route.abort("blockedbyclient");
  });
  return { activity, base };
}

async function main() {
  if (!process.argv.includes("--check-public-form")) {
    console.log("Use --check-public-form to run the fictional Mediabase pre-submit DOM check against the public form.");
    return;
  }
  const browser = await chromium.launch({ headless: true,
    executablePath: process.env.MEDIABASE_INSPECTION_CHROMIUM_PATH || undefined });
  try {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block", acceptDownloads: false });
    const { activity, base } = await installPreSubmitGuard(context);
    const page = await context.newPage();
    const response = await page.goto(MEDIABASE_INSPECTION_URL, { waitUntil: "load", timeout: 35000 });
    if (!response?.ok() || page.url() !== MEDIABASE_INSPECTION_URL ||
        !response.headers()["content-type"]?.toLowerCase().startsWith("text/html")) {
      const status = response?.status();
      throw new Error(status ? `PUBLIC_FORM_HTTP_${status}` : "PUBLIC_FORM_UNAVAILABLE");
    }
    const result = await inspectPreSubmitDom(page);
    await context.close();
    if (activity.documentGets !== 1 || activity.attemptedWrites !== 0 || base.blocked.length) {
      throw new Error("UNEXPECTED_NETWORK_ACTIVITY");
    }
    console.log(JSON.stringify({ observedAt: new Date().toISOString(), url: MEDIABASE_INSPECTION_URL,
      httpStatus: response.status(), javaScriptEnabled: false, ...result, ...activity }, null, 2));
  } finally {
    await browser.close();
  }
}

if (require.main === module) main().catch((error: unknown) => {
  // Provider or browser errors may contain details of the request; report only fixed codes.
  const code = error instanceof Error && error.message.match(/(?:EXPECTED_(?:FORM_MISSING_OR_CHANGED|EMPTY_AUDIO_INPUT_MISSING)|LIVE_(?:TEXT|RADIO)_CONTROL_CHANGED:[A-Za-z]+|LIVE_DOM_READBACK_MISMATCH|UNEXPECTED_[A-Z_]+|PUBLIC_FORM_HTTP_\d{3}|PUBLIC_FORM_UNAVAILABLE)$/)?.[0];
  console.error(code || "PUBLIC_FORM_CHECK_FAILED. Check connection, access or browser availability; stop if access is denied.");
  process.exitCode = 1;
});
