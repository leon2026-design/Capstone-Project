import { extractAudioMetadata } from "./audioMetadata";
import { reviewedVersionFromTitle } from "../metadata/versionDesignation";
import { sampleRoundtrip } from "../../scripts/sampleRoundtrip";

/** Receives a disposable uploaded copy, not a browser-supplied disk path. */
export async function inspectIntakeCopy(file: string) {
  const extracted = await extractAudioMetadata(file);
  if (extracted.status !== "OK") return {
    status: "FAILED", reason: extracted.error, metadata: null, roundtrip: null
  };
  const m = extracted.metadata;
  const metadata = {
    format: m.format, durationSeconds: m.durationSeconds,
    artist: m.artist, title: m.title, album: m.album, isrc: m.isrc,
    embeddedVersion: m.version,
    titleVersionHint: reviewedVersionFromTitle(m.title ?? ""),
    year: m.year ?? null, genre: m.genre ?? null, date: m.date ?? null,
    releaseDate: m.releaseDate ?? null,
    missing: ["artist", "title", "isrc"].filter(field => !m[field as "artist" | "title" | "isrc"])
  };
  if (!m.extensionMatchesFormat) return {
    status: "BLOCKED", reason: "EXTENSION_MISMATCH", metadata, roundtrip: null
  };
  const roundtrip = await sampleRoundtrip(file);
  if (roundtrip.status === "PASSED" && "recordingYear" in roundtrip && roundtrip.recordingYear) {
    metadata.year = roundtrip.recordingYear;
  }
  return {
    status: roundtrip.status,
    reason: "reason" in roundtrip ? roundtrip.reason : null,
    metadata, roundtrip
  };
}
