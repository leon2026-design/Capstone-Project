/** Opt-in smoke check of the public form using fictional values and a one-GET network boundary. */
import { openMediabasePreview, type MediabasePreviewFields } from "../src/browser/mediabasePreSubmit";
import { MEDIABASE_INSPECTION_URL } from "../src/browser/mediabaseReadOnlyInspection";

export const syntheticMediabaseFields: MediabasePreviewFields = {
  text: {
    Name: "Capstone Test Submitter",
    Company: "Fictional Records",
    Phone: "6145550100",
    Email: "mediabase-smoke@example.invalid",
    ExactArtist: "Fictional Artist",
    FeaturedArtist: "Fictional Featured Artist",
    ExactTitle: "Fictional Track",
    MixVersion: "Fictional Mix",
    TrackIsrc: "USAAA2600001",
    LabelListing: "Fictional Label",
    OfficialReleaseDate: "11/30/2026",
    CdTitle: "Fictional Album",
    CdUpc: "012345678901",
    AlbumReleaseDate: "12/29/2026",
    ArtistWebUrl: "https://artist.example.invalid/",
    AdditionalComments: "Fictional test comments",
    HideUntil: "12/30/2026"
  },
  radios: {
    RememberMe: "false",
    HasAIContent: "true",
    IsIndependentLabel: "true",
    IsChristmasOrHanukah: "false",
    HasCanadianContent: "false"
  }
};

async function main() {
  if (!process.argv.includes("--check-public-form")) {
    console.log("Use --check-public-form to run the fictional Mediabase pre-submit DOM check against the public form.");
    return;
  }
  const preview = await openMediabasePreview(syntheticMediabaseFields, true);
  try {
    console.log(JSON.stringify({ observedAt: new Date().toISOString(), url: MEDIABASE_INSPECTION_URL,
      ...preview.result }, null, 2));
  } finally {
    await preview.close();
  }
}

if (require.main === module) main().catch((error: unknown) => {
  // Provider or browser errors may contain details of the request; report only fixed codes.
  const code = error instanceof Error && error.message.match(/(?:EXPECTED_(?:FORM_MISSING_OR_CHANGED|EMPTY_AUDIO_INPUT_MISSING)|LIVE_(?:TEXT|RADIO)_CONTROL_CHANGED:[A-Za-z]+|LIVE_TEXT_TOO_LONG:[A-Za-z]+|LIVE_DOM_READBACK_MISMATCH|UNEXPECTED_[A-Z_]+|PUBLIC_FORM_HTTP_\d{3}|PUBLIC_FORM_UNAVAILABLE)$/)?.[0];
  console.error(code || "PUBLIC_FORM_CHECK_FAILED. Check connection, access or browser availability; stop if access is denied.");
  process.exitCode = 1;
});
