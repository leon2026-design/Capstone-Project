# Matching legacy year compatibility

An inspected sponsor MP3 used ID3v2.4 with one TDRC frame and one legacy TYER
frame. Both contained 2026, with no frame flags. The parser previously rejected
the pair before the audio roundtrip could run.

The compatibility exception permits exactly one TYER and one TDRC in ID3v2.4,
with identical nonzero four-digit years, supported text encodings, and no flags.
One optional text terminator is permitted. Full dates, timestamps, conflicting
years, repeated same-ID frames, extra year frames and malformed values remain
blocked. The existing ID3v2.3 duplicate policy is unchanged.

A no-change roundtrip preserves both year frames. Updating another field retains
them. Existing explicit year-update behavior remains unchanged. Original audio
files are never rewritten by inspection.

This does not establish an official release date, approve metadata, or prove
Tag Editor or Mediabase acceptance. A year alone cannot prefill a complete date.
The other sponsor files require rescanning; only one actual MP3 was diagnosed.
Missing tags and unsupported tag variants remain separate compatibility work.

The added tests use synthetic MP3/WAV data, verify preservation, and exercise the
existing reviewed form preparation. They do not upload or submit sponsor audio.
