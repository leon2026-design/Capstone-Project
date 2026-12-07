import { request as httpRequest } from "node:http";
import { test, expect } from "@playwright/test";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startAudioIntake, validateIntakeRequest, INTAKE_LIMITS
} from "../src/browser/audioIntakeServer";
import {
  buildMp3, buildWav, buildId3Tag, buildId3Frame, writeFixture
} from "./support/audioFixtures";

const tags = {
  artist: "Fictional Artist",
  title: "Glass Coast (Radio Mix)",
  album: "Low Tide",
  isrc: "USAAA2600001"
};

const hash = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

let app: Awaited<ReturnType<typeof startAudioIntake>>;
let temp: string;
let token: string;

test.beforeEach(async () => {
  temp = await fs.mkdtemp(join(tmpdir(), "intake-test-"));
  app = await startAudioIntake({ port: 0, tempRoot: temp });
  const html = await (await fetch(app.origin)).text();
  token = /data-session="([a-f0-9]+)"/.exec(html)![1];
});

test.afterEach(async () => {
  await app?.close();
  await fs.rm(temp, { recursive: true, force: true });
});

function selection(bytes: Buffer, relativePath = "folder/nested/song.mp3") {
  return { relativePath, size: bytes.length, sha256: hash(bytes) };
}

test("audio service check opens in its own browser tab", async ({page}) => {
  await page.goto(app.origin + "/ready");
  await expect(page.locator("body")).toContainText("MOS Audio Intake is ready.");
});

function headers(value: ReturnType<typeof selection>) {
  return {
    Origin: app.origin,
    "Content-Type": "application/octet-stream",
    "X-Intake-Token": token,
    "X-Audio-Selection": encodeURIComponent(JSON.stringify(value))
  };
}

async function send(bytes: Buffer, relativePath?: string) {
  return fetch(app.origin + "/api/file", {
    method: "POST",
    headers: headers(selection(bytes, relativePath)),
    body: new Uint8Array(bytes).buffer
  });
}

test("Back to Overview preserves the console return path and warns before discarding files", async ({ page }) => {
  const overview = "http://127.0.0.1:4319/";
  await page.route(overview, route => route.fulfill({
    contentType: "text/html",
    body: `<a href="${app.origin}/#from-console">Mediabase</a>`
  }));
  await page.goto(overview);
  await page.getByRole("link", { name: "Mediabase" }).click();
  const back = page.getByRole("button", { name: "Back to Overview" });
  await expect(page.locator("#back-to-console")).toBeHidden();
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await expect(page.locator("#main-content")).toBeFocused();
  await page.setViewportSize({ width: 375, height: 760 });
  await expect(back.locator("svg")).toBeVisible();
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await expect(back).toBeFocused();
  await expect(page).toHaveURL(app.origin + "/#from-console");
  await page.locator("#files").setInputFiles({
    name: "song.mp3", mimeType: "audio/mpeg", buffer: buildMp3(tags)
  });
  await expect(page.locator("#inspect")).toBeEnabled();
  page.once("dialog", dialog => dialog.dismiss());
  await back.click();
  await expect(page.locator("#inspect")).toBeEnabled();
  page.once("dialog", dialog => dialog.accept());
  await back.click();
  await expect(page).toHaveURL(overview);
});

test("direct intake visits stay on the page and explain how to return", async ({ page }) => {
  await page.goto(app.origin);
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(page.locator("#navigation-status")).toContainText("open Mediabase from the MOS console");
  await expect(page).toHaveURL(app.origin + "/");
});

test("MP3 and WAV copies retain tags and payloads and leave no uploaded audio", async () => {
  for (const [extension, bytes] of [
    ["mp3", buildMp3(tags)],
    ["wav", buildWav({ id3: tags })]
  ] as const) {
    const response = await send(bytes, `album/subfolder/song.${extension}`);
    expect(response.status).toBe(200);

    const report = await response.json();
    expect(report).toMatchObject({
      selectedBytesSha256: hash(bytes),
      sourceAccess: "BROWSER_READ_ONLY",
      originalDiskFileRehashed: false,
      actualApiCalls: 0,
      productionSubmissions: 0,
      result: {
        status: "PASSED",
        metadata: { title: tags.title, isrc: tags.isrc },
        roundtrip: {
          sourceUnchanged: true,
          audioPayloadUnchanged: true,
          realFileSubmitted: false
        }
      }
    });

    expect(JSON.stringify(report)).not.toContain(temp);
  }

  await app.close();
  expect(await fs.readdir(temp)).toEqual([]);
});

