import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { basename } from "node:path";
import { extractAudioMetadata } from "./audioMetadata";
import { confirmAudioSelection, matchAudioToRecording } from "./audioMatcher";
import { isValidDate, reviewAndApproveRecord, type DemoRecording } from "../metadata/recordValidation";
import { expectedFormState, FORM_TEXT_FIELDS, FORM_RADIO_FIELDS } from "../submission/formPreflight";
import { reviewedVersionFromTitle } from "../metadata/versionDesignation";
import { sampleRoundtrip } from "../../scripts/sampleRoundtrip";

export type AudioFormReview = {
  fields: Record<string, string>;
  reviewerName: string;
  confirmMetadata: true;
  confirmAudio: true;
  confirmMissingIsrc: boolean;
};

const declarations = FORM_RADIO_FIELDS.filter(field => field !== "rememberInformation");

export function validateAudioFormReview(value: unknown): AudioFormReview {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("REVIEW_REQUIRED");
  const r = value as AudioFormReview;

  if (Object.keys(r).some(key =>
    !["fields", "reviewerName", "confirmMetadata", "confirmAudio", "confirmMissingIsrc"].includes(key)
  )) throw Error("INVALID_REVIEW_FIELD");

  if (r.confirmMetadata !== true || r.confirmAudio !== true ||
      typeof r.confirmMissingIsrc !== "boolean" ||
      typeof r.reviewerName !== "string" || !r.reviewerName.trim() ||
      r.reviewerName.length > 120 || /[\x00-\x1f\x7f]/.test(r.reviewerName)) {
    throw Error("EXPLICIT_REVIEW_REQUIRED");
  }

  if (!r.fields || typeof r.fields !== "object" || Array.isArray(r.fields)) {
    throw Error("INVALID_REVIEW_FIELD");
  }

  const allowed = new Set<string>([...FORM_TEXT_FIELDS, ...declarations]);
  for (const [key, value] of Object.entries(r.fields)) {
    if (!allowed.has(key) || typeof value !== "string" ||
        value.length > 1500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
      throw Error("INVALID_REVIEW_FIELD");
    }
  }

  for (const key of ["submitterName", "email", "artist", "title", "officialReleaseDate"]) {
    if (!r.fields[key]?.trim()) throw Error(`REQUIRED_FIELD:${key}`);
  }

  if (!isValidDate(r.fields.officialReleaseDate)) throw Error("INVALID_RELEASE_DATE");
  if (r.fields.albumReleaseDate && !isValidDate(r.fields.albumReleaseDate)) {
    throw Error("INVALID_ALBUM_RELEASE_DATE");
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(r.fields.email)) throw Error("INVALID_EMAIL");
  if (declarations.some(key => !["yes", "no"].includes(r.fields[key]))) {
    throw Error("DECLARATIONS_REQUIRED");
  }
  if (!r.fields.isrc?.trim() && !r.confirmMissingIsrc) throw Error("ISRC_REVIEW_REQUIRED");

  return structuredClone(r);
}

/** Fill-only local preview. No production contract, submission ledger or sender is invoked. */
export async function prepareAudioFormPreview(file: string, relativePath: string, review: unknown) {
  const r = validateAudioFormReview(review);
  const before = await fs.readFile(file);
  const sha256 = createHash("sha256").update(before).digest("hex");
  const extraction = await extractAudioMetadata(file);

  if (extraction.status !== "OK" || !extraction.metadata.extensionMatchesFormat) {
    throw Error("AUDIO_UNREADABLE_OR_EXTENSION_MISMATCH");
  }

  const check = await sampleRoundtrip(file);
  if (check.status !== "PASSED") {
    return {
      status: "BLOCKED",
      reason: "reason" in check ? check.reason : "AUDIO_CHECK_BLOCKED",
      field: "field" in check ? check.field : null,
      roundtrip: check
    };
  }

  const draft: DemoRecording = {
    ...r.fields,
    recordingId: "LOCAL-" + createHash("sha256")
      .update(relativePath + ":" + sha256).digest("hex").slice(0, 32),
    recordSource: "MANUAL",
    artist: r.fields.artist.trim(),
    title: r.fields.title.trim(),
    isrc: r.fields.isrc?.trim().toUpperCase().replace(/[\s-]/g, "") || null,
    isrcValidation: {
      status: "missing",
      originalValue: extraction.metadata.isrc,
      reviewed: false
    },
    approvalStatus: "DRAFT",
    rememberInformation: false
  };

  // Corrections to identity tags need actual tag preparation, not a silent copy.
  for (const field of ["artist", "title", "isrc"] as const) {
    const embedded = extraction.metadata[field];
    const reviewed = draft[field];
    if (embedded &&
        String(embedded).normalize("NFKC").trim().toLowerCase() !==
        String(reviewed ?? "").normalize("NFKC").trim().toLowerCase()) {
      return { status: "BLOCKED", reason: "REVIEWED_AUDIO_TAG_CONFLICT", field };
    }
  }

  const embeddedVersion = extraction.metadata.version ||
    reviewedVersionFromTitle(extraction.metadata.title ?? "");

  if (embeddedVersion &&
      embeddedVersion.normalize("NFKC").trim().toLowerCase() !==
      String(draft.version ?? "").normalize("NFKC").trim().toLowerCase()) {
    return {
      status: "BLOCKED",
      reason: "REVIEWED_AUDIO_TAG_CONFLICT",
      field: "version"
    };
  }

  const match = matchAudioToRecording(draft, [extraction]);
  const selected = confirmAudioSelection(draft, match, file, {
    acknowledgeConflicts: true
  });
  const approved = reviewAndApproveRecord(selected, {}, {
    audioMatchResult: match,
    confirmMissingIsrc: r.confirmMissingIsrc
  });

  if (!before.equals(await fs.readFile(file))) throw Error("SOURCE_COPY_CHANGED");

  const id = "PREVIEW-" + randomUUID();
  const fileName = basename(relativePath);
  const upload = { fileName, size: before.length, sha256 };

  return {
    status: "FORM_PREVIEW_PREPARED",
    mode: "LOCAL_MOCK_FILL_ONLY",
    readyForSubmission: false,
    previewId: id,
    recordingId: approved.recordingId,
    relativePath,
    review: {
      reviewerName: r.reviewerName.trim(),
      reviewedAt: new Date().toISOString(),
      audioSha256: sha256,
      recordingYear: check.recordingYear ?? null
    },
    plan: expectedFormState(approved, upload, id),
    attachmentKind: "UNCHANGED_VERIFIED_LOCAL_COPY",
    sourceCopyUnchanged: true,
    actualApiCalls: 0,
    submissionAttempts: 0,
    note: "Local form preview only. Attached bytes are unchanged; tags are not rewritten. Sponsor contract and production readiness remain unapproved."
  };
}
