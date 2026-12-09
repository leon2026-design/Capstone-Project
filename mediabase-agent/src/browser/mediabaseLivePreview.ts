import { chromium, type Browser, type Page } from "@playwright/test";
import type { ExpectedFormState } from "../submission/formPreflight";
import { MEDIABASE_INSPECTION_URL, installReadOnlyInspectionGuard } from "./mediabaseReadOnlyInspection";

const TEXT = {
  submitterName: "Name", company: "Company", phone: "Phone", email: "Email",
  artist: "ExactArtist", featuredArtist: "FeaturedArtist", title: "ExactTitle",
  version: "MixVersion", isrc: "TrackIsrc", label: "LabelListing",
  officialReleaseDate: "OfficialReleaseDate", albumTitle: "CdTitle", albumUPC: "CdUpc",
  albumReleaseDate: "AlbumReleaseDate", artistWebsite: "ArtistWebUrl",
  comments: "AdditionalComments", hideUntil: "HideUntil"
} as const;
const RADIOS = {
  rememberInformation: "RememberMe", generativeAiAudioDeclaration: "HasAIContent",
  independentLabelDeclaration: "IsIndependentLabel",
  christmasHanukkahDeclaration: "IsChristmasOrHanukah",
  canadianContentDeclaration: "HasCanadianContent"
} as const;

export type LivePreviewResult = {
  textFieldsChecked: number;
  radioGroupsChecked: number;
  readyForSubmission: boolean;
} & ({ status: "LIVE_TEXT_PREVIEW_VERIFIED"; audioFilesAttached: 0 } |
  { status: "LIVE_AUDIO_PREVIEW_VERIFIED" | "LIVE_FORM_READY_FOR_OPERATOR" | "LIVE_SUBMISSION_OUTCOME_UNKNOWN"; audioFilesAttached: 1; audioHashVerified: true });
export type LivePreviewAudio = {
  path: string;
  recordingYear: string | null;
  remove(): Promise<void>;
  submitted?(timestamp: string): void;
  beginSubmit?(): Promise<void>;
};
export interface LiveFormPreview {
  open(plan: ExpectedFormState, audio?: LivePreviewAudio, nativeLayout?: boolean, liveRelease?: boolean): Promise<LivePreviewResult>;
  close(): Promise<void>;
}