for (const format of ["mp3", "wav"]) {
  test(`${format} preserves a matching recording time and legacy year`, async () => {
    const id3 = buildId3Tag({ ...tags, year: "2026-05-01" }, 4, [
      buildId3Frame("TYER", Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from("2026", "utf16le")]), 4)
    ]);
    const bytes = format === "mp3" ? Buffer.concat([id3, buildMp3()]) : buildWav({ id3Bytes: id3 });
    const report = await (await send(bytes, `song.${format}`)).json();
    expect(report.result).toMatchObject({ status: "PASSED", roundtrip: {
      sourceUnchanged: true, audioPayloadUnchanged: true, preparedSha256: hash(bytes)
    } });
  });

  test(`${format} uses the current or future TYER when TDRC is older`, async () => {
    const currentYear = new Date().getFullYear();
    const id3 = buildId3Tag({ ...tags, year: `${currentYear - 1}-05-01` }, 4, [
      buildId3Frame("TYER", Buffer.concat([Buffer.from([0]), Buffer.from(String(currentYear + 1))]), 4)
    ]);
    const bytes = format === "mp3" ? Buffer.concat([id3, buildMp3()]) : buildWav({ id3Bytes: id3 });
    const report = await (await send(bytes, `song.${format}`)).json();
    expect(report.result).toMatchObject({ status: "PASSED", metadata: { year: String(currentYear + 1) },
      roundtrip: { sourceUnchanged: true, preparedSha256: hash(bytes) } });
  });
}

for (const [frame, value] of [["TYER", "2026"], ["TDRC", "20\u000026"]]) {
  test(`ambiguous ${frame} (${JSON.stringify(value)}) stays blocked while metadata is shown`, async () => {
    const id3 = buildId3Tag({ ...tags, year: "2026" }, 3, [
      buildId3Frame(frame, Buffer.concat([Buffer.from([0]), Buffer.from(value)]))
    ]);
    const report = await (await send(Buffer.concat([id3, buildMp3()]))).json();
    expect(report.result).toMatchObject({ status: "BLOCKED", reason: "DUPLICATE_ID3_FRAME",
      metadata: { artist: tags.artist }, roundtrip: { field: "year", sourceUnchanged: true } });
  });
}

test("extension mismatches and malformed audio do not invent metadata", async () => {
  const mismatch = await (await send(buildMp3(tags), "song.wav")).json();

  expect(mismatch.result).toMatchObject({
    status: "BLOCKED",
    reason: "EXTENSION_MISMATCH"
  });

  const malformed = await (await send(Buffer.from("not audio"))).json();

  expect(malformed.result).toMatchObject({
    status: "FAILED",
    reason: "UNSUPPORTED_FORMAT",
    metadata: null
  });
});

test("empty tags remain blocked and cannot become an approval", async () => {
  const report = await (await send(buildWav(), "untagged.wav")).json();

  expect(report.result.status).toBe("BLOCKED");
  expect(report.result.reason).toBe("NO_EXISTING_ID3_VALUES");
  expect(report.result.metadata.missing).toEqual(["artist", "title", "isrc"]);
});

test("foreign origins, missing tokens and rebinding hosts are rejected", async () => {
  const bytes = buildMp3(tags);
  const good = headers(selection(bytes));

  for (const overrides of [
    { Origin: "https://untrusted.example" },
    { "X-Intake-Token": "wrong" }
  ] as Array<Record<string, string>>) {
    const response = await fetch(app.origin + "/api/file", {
      method: "POST",
      headers: { ...good, ...overrides },
      body: new Uint8Array(bytes).buffer
    });

    expect(response.status).toBe(403);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
  }

  const status = await new Promise<number | undefined>((done, fail) => {
    const request = httpRequest(app.origin, {
      headers: { Host: "untrusted.example" }
    }, response => {
      response.resume();
      done(response.statusCode);
    });
    request.on("error", fail);
    request.end();
  });

  expect(status).toBe(403);

  const crossSite = await fetch(app.origin, {
    headers: {
      "Sec-Fetch-Site": "cross-site",
      "Sec-Fetch-Mode": "cors"
    }
  });

  expect(crossSite.status).toBe(403);
  expect(await fs.readdir(temp)).toEqual([]);
});

test("hash mismatches are refused before parsing", async () => {
  const bytes = buildMp3(tags);
  const value = { ...selection(bytes), sha256: "0".repeat(64) };

  const response = await fetch(app.origin + "/api/file", {
    method: "POST",
    headers: headers(value),
    body: new Uint8Array(bytes).buffer
  });

  expect(response.status).toBe(422);
  expect(await response.json()).toEqual({
    error: "UPLOAD_INTEGRITY_FAILED"
  });
});

