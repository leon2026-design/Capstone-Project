import { chromium, type BrowserContext, type Page } from "@playwright/test";
import type { ExpectedFormState } from "../submission/formPreflight";
import { installReadOnlyInspectionGuard, MEDIABASE_FIELD_NAMES, MEDIABASE_INSPECTION_URL } from "./mediabaseReadOnlyInspection";

export type MediabasePreviewFields = {
  text: Record<string, string>;
  radios: Record<string, "false" | "true">;
};

export class MediabasePreviewLengthError extends Error {
  constructor(readonly field: string) {
    super("LIVE_TEXT_TOO_LONG:" + field);
  }
}

export function reviewedMediabaseFields(plan: ExpectedFormState): MediabasePreviewFields {
  const text: MediabasePreviewFields["text"] = {};
  const radios: MediabasePreviewFields["radios"] = {};
  for (const [liveName, localName] of Object.entries(MEDIABASE_FIELD_NAMES)) {
    if (Object.hasOwn(plan.text, localName)) {
      text[liveName] = plan.text[localName];
    } else if (Object.hasOwn(plan.radios, localName)) {
      const value = plan.radios[localName];
      if (value !== "yes" && value !== "no" && value !== "false") {
        throw Error("REVIEWED_DECLARATION_REQUIRED");
      }
      radios[liveName] = value === "yes" ? "true" : "false";
    }
  }
  return { text, radios };
}

export async function inspectPreSubmitDom(page: Page, fields: MediabasePreviewFields) {
  const result = await page.evaluate(({ fields, url }) => {
    const forms = document.querySelectorAll<HTMLFormElement>("form#app-frm-new-music-notification");
    const form = forms[0];
    if (forms.length !== 1 || form.method !== "post" || form.enctype !== "multipart/form-data" ||
        form.action.toLowerCase() !== url) throw new Error("EXPECTED_FORM_MISSING_OR_CHANGED");

    const fileInputs = form.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const audio = fileInputs[0];
    if (fileInputs.length !== 1 || audio.name !== "AudioFile" || audio.files?.length !== 0) {
      throw new Error("EXPECTED_EMPTY_AUDIO_INPUT_MISSING");
    }

    const text = Object.entries(fields.text).map(([name, supplied]) => {
      const matches = form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        `input[name="${name}"], textarea[name="${name}"]`
      );
      const field = matches[0];
      if (matches.length !== 1 || field.form !== form || field.matches(":disabled") || field.readOnly ||
          !["text", "email", "tel", "url", "date", "textarea"].includes(field.type)) {
        throw new Error("LIVE_TEXT_CONTROL_CHANGED:" + name);
      }
      const value = field.type === "date" ? supplied.replace(/^(\d{2})\/(\d{2})\/(\d{4})$/, "$3-$1-$2") : supplied;
      return { name, field, value };
    });
    const tooLong = text.find(({ field, value }) => {
      const declaredMax = field.getAttribute("data-val-length-max");
      const lengths = [field.maxLength];
      if (declaredMax && /^\d+$/.test(declaredMax)) lengths.push(Number(declaredMax));
      return lengths.some(length => length >= 0 && value.length > length);
    });
    if (tooLong) return { tooLong: tooLong.name };

    const radios = Object.entries(fields.radios).map(([name, value]) => {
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
    form.action = "about:blank";
    for (const field of Array.from(form.elements)) {
      if (field instanceof HTMLInputElement) field.disabled = true;
      if (field instanceof HTMLButtonElement || field instanceof HTMLSelectElement) field.disabled = true;
      if (field instanceof HTMLTextAreaElement) field.readOnly = true;
    }
    for (const item of text) {
      if (item.field instanceof HTMLInputElement) item.field.disabled = false;
      item.field.readOnly = true;
      item.field.value = item.value;
    }
    for (const item of radios) item.field.checked = true;

    if (text.some(item => item.field.value !== item.value) ||
        radios.some(item => !item.field.checked || item.options.some(option => option !== item.field && option.checked))) {
      throw new Error("LIVE_DOM_READBACK_MISMATCH");
    }
    if (audio.files?.length !== 0 || !audio.disabled || submitEvents !== 0) {
      throw new Error("UNEXPECTED_FORM_ACTIVITY");
    }

    const notice = document.createElement("h2");
    notice.textContent = "Mediabase preview · Upload and submission disabled";
    document.body.prepend(notice);
    document.title = "Mediabase preview";
    return { textFieldsVerified: text.map(item => item.name), radioGroupsVerified: radios.map(item => item.name),
      audioFilesSelected: audio.files.length, submitEvents };
  }, { fields, url: MEDIABASE_INSPECTION_URL });
  if (result.tooLong !== undefined) throw new MediabasePreviewLengthError(result.tooLong);
  return result;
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

export async function openMediabasePreview(fields: MediabasePreviewFields, headless = false) {
  const browser = await chromium.launch({ headless,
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
    const result = await inspectPreSubmitDom(page, fields);
    if (activity.documentGets !== 1 || activity.attemptedWrites !== 0 || base.blocked.length) {
      throw new Error("UNEXPECTED_NETWORK_ACTIVITY");
    }
    return {
      result: { httpStatus: response.status(), javaScriptEnabled: false, ...result, ...activity },
      close: () => browser.close()
    };
  } catch (error) {
    await browser.close();
    throw error;
  }
}