/** Only server-held reviewed fields reach the DOM; never an audio file or path. */
export async function fillLiveTextPreview(page: Page, plan: ExpectedFormState, nativeLayout = false, liveRelease = false): Promise<LivePreviewResult> {
  if (Object.keys(plan.text).length !== Object.keys(TEXT).length ||
      Object.keys(plan.radios).length !== Object.keys(RADIOS).length) throw Error("LIVE_PLAN_INVALID");
  const text: Record<string, string> = {}, radios: Record<string, string> = {};
  for (const [key, name] of Object.entries(TEXT)) {
    const value = plan.text[key];
    if (typeof value !== "string" || value.length > 1500) throw Error("LIVE_PLAN_INVALID");
    text[name] = value;
  }
  for (const [key, name] of Object.entries(RADIOS)) {
    const value = plan.radios[key];
    if (key === "rememberInformation") {
      if (value !== "false") throw Error("LIVE_REMEMBER_DISABLED");
      radios[name] = "false";
    } else {
      if (value !== "yes" && value !== "no") throw Error("LIVE_DECLARATIONS_REQUIRED");
      radios[name] = String(value === "yes");
    }
  }
  // Also exercised against synthetic DOM fixtures, never live test data.
  const failure = await page.evaluate(({ text, radios, nativeLayout, liveRelease, expectedUrl }) => {
    const form = document.getElementById("app-frm-new-music-notification");
    if (!(form instanceof HTMLFormElement)) return "LIVE_FORM_CHANGED";
    if (liveRelease && (location.href !== expectedUrl || form.action.toLowerCase() !== expectedUrl.toLowerCase() || form.method !== "post" || form.enctype !== "multipart/form-data")) return "LIVE_FORM_CHANGED";
    const elements = Array.from(form.elements);
    const fields: Record<string, HTMLInputElement | HTMLTextAreaElement> = {};
    const choices: Record<string, HTMLInputElement[]> = {};
    const known = new Set([...Object.keys(text), ...Object.keys(radios), "AudioFile"]);
    for (const element of elements) {
      if (element instanceof HTMLInputElement && element.type === "hidden") continue;
      if ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement ||
           element instanceof HTMLSelectElement) &&
          !["submit", "button", "reset"].includes(element.type) && !known.has(element.name)) {
        return "LIVE_FORM_CHANGED";
      }
    }
    // Validate the complete contract before filling anything; never truncate values.
    for (const [name, value] of Object.entries(text)) {
      const matches = elements.filter(el => el.getAttribute("name") === name);
      const input = matches[0];
      if (matches.length !== 1 ||
          !(input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement &&
            ["text", "email", "tel", "url"].includes(input.type)) || input.disabled || input.readOnly) {
        return "LIVE_FIELD_CHANGED:" + name;
      }
      for (const attr of ["maxlength", "data-val-length-max"]) {
        const limit = input.getAttribute(attr);
        if (limit !== null && (!/^\d+$/.test(limit) || value.length > Number(limit))) {
          return "LIVE_FIELD_LENGTH:" + name;
        }
      }
      fields[name] = input;
    }
    for (const name of Object.keys(radios)) {
      const inputs = elements.filter(el => el.getAttribute("name") === name);
      if (inputs.length !== 2 || inputs.some(el => !(el instanceof HTMLInputElement) ||
          el.type !== "radio" || el.disabled) ||
          inputs.map(el => (el as HTMLInputElement).value).sort().join(",") !== "false,true") {
        return "LIVE_RADIO_CHANGED:" + name;
      }
      choices[name] = inputs as HTMLInputElement[];
    }
    const files = elements.filter(el => el instanceof HTMLInputElement && el.type === "file") as HTMLInputElement[];
    if (files.length !== 1 || files[0].name !== "AudioFile" || files[0].multiple || files[0].files?.length) {
      return "LIVE_FILE_CONTROL_CHANGED";
    }
    for (const [name, value] of Object.entries(text)) fields[name].value = value;
    for (const [name, value] of Object.entries(radios)) {
      for (const input of choices[name]) input.checked = input.value === value;
    }
    // Independent DOM read; no mock-only counters or invented submission IDs.
    for (const [name, value] of Object.entries(text)) {
      if (fields[name].value !== value) return "LIVE_TEXT_MISMATCH:" + name;
    }
    for (const [name, value] of Object.entries(radios)) {
      const checked = choices[name].filter(input => input.checked);
      if (checked.length !== 1 || checked[0].value !== value) return "LIVE_RADIO_MISMATCH:" + name;
    }
    if (liveRelease) return null;
    form.removeAttribute("action");
    form.addEventListener("submit", event => event.preventDefault(), true);
    for (const input of elements) {
      if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement ||
          input instanceof HTMLSelectElement || input instanceof HTMLButtonElement) {
        input.removeAttribute("formaction");
        input.disabled = true;
      }
    }
    for (const anchor of document.querySelectorAll("a")) anchor.removeAttribute("href");
    if (nativeLayout) {
      const notice = document.createElement("p");
      notice.id = "live-preview-notice";
      form.prepend(notice);
      return null;
    }
    // Format the actual live form locally; retain its controls and reviewed values.
    for (const label of form.querySelectorAll(".editor-label")) {
      if (label.nextElementSibling?.classList.contains("editor-field")) {
        label.parentElement?.classList.add("live-preview-field");
        if (label.nextElementSibling.querySelector('input[type="file"], textarea')) {
          label.parentElement?.classList.add("live-preview-wide");
        }
      }
    }
    const firstCard = form.querySelector(".mb-card");
    if (firstCard && !firstCard.querySelector("input, textarea, select")) {
      const guidelines = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = "Mediabase encoding guidelines";
      firstCard.before(guidelines);
      guidelines.append(summary, firstCard);
    }
    const shell = document.createElement("main");
    shell.id = "live-preview-shell";
    const title = document.createElement("h1");
    title.textContent = "Mediabase form preview";
    const notice = document.createElement("p");
    notice.id = "live-preview-notice";
    notice.textContent = "Reviewed text only. No audio attached. Upload and submission are disabled. This uses the actual site's form controls with local preview formatting; site validation has not been tested.";
    shell.append(title, notice, form);
    document.body.replaceChildren(shell);
    const style = document.createElement("style");
    style.id = "live-preview-style";
    style.textContent = `
      *, *::before, *::after { box-sizing: border-box; }
      html, body { min-width: 0 !important; width: auto !important; margin: 0 !important; }
      body { padding: 20px !important; background: #f4f6fa !important;
        color: #203047 !important; font: 14px/1.5 system-ui, sans-serif !important; }
      #live-preview-shell { width: 100%; max-width: 1000px; margin: 0 auto; }
      #live-preview-shell h1 { margin: 0 0 10px; font-size: 24px; }
      #live-preview-notice { background: #fff4d6; border: 1px solid #e7ce85;
        border-radius: 8px; padding: 12px 16px; margin: 0 0 18px; }
      #app-frm-new-music-notification { width: 100% !important; min-width: 0 !important; margin: 0 !important; }
      #app-frm-new-music-notification fieldset { display: contents !important; }
      #app-frm-new-music-notification div:not(.mb-card):not(.live-preview-field):not(.editor-label):not(.editor-field) {
        display: contents !important;
      }
      #app-frm-new-music-notification .mb-card { display: grid !important;
        grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 24px;
        padding: 20px !important; margin: 0 0 16px !important; width: 100% !important;
        min-width: 0 !important; background: white; border: 1px solid #dce2eb; border-radius: 10px; }
      #app-frm-new-music-notification .live-preview-field { display: block !important;
        min-width: 0 !important; width: auto !important; margin: 0 !important; padding: 0 !important; }
      #app-frm-new-music-notification .editor-label { display: block !important;
        font-weight: 600; margin: 0 0 5px; overflow-wrap: anywhere; }
      #app-frm-new-music-notification .editor-field { display: block !important; min-width: 0; }
      #app-frm-new-music-notification .live-preview-wide,
      #app-frm-new-music-notification h3, #app-frm-new-music-notification h6,
      #app-frm-new-music-notification p { grid-column: 1 / -1; }
      #app-frm-new-music-notification h3 { font-size: 18px; margin: 0; }
      #app-frm-new-music-notification h6 { font-size: 13px; margin: 0; font-weight: 400; }
      #app-frm-new-music-notification p { margin: 0; }
      #app-frm-new-music-notification input:not([type="radio"]):not([type="checkbox"]):not([type="hidden"]),
      #app-frm-new-music-notification textarea, #app-frm-new-music-notification select {
        display: block; width: 100% !important; max-width: 100% !important; min-width: 0 !important;
        min-height: 38px; padding: 8px 10px; border: 1px solid #d2dbe6; border-radius: 6px;
        background: #f7f9fc; color: #253650; opacity: 1; -webkit-text-fill-color: #253650;
        font: inherit; }
      #app-frm-new-music-notification textarea { min-height: 75px; resize: vertical; }
      #app-frm-new-music-notification input[type="radio"] { margin: 0 5px 0 12px; }
      #app-frm-new-music-notification button { padding: 8px 14px; margin: 4px 0 12px;
        font: inherit; border: 1px solid #ccd4df; border-radius: 6px; }
      #live-preview-shell details { margin-bottom: 16px; }
      #live-preview-shell summary { cursor: pointer; font-weight: 600; padding: 10px 0; }
      @media (max-width: 700px) {
        body { padding: 12px !important; }
        #app-frm-new-music-notification .mb-card { grid-template-columns: minmax(0, 1fr); padding: 14px !important; }
      }
    `;
    document.head.append(style);
    return null;
  }, { text, radios, nativeLayout, liveRelease, expectedUrl: MEDIABASE_INSPECTION_URL });
  if (failure) throw Error(failure);
  return { status: "LIVE_TEXT_PREVIEW_VERIFIED", textFieldsChecked: Object.keys(text).length,
    radioGroupsChecked: Object.keys(radios).length, audioFilesAttached: 0, readyForSubmission: false };
}