for (const name of [
  "../song.mp3",
  "/private/song.mp3",
  "C:/private/song.mp3",
  "album\\song.mp3",
  "album/./song.wav",
  "song.txt"
]) {
  test(`refuses unsafe or unsupported relative selection: ${name}`, () => {
    expect(() =>
      validateIntakeRequest(selection(Buffer.from("audio"), name))
    ).toThrow("INVALID_FILE_SELECTION");
  });
}

test("refuses oversized, empty and malformed selection metadata", () => {
  const value = selection(Buffer.from("audio"));

  for (const change of [
    { size: 0 },
    { size: INTAKE_LIMITS.maxFileBytes + 1 },
    { sha256: "invalid" },
    { size: 1.5 }
  ]) {
    expect(() => validateIntakeRequest({ ...value, ...change })).toThrow();
  }
});

test("folder picker processes nested files and downloads an honest report", async ({ page }, info) => {
  const root = info.outputPath("folder");
  const original = buildMp3(tags);
  const originalPath = writeFixture(
    join(root, "nested", "track.mp3"), original
  );

  writeFixture(
    join(root, "nested", "wave.wav"), buildWav({ id3: tags })
  );
  writeFixture(join(root, "readme.txt"), Buffer.from("not audio"));

  const requests: string[] = [];
  page.on("request", request => requests.push(request.url()));

  await page.goto(app.origin);
  await page.locator("#folder").setInputFiles(root);

  await expect(page.locator("#selection-summary")).toContainText(
    "2 audio files selected; 1 other files ignored"
  );

  expect(await fs.readdir(temp)).toEqual([]);

  await page.locator("#inspect").click();

  await expect(page.locator("#progress")).toContainText(
    "Complete: 2 of 2", { timeout: 30_000 }
  );
  await expect(page.locator("#summary")).toContainText("2 passed");
  await expect(page.locator("#rows")).toContainText("track.mp3");

  const pending = page.waitForEvent("download");
  await page.locator("#json").click();
  const download = await pending;
  const report = JSON.parse(
    await fs.readFile((await download.path())!, "utf8")
  );

  expect(report.rows).toHaveLength(2);
  expect(report.originalDiskFilesRehashed).toBe(false);
  expect(report.rows.every(
    (r: any) => r.result.roundtrip.audioPayloadUnchanged
  )).toBe(true);

  expect(requests.every(url => url.startsWith(app.origin + "/"))).toBe(true);
  expect(await fs.readFile(originalPath)).toEqual(original);
});

test("folder drops exhaust directory batches and render metadata as text", async ({ page }) => {
  const title = '<img src=x onerror="window.injected=true">';
  const bytes = buildMp3({ ...tags, title });

  await page.goto(app.origin);

  await page.evaluate(({ bytes }) => {
    const file = (name: string) => ({
      name,
      isFile: true,
      file: (done: Function) =>
        done(new File([new Uint8Array(bytes)], name))
    });

    const directory = (name: string, entries: unknown[]) => ({
      name,
      isDirectory: true,
      createReader() {
        let i = 0;
        return {
          readEntries(done: Function) {
            done(i < entries.length ? [entries[i++]] : []);
          }
        };
      }
    });

    const root = directory("album", [
      file("first.mp3"),
      directory("nested", [file("second.mp3")])
    ]);

    const event = new Event("drop", {
      bubbles: true, cancelable: true
    });

    Object.defineProperty(event, "dataTransfer", {
      value: { items: [{ webkitGetAsEntry: () => root }] }
    });

    document.getElementById("drop")!.dispatchEvent(event);
  }, { bytes: Array.from(bytes) });

  await expect(page.locator("#selection-summary")).toContainText(
    "2 audio files selected"
  );

  await page.locator("#inspect").click();

  await expect(page.locator("#progress")).toContainText(
    "Complete: 2 of 2", { timeout: 30_000 }
  );

  await expect(page.locator("#rows")).toContainText(title);
  expect(await page.evaluate(
    () => (window as any).injected
  )).toBeUndefined();
  expect(await page.locator("#rows img").count()).toBe(0);
});

test("CSV neutralizes formula names and the page cannot be framed", async ({ page }) => {
  const response = await page.goto(app.origin);

  expect(response!.headers()["content-security-policy"]).toContain(
    "frame-ancestors 'none'"
  );

  await page.locator("#files").setInputFiles({
    name: "=formula.mp3",
    mimeType: "audio/mpeg",
    buffer: buildMp3(tags)
  });

  await page.locator("#inspect").click();

  await expect(page.locator("#progress")).toContainText(
    "Complete: 1 of 1", { timeout: 30_000 }
  );

  const pending = page.waitForEvent("download");
  await page.locator("#csv").click();

  const csv = await fs.readFile(
    (await (await pending).path())!, "utf8"
  );

  expect(csv).toContain("\"'=formula.mp3\"");
});

