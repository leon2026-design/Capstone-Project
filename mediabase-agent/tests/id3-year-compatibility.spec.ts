import { test, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import { readId3Values, updateId3Values } from '../src/submission/audioId3';
import { inspectWave, updateWaveTags } from '../src/submission/wavAudio';
import { sampleRoundtrip } from '../scripts/sampleRoundtrip';
import { prepareAudioFormPreview } from '../src/audio/audioFormPreparation';
import { buildId3Frame, buildId3Tag, buildMp3, buildWav } from './support/audioFixtures';

const tags = { artist: 'Fictional Artist', title: 'Fictional Song', isrc: 'USAAA2600001' };
function yearFrame(id: string, value: string, encoding = 3, version: 3 | 4 = 4) {
  let data: Buffer;
  if (encoding === 0 || encoding === 3) data = Buffer.from(value, encoding === 0 ? 'latin1' : 'utf8');
  else if (encoding === 1) data = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(value, 'utf16le')]);
  else data = Buffer.from(value, 'utf16le').swap16();
  return buildId3Frame(id, Buffer.concat([Buffer.from([encoding]), data]), version);
}
const tag = (frames: Buffer[], version: 3 | 4 = 4) => buildId3Tag(tags, version, frames);
const mp3 = (frames: Buffer[]) => Buffer.concat([tag(frames), buildMp3()]);

for (const encoding of [0, 1, 2, 3]) {
  for (const reverse of [false, true]) {
    test(`matching v2.4 year pair preserves both frames: encoding ${encoding}, reversed ${reverse}`, () => {
      const frames = [yearFrame('TDRC', '2026', encoding), yearFrame('TYER', '2026', encoding)];
      if (reverse) frames.reverse();
      const original = mp3(frames);
      expect(readId3Values(original).year).toBe('2026');
      const copy = updateId3Values(original, readId3Values(original));
      expect(copy).toEqual(original);
      for (const frame of frames) expect(copy.includes(frame)).toBe(true);
    });
  }
}

for (const encoding of [0, 1, 2, 3]) {
  test(`matching year pair permits one text terminator: encoding ${encoding}`, () => {
    const original = mp3([yearFrame('TDRC', '2026\0', encoding), yearFrame('TYER', '2026', encoding)]);
    expect(readId3Values(original).year).toBe('2026');
    expect(updateId3Values(original, readId3Values(original))).toEqual(original);
  });
}

test('UTF-16 big-endian BOM agrees with a UTF-8 year', () => {
  const legacy = buildId3Frame('TYER', Buffer.concat([
    Buffer.from([1, 0xfe, 0xff]), Buffer.from('2026', 'utf16le').swap16()
  ]), 4);
  const original = mp3([yearFrame('TDRC', '2026'), legacy]);
  expect(readId3Values(original).year).toBe('2026');
  expect(updateId3Values(original, readId3Values(original))).toEqual(original);
});

for (const value of ['2026\0other', '2026\0\0', '', ' 2026']) {
  test(`ambiguous or conflicting year stays blocked: ${JSON.stringify(value)}`, () => {
    const bytes = mp3([yearFrame('TDRC', value), yearFrame('TYER', '2026')]);
    expect(() => readId3Values(bytes)).toThrow('A mapped ID3 field has multiple frames.');
    expect(() => updateId3Values(bytes, { year: '2026' })).toThrow();
  });
}

test('duplicate same-ID frames and three-frame year groups remain blocked', () => {
  for (const frames of [
    [yearFrame('TDRC', '2026'), yearFrame('TDRC', '2026')],
    [yearFrame('TYER', '2026'), yearFrame('TYER', '2026')],
    [yearFrame('TDRC', '2026'), yearFrame('TYER', '2026'), yearFrame('TYER', '2026')]
  ]) expect(() => readId3Values(mp3(frames))).toThrow();
});

test('v2.3 alias pairs are readable and unrelated identity-frame blockers remain unchanged', () => {
  const oldVariant = tag([yearFrame('TYER', '2026', 0, 3), yearFrame('TDRC', '2026', 0, 3)], 3);
  expect(readId3Values(oldVariant).year).toBe('2026');
  const duplicateTitle = buildId3Frame('TIT2', Buffer.from('\x03Other Fictional Song'));
  expect(() => readId3Values(mp3([yearFrame('TDRC', '2026'), yearFrame('TYER', '2026'), duplicateTitle]))).toThrow();
});

