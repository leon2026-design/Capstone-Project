import type { BrowserContext, Page } from "@playwright/test";

export const MEDIABASE_INSPECTION_URL = "https://www2.mediabase.com/mbapp/newmusicnotification";
/** Exact document and same-origin passive assets only. No scripts, APIs or writes. */
export function permitsInspectionRequest(raw: string, method: string, resourceType: string): boolean {
  try {
    const url = new URL(raw);
    const target = new URL(MEDIABASE_INSPECTION_URL);
    if (url.origin !== target.origin || url.username || url.password || url.search || url.hash) return false;
    if (method !== "GET") return false;
    if (resourceType === "document") return url.pathname.toLowerCase() === target.pathname;
    return ["stylesheet", "image", "font"].includes(resourceType);
  } catch { return false; }
}
export async function installReadOnlyInspectionGuard(context: BrowserContext): Promise<{ blocked: { method: string; resourceType: string }[] }> {
  const blocked: { method: string; resourceType: string }[] = [];
  await context.route("**/*", async route => {
    const request = route.request();
    if (permitsInspectionRequest(request.url(), request.method(), request.resourceType())) {
      // Never let the browser follow a redirect outside the request policy.
      // Reject all redirects, including same-origin redirects, before navigation.
      try {
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0, timeout: 30000 });
        if (response.status() >= 300 && response.status() < 400) {
          blocked.push({ method: request.method(), resourceType: request.resourceType() });
          await route.abort("blockedbyclient");
        } else {
          await route.fulfill({ response });
        }
        await response.dispose();
      } catch {
        await route.abort("blockedbyclient").catch(() => undefined);
      }
    } else {
      // Do not record request bodies, query strings, cookies, auth headers or tokens.
      blocked.push({ method: request.method(), resourceType: request.resourceType() });
      await route.abort("blockedbyclient");
    }
  });
  return { blocked };
}
/** DOM attributes only: never fills controls, invokes validation handlers or submits. */
export async function snapshotMediabaseForm(page: Page) {
  return page.evaluate(() => {
    const forms = [...document.querySelectorAll("form")];
    const form = forms.find(f => Boolean(f.querySelector('input[type="file"]')));
    if (!form) throw new Error("No audio-submission form found; stop and inspect manually.");
    const instructionText = (root: Element): string => {
      const copy = root.cloneNode(true) as Element;
      copy.querySelectorAll('input, textarea, select, button, script, style, template, noscript, [hidden], [aria-hidden="true"], [style]').forEach(el => el.remove());
      return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
    };
    const fields = [...form.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input, textarea, select")]
      .filter(el => el.getAttribute("type")?.toLowerCase() !== "hidden")
      .map(el => ({
        tag: el.tagName.toLowerCase(), id: el.id, name: el.getAttribute("name"), type: el.getAttribute("type") ?? "text",
        labels: [...(el.labels ?? [])].map(label => instructionText(label)),
        required: el.hasAttribute("required"), ariaRequired: el.getAttribute("aria-required"),
        declaredRequired: el.getAttribute("data-val-required"),
        maxLength: el.getAttribute("maxlength"), declaredMaxLength: el.getAttribute("data-val-length-max"),
        emailRule: el.getAttribute("data-val-email"), pattern: el.getAttribute("pattern"),
        accept: el.getAttribute("accept"), multiple: el.hasAttribute("multiple"),
        // Radio defaults are policy-relevant; never capture entered text or selected file paths.
        radioValue: el.getAttribute("type") === "radio" ? el.getAttribute("value") : null,
        defaultChecked: el.getAttribute("type") === "radio" ? (el as HTMLInputElement).defaultChecked : null
      }));
    return {
      form: { id: form.id, action: form.getAttribute("action"), method: form.getAttribute("method"),
        enctype: form.getAttribute("enctype"), noValidate: form.noValidate },
      fields,
      visibleInstructions: instructionText(form).slice(0, 16000),
      hiddenControlCount: form.querySelectorAll('input[type="hidden"]').length,
      limits: "Declared DOM constraints only. JavaScript behavior and server acceptance are not tested."
    };
  });
}

export const MEDIABASE_FIELD_NAMES: Readonly<Record<string, string>> = {
  Name: "submitterName", Company: "company", Phone: "phone", Email: "email",
  RememberMe: "rememberInformation", ExactArtist: "artist", FeaturedArtist: "featuredArtist",
  ExactTitle: "title", MixVersion: "version", TrackIsrc: "isrc", LabelListing: "label",
  OfficialReleaseDate: "officialReleaseDate", CdTitle: "albumTitle", CdUpc: "albumUPC",
  AlbumReleaseDate: "albumReleaseDate", HasAIContent: "generativeAiAudioDeclaration",
  IsIndependentLabel: "independentLabelDeclaration", IsChristmasOrHanukah: "christmasHanukkahDeclaration",
  HasCanadianContent: "canadianContentDeclaration", ArtistWebUrl: "artistWebsite",
  AdditionalComments: "comments", HideUntil: "hideUntil", AudioFile: "audioFile"
};
type FormSnapshot = Awaited<ReturnType<typeof snapshotMediabaseForm>>;
/** Explicit observed-name mapping, not fuzzy matching or production field filling. */
export function compareInspectionWithMock(live: FormSnapshot, mock: FormSnapshot) {
  const describe = (fields: FormSnapshot["fields"]) => ({
    ids: fields.map(f => f.id), types: [...new Set(fields.map(f => f.type))],
    required: fields.some(f => f.required || f.ariaRequired === "true" || f.declaredRequired !== null),
    nativeRequired: fields.some(f => f.required), declaredMaxLengths: fields.map(f => f.declaredMaxLength),
    nativeMaxLengths: fields.map(f => f.maxLength), labels: fields.flatMap(f => f.labels),
    radioOptions: fields.filter(f => f.type === "radio").map(f => ({ value: f.radioValue, defaultChecked: f.defaultChecked })),
    fileConstraints: fields.filter(f => f.type === "file").map(f => ({ accept: f.accept, multiple: f.multiple }))
  });
  return { liveForm: live.form, mockForm: mock.form,
    fields: Object.entries(MEDIABASE_FIELD_NAMES).map(([liveName, mockName]) => {
      const liveFields = live.fields.filter(f => f.name === liveName);
      const mockFields = mock.fields.filter(f => f.name === mockName);
      return { liveName, mockName, missingLive: !liveFields.length, missingMock: !mockFields.length,
        live: describe(liveFields), mock: describe(mockFields) };
    }),
    unmappedLiveNames: [...new Set(live.fields.map(f => f.name))].filter(n => n && !(n in MEDIABASE_FIELD_NAMES)),
    caution: "Observed markup differences; not proof of live validation or submission compatibility." };
}