async function attachLiveAudio(page: Page, expected: NonNullable<ExpectedFormState["upload"]>, audio: LivePreviewAudio, liveRelease = false) {
  const input = page.locator('#app-frm-new-music-notification input[type="file"][name="AudioFile"]');
  await input.setInputFiles(audio.path);
  const observed = await input.evaluate(async (element: HTMLInputElement, liveRelease: boolean) => {
    const file = element.files?.[0];
    if (element.disabled === liveRelease || element.files?.length !== 1 || !file) return null;
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    return { name: file.name, size: file.size, sha256: Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") };
  }, liveRelease);
  if (!observed || observed.name !== expected.fileName || observed.size !== expected.size ||
      observed.sha256 !== expected.sha256) throw Error("LIVE_AUDIO_VERIFICATION_FAILED");
  if (liveRelease) return;
  await page.locator("#live-preview-notice").evaluate((notice, { name, year }) => {
    notice.textContent = "Reviewed form fields verified. Audio attached: " + name +
      ". The file matches the locally checked audio and tags." + (year ? " Recording year: " + year + "." : "") +
      " Submission is disabled. No audio was sent to Mediabase.";
  }, { name: observed.name, year: audio.recordingYear });
}

/** Fresh script-disabled browser, existing GET-only guard, then all networking frozen. */
export function createLiveFormPreview(
  launch: () => Promise<Browser> = () => chromium.launch({ headless: false, timeout: 15000, args: ["--window-size=1120,780"] })
): LiveFormPreview {
  let browser: Browser | undefined, activeAudio: LivePreviewAudio | undefined, opening = false;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let releaseWindowOpen = false;
  let closing: Promise<void> | undefined;
  function close() {
    if (closing) return closing;
    releaseWindowOpen = false;
    clearTimeout(expiry);
    const previous = browser;
    const audio = activeAudio;
    browser = undefined;
    activeAudio = undefined;
    closing = (async () => {
      try { await previous?.close(); }
      finally { await audio?.remove(); }
    })().finally(() => { closing = undefined; });
    return closing;
  }
  return {
    close,
    async open(plan, audio, nativeLayout, liveRelease = false) {
      if (liveRelease && !audio) throw Error("LIVE_AUDIO_REQUIRED");
      if (opening || releaseWindowOpen) throw Error("LIVE_PREVIEW_BUSY");
      opening = true;
      try {
        await close();
        activeAudio = audio;
        browser = await launch();
        const context = await browser.newContext({ viewport: null, javaScriptEnabled: liveRelease,
          serviceWorkers: "block", acceptDownloads: false });
        if (!liveRelease) await installReadOnlyInspectionGuard(context);
        const page = await context.newPage();
        page.setDefaultTimeout(15000);
        const response = await page.goto(MEDIABASE_INSPECTION_URL, { waitUntil: "load", timeout: 30000 });
        if (!response?.ok() || page.url() !== MEDIABASE_INSPECTION_URL) throw Error("LIVE_FORM_UNAVAILABLE");
        // Registered last: blocks ALL subsequent requests, including GET navigation.
        if (!liveRelease) await context.route("**/*", route => route.abort("blockedbyclient"));
        if (audio) {
          const validUploadForm = await page.locator("#app-frm-new-music-notification").evaluate(element =>
            element instanceof HTMLFormElement && element.method === "post" &&
            element.enctype === "multipart/form-data" && element.action.toLowerCase() === location.href.toLowerCase()
          );
          if (!plan.upload || !validUploadForm) throw Error("LIVE_FORM_CHANGED");
        }
        const result = await fillLiveTextPreview(page, plan, nativeLayout, liveRelease);
        if (audio) {
          if (liveRelease && !audio.beginSubmit) {
            const endpoint = MEDIABASE_INSPECTION_URL.toLowerCase();
            page.on("request", request => {
              if (request.method() === "POST" && request.url().toLowerCase() === endpoint) {
                audio.submitted?.(new Date().toISOString());
              }
            });
          }
          await attachLiveAudio(page, plan.upload!, audio, liveRelease);
          const current = browser;
          page.once("close", () => { if (browser === current) void close().catch(() => undefined); });
        }
        releaseWindowOpen = liveRelease;
        if (liveRelease && audio?.beginSubmit) {
          const submit = page.locator("#app-frm-new-music-notification").getByRole("button", { name: "Submit", exact: true });
          if (await submit.count() !== 1 || !await submit.isVisible() || !await submit.isEnabled()) throw Error("LIVE_SUBMIT_CONTROL_CHANGED");
          await audio.beginSubmit();
          const uploadFinished = page.waitForEvent("requestfinished", {
            predicate: request => request.method() === "POST" &&
              request.url().toLowerCase() === MEDIABASE_INSPECTION_URL.toLowerCase(),
            timeout: 60000
          }).catch(() => undefined);
          // A click can reach Mediabase even when Playwright loses the response.
          await submit.click({ timeout: 15000 }).catch(() => undefined);
          await uploadFinished;
          return { ...result, status: "LIVE_SUBMISSION_OUTCOME_UNKNOWN", readyForSubmission: false, audioFilesAttached: 1, audioHashVerified: true };
        }
        if (!liveRelease) {
          expiry = setTimeout(() => { void close().catch(() => undefined); }, 10 * 60_000);
          expiry.unref();
        }
        if (liveRelease) return { ...result, status: "LIVE_FORM_READY_FOR_OPERATOR", readyForSubmission: true, audioFilesAttached: 1, audioHashVerified: true };
        return audio
          ? { ...result, status: "LIVE_AUDIO_PREVIEW_VERIFIED", audioFilesAttached: 1, audioHashVerified: true }
          : result;
      } catch (error) {
        await close().catch(() => undefined);
        const code = error instanceof Error ? error.message : "";
        throw Error(/^LIVE_[A-Z_]+(?::[A-Za-z]+)?$/.test(code) ? code : "LIVE_PREVIEW_UNAVAILABLE");
      } finally { opening = false; }
    }
  };
}
