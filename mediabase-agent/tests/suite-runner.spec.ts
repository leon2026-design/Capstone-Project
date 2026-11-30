import { test, expect } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { sampleRoundtrip } from "../scripts/sampleRoundtrip";
import { buildId3Tag, buildMp3, buildWav, writeFixture } from "./support/audioFixtures";

test('sample adapter verifies original, tags and audio for MP3 and WAV fixtures', async ({}, info) => {
  const tags = { artist: 'Fictional Artist', title: 'Fictional Song', album: 'Fictional Album' };
  for (const [extension, bytes] of [['mp3', buildMp3(tags)], ['wav', buildWav({ id3: tags })]] as const) {
    const source = writeFixture(info.outputPath(`source.${extension}`), bytes);
    expect(await sampleRoundtrip(source)).toMatchObject({ status: 'PASSED', sourceUnchanged: true,
      audioPayloadUnchanged: true, metadataReadbackPassed: true, realFileApproved: false, realFileSubmitted: false });
    expect(readFileSync(source)).toEqual(bytes);
  }
});

test('sample adapter reports duplicate metadata as blocked and preserves original', async ({}, info) => {
  const bytes = Buffer.concat([buildId3Tag({ title: 'Fictional Song', isrc: ['USAAA2600001', 'USAAA2600001'] }), buildMp3()]);
  const source = writeFixture(info.outputPath('duplicate.mp3'), bytes);
  expect(await sampleRoundtrip(source)).toMatchObject({ status: 'BLOCKED', reason: 'DUPLICATE_ID3_FRAME', field: 'isrc', sourceUnchanged: true });
  expect(readFileSync(source)).toEqual(bytes);
});

test('mock demo exits and closes its server when browser startup fails', async ({}, info) => {
  test.setTimeout(20_000);
  const unavailableBrowserCache = info.outputPath('no-browsers');
  mkdirSync(unavailableBrowserCache, { recursive: true });
  const result = spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', 'scripts/mb11Demo.ts'], {
    cwd: join(__dirname, '..'), encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: unavailableBrowserCache }
  });
  expect(result.error).toBeUndefined(); // A leaked listening server would leave the process alive until timeout.
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('Executable');
});
