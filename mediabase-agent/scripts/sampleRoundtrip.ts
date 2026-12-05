import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join, isAbsolute } from "node:path";
import { extractAudioMetadata } from "../src/audio/audioMetadata";
import { AudioTagFormatError, readId3Values, updateId3Values } from "../src/submission/audioId3";
import { decodeMpegAudio, extractMpegAudioPayload } from "../src/submission/audioPreparation";
import { inspectWave, updateWaveTags } from "../src/submission/wavAudio";

const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");

/** Technical roundtrip only: retains existing tags, never supplies missing sponsor values. */
export async function sampleRoundtrip(source: string) {
  if (!source || !isAbsolute(source)) throw Error("An explicit absolute sample path is required.");
  const info = await fs.lstat(source);
  if (!info.isFile() || info.isSymbolicLink()) throw Error("Sample must be a regular file.");
  const original = await fs.readFile(source), originalHash = digest(original);
  const directory = await fs.mkdtemp(join(tmpdir(), "mos-sample-roundtrip-"));
  try {
    const metadata = await extractAudioMetadata(source);
    assert.equal(metadata.status, "OK", "Sample metadata extraction failed.");
    if (metadata.status !== "OK") throw Error("Sample metadata extraction failed.");
    const { format, durationSeconds, sampleRate, channels, bitDepth } = metadata.metadata;
    const tags = format === "MP3" ? readId3Values(original) : inspectWave(original).id3;
    if (!Object.values(tags).some(Boolean)) return {
      status: "BLOCKED", reason: "NO_EXISTING_ID3_VALUES", sourceUnchanged: true, sourceSha256: originalHash,
      note: "Metadata inspection succeeded. Reviewed values are needed before a tag roundtrip; none were invented."
    };
    const prepared = format === "MP3" ? updateId3Values(original, tags) : updateWaveTags(original, tags);
    const copy = join(directory, `roundtrip.${format.toLowerCase()}`);
    await fs.writeFile(copy, prepared, { flag: "wx" });
    const written = await fs.readFile(copy);
    assert.deepEqual(format === "MP3" ? readId3Values(written) : inspectWave(written).id3, tags);
    const beforePayload = format === "MP3" ? extractMpegAudioPayload(original) : inspectWave(original).pcm;
    const afterPayload = format === "MP3" ? extractMpegAudioPayload(written) : inspectWave(written).pcm;
    assert.deepEqual(afterPayload, beforePayload, "Audio payload changed.");
    if (format === "MP3") assert.deepEqual(await decodeMpegAudio(afterPayload), await decodeMpegAudio(beforePayload));
    else assert.deepEqual(inspectWave(written).format, inspectWave(original).format);
    const readback = await extractAudioMetadata(copy);
    assert.equal(readback.status, "OK");
    return { status: "PASSED", method: "real-file local tag roundtrip, existing values only",
      format, durationSeconds, sampleRate, channels, bitDepth, recordingYear: tags.year?.slice(0, 4) ?? null,
      sourceSha256: originalHash, preparedSha256: digest(written), audioPayloadSha256: digest(beforePayload),
      audioPayloadUnchanged: true, decodedAudioUnchanged: true, metadataReadbackPassed: true,
      sourceUnchanged: true, realFileApproved: false, realFileSubmitted: false,
      missing: ["title", "artist", "album", "isrc", "year", "genre", "comments"]
        .filter(field => !metadata.metadata[field as keyof typeof metadata.metadata]),
      note: "No sponsor values supplied, no approval manufactured, no upload. Tag Editor and destination checks remain manual." };
  } catch (error) {
    if (error instanceof AudioTagFormatError) return {
      status: "BLOCKED", reason: error.code, field: error.field, sourceUnchanged: true, sourceSha256: originalHash,
      note: "Existing parser rejects this tag variant; review compatibility before modifying any copy."
    };
    throw error;
  } finally {
    try { assert.equal(digest(await fs.readFile(source)), originalHash, "Original sample changed."); }
    finally { await fs.rm(directory, { recursive: true, force: true }); }
  }
}

if (require.main === module) sampleRoundtrip(process.argv[2]).then(result => {
  console.log(JSON.stringify(result));
}).catch(() => { console.error("Real sample roundtrip failed; inspect format, decode and preservation assertions locally."); process.exitCode = 1; });