test("concurrent input is refused until the active upload finishes", async () => {
  const bytes = buildMp3(tags);
  const first = selection(bytes);
  let upload: import("node:http").ClientRequest;

  const finished = new Promise<number | undefined>((done, fail) => {
    upload = httpRequest(app.origin + "/api/file", {
      method: "POST",
      headers: { ...headers(first), "Content-Length": bytes.length }
    }, response => {
      response.resume();
      response.on("end", () => done(response.statusCode));
    });

    upload.on("error", fail);
    upload.write(bytes.subarray(0, 16));
  });

  try {
    for (let i = 0; i < 100 && !(await fs.readdir(temp)).length; i++) {
      await new Promise(done => setTimeout(done, 10));
    }

    expect((await fs.readdir(temp)).length).toBe(1);
    expect((await send(bytes)).status).toBe(409);
  } finally {
    upload!.end(bytes.subarray(16));
  }

  expect(await finished).toBe(200);
  expect(await fs.readdir(temp)).toEqual([]);
});

test("browser continues after a blocked file and shows both outcomes", async ({ page }) => {
  const duplicated = Buffer.concat([
    buildId3Tag({
      ...tags, isrc: ["USAAA2600001", "USAAA2600001"]
    }),
    buildMp3()
  ]);

  await page.goto(app.origin);
  await page.locator("#files").setInputFiles([
    {
      name: "a-blocked.mp3",
      mimeType: "audio/mpeg",
      buffer: duplicated
    },
    {
      name: "b-valid.wav",
      mimeType: "audio/wav",
      buffer: buildWav({ id3: tags })
    }
  ]);

  await page.locator("#inspect").click();

  await expect(page.locator("#progress")).toContainText(
    "Complete: 2 of 2", { timeout: 30_000 }
  );
  await expect(page.locator("#summary")).toContainText(
    "1 passed · 1 blocked"
  );
  await expect(page.locator("#rows")).toContainText(
    "DUPLICATE_ID3_FRAME"
  );
});

test("stop finishes the current file and prevents another file starting", async ({ page }) => {
  let release!: () => void;
  let requests = 0;
  const hold = new Promise<void>(done => { release = done; });

  await page.route("**/api/file", async route => {
    requests++;
    await hold;
    await route.fulfill({
      json: {
        relativePath: "first.mp3",
        result: { status: "BLOCKED", reason: "TEST_FIXTURE" }
      }
    });
  });

  await page.goto(app.origin);
  await page.locator("#files").setInputFiles([
    {
      name: "first.mp3",
      mimeType: "audio/mpeg",
      buffer: buildMp3(tags)
    },
    {
      name: "second.mp3",
      mimeType: "audio/mpeg",
      buffer: buildMp3(tags)
    }
  ]);

  await page.locator("#inspect").click();
  await expect.poll(() => requests).toBe(1);

  await page.locator("#stop").click();
  release();

  await expect(page.locator("#progress")).toContainText(
    "Stopped: 1 of 2"
  );
  expect(requests).toBe(1);
});

test("only the readiness message accepts a console origin", async () => {
  const origin = "https://example-script.googleusercontent.com";
  const headers = { Origin: origin };
  const ok = await fetch(app.origin + "/ready", { headers });
  expect(ok.headers.get("access-control-allow-origin")).toBe(origin);
  expect(await ok.text()).not.toContain(token);
  expect((await fetch(app.origin, { headers })).status).toBe(403);
  expect((await fetch(app.origin + "/ready", { headers: { Origin: origin + ".example.org" } })).status).toBe(403);
  expect((await fetch(app.origin + "/ready", { headers, method: "POST" })).status).toBe(403);
});

test("Mediabase mobile menu returns to the correct Apps Script deployment", async ({ page }) => {
  const url = "https://script.google.com/macros/s/demo_123/dev";
  await page.route(url + "**", route => route.fulfill({ body: "Console" }));
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto(app.origin + "/#from-console?console=" + encodeURIComponent(url));
  const menu = page.getByRole("button", { name: "Menu" });
  await menu.click();
  await expect(page.locator("#navigation button")).toHaveCount(5);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await menu.click();
  await page.locator('[data-console-view="reports"]').click();
  await expect(page).toHaveURL(url + "?workflow=reports");
});

test("return links reject foreign sites and untrusted query parameters", async ({ page }) => {
  for (const target of ["https://script.google.com.bad.example/macros/s/demo/dev",
    "https://script.google.com/macros/s/demo/dev?redirect=elsewhere"]) {
    await page.goto(app.origin + "/#from-console?console=" + encodeURIComponent(target));
    await expect(page.locator('[data-console-view="reports"]')).toBeHidden();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page.locator("#navigation-status")).toContainText("open Mediabase");
  }
});