test('prefers current or future TYER over an older TDRC without rewriting the tag', () => {
  const year = new Date().getFullYear();
  const original = mp3([yearFrame('TDRC', `${year - 1}-06-01`), yearFrame('TYER', String(year))]);
  const values = readId3Values(original);
  expect(values.year).toBe(String(year));
  expect(updateId3Values(original, values)).toEqual(original);
});

test('flags, malformed UTF-16 and missing BOM cannot use the compatibility exception', () => {
  const flagged = yearFrame('TYER', '2026'); flagged[9] = 2;
  const broken = buildId3Frame('TYER', Buffer.from([1, 0xff, 0xfe, 50]));
  const noBom = buildId3Frame('TYER', Buffer.concat([Buffer.from([1]), Buffer.from('2026', 'utf16le')]));
  for (const frame of [flagged, broken, noBom]) {
    expect(() => readId3Values(mp3([yearFrame('TDRC', '2026'), frame]))).toThrow();
  }
});

test('single full recording timestamps retain their complete value', () => {
  const original = mp3([yearFrame('TDRC', '2026-06-01T12:00:00')]);
  const values = readId3Values(original);
  expect(values.year).toBe('2026-06-01T12:00:00');
  expect(readId3Values(updateId3Values(original, values)).year).toBe(values.year);
});

test('updating another tag preserves both year frames and unrelated bytes', () => {
  const frames = [yearFrame('TDRC', '2026', 1), yearFrame('TYER', '2026', 3)];
  const privateFrame = buildId3Frame('PRIV', Buffer.from('fictional-owner\0data'), 4);
  const original = mp3([...frames, privateFrame]);
  const output = updateId3Values(original, { title: 'Reviewed Fictional Title' });
  for (const frame of [...frames, privateFrame]) expect(output.includes(frame)).toBe(true);
  expect(output.subarray(output.length - buildMp3().length)).toEqual(buildMp3());
  expect(readId3Values(output)).toMatchObject({ year: '2026', title: 'Reviewed Fictional Title' });
});

test('WAV preserves PCM and matching embedded year frames', () => {
  const id3 = tag([yearFrame('TDRC', '2026'), yearFrame('TYER', '2026')]);
  const original = buildWav({ id3Bytes: id3, riffInfo: { ...tags, year: '2026' } });
  const before = inspectWave(original);
  const after = inspectWave(updateWaveTags(original, before.id3));
  expect(after.pcm).toEqual(before.pcm);
  expect(after.format).toEqual(before.format);
  expect(after.chunks.find(chunk => chunk.id === 'id3 ')?.data).toEqual(id3);
});

for (const format of ['mp3', 'wav']) {
  test(`matching year pair completes ${format} roundtrip and reviewed form preparation`, async ({}, info) => {
    const id3 = tag([yearFrame('TDRC', '2026', 1), yearFrame('TYER', '2026', 3)]);
    const bytes = format === 'mp3' ? Buffer.concat([id3, buildMp3()]) : buildWav({ id3Bytes: id3 });
    const file = info.outputPath('fictional.' + format);
    await fs.mkdir(info.outputDir, { recursive: true });
    await fs.writeFile(file, bytes);
    expect(await sampleRoundtrip(file)).toMatchObject({ status: 'PASSED',
      sourceUnchanged: true, audioPayloadUnchanged: true, realFileApproved: false, realFileSubmitted: false });
    const prepared = await prepareAudioFormPreview(file, 'fictional.' + format, {
      fields: { ...tags, submitterName: 'Fictional Submitter', email: 'fiction@example.test',
        officialReleaseDate: '12/04/2026', generativeAiAudioDeclaration: 'no',
        independentLabelDeclaration: 'yes', christmasHanukkahDeclaration: 'no', canadianContentDeclaration: 'no' },
      reviewerName: 'Fictional Reviewer', confirmMetadata: true, confirmAudio: true, confirmMissingIsrc: false
    });
    expect(prepared).toMatchObject({ status: 'FORM_PREVIEW_PREPARED', readyForSubmission: false });
    expect(await fs.readFile(file)).toEqual(bytes);
  });
}
