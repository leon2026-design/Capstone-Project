import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs, createWriteStream } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve, extname, dirname, basename } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";

import { createLiveFormPreview, type LiveFormPreview, type LivePreviewAudio } from "./mediabaseLivePreview";
import { compareFormState, type ExpectedFormState, type ObservedFormState } from "../submission/formPreflight";
import { validateAudioFormReview, type AudioFormReview } from "../audio/audioFormPreparation";
import { createReleaseHistory, type ReleaseOutcome } from "./releaseHistory";

const { safeEnv } = require("../../scripts/local-environment.cjs") as {
  safeEnv: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
};

export const INTAKE_LIMITS = {
  maxFileBytes: 256 * 1024 * 1024,
  maxFiles: 1000,
  maxSessionBytes: 8 * 1024 ** 3
};

export type IntakeRequest = {
  relativePath: string;
  size: number;
  sha256: string;
};

export function validateIntakeRequest(value: unknown): IntakeRequest {
  const v = value as IntakeRequest;
  if (!v || typeof v.relativePath !== "string" || v.relativePath.length > 1024 ||
      /[\\\x00-\x1f\x7f]/.test(v.relativePath) || v.relativePath.startsWith("/") ||
      v.relativePath.split("/").some(p => !p || p === "." || p === ".." || p.includes(":")) ||
      ![".mp3", ".wav", ".wave"].includes(extname(v.relativePath).toLowerCase()) ||
      !Number.isSafeInteger(v.size) || v.size <= 0 || v.size > INTAKE_LIMITS.maxFileBytes ||
      typeof v.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(v.sha256)) {
    throw Error("INVALID_FILE_SELECTION");
  }
  return v;
}

async function writeVerifiedCopy(req: IncomingMessage, path: string, expected: { size: number; sha256: string }) {
  let bytes = 0;
  const hash = createHash("sha256");
  const meter = new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > expected.size) return callback(Error("UPLOAD_SIZE_MISMATCH"));
      hash.update(chunk);
      callback(null, chunk);
    }
  });
  await pipeline(req, meter, createWriteStream(path, { flags: "wx", mode: 0o600 }));
  if (bytes !== expected.size || hash.digest("hex") !== expected.sha256) throw Error("UPLOAD_INTEGRITY_FAILED");
}

async function runInspection(file: string, mbRoot: string, review?: AudioFormReview, relativePath?: string): Promise<unknown> {
  const reviewPath = join(dirname(file), "review.json");
  if (review) await fs.writeFile(reviewPath, JSON.stringify(review), { flag: "wx", mode: 0o600 });
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [
      "--max-old-space-size=512", "--import", "tsx",
      ...review ? [join(mbRoot, "scripts/audioFormFile.ts"), file, reviewPath, relativePath!] : [join(mbRoot, "scripts/audioIntakeFile.ts"), file]
    ], {
      cwd: mbRoot,
      shell: false,
      windowsHide: true,
      env: {
        ...safeEnv(process.env),
        TMPDIR: dirname(file), TMP: dirname(file), TEMP: dirname(file)
      },
      stdio: ["ignore", "pipe", "pipe"]
    });

    let stdout = "", failed = false, timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, 120_000);

    child.stdout.on("data", data => {
      stdout += data.toString();
      if (Buffer.byteLength(stdout) > 128 * 1024) {
        failed = true;
        child.kill("SIGKILL");
      }
    });

    child.stderr.resume();

    child.once("error", () => {
      clearTimeout(timer);
      fail(Error("INSPECTION_START_FAILED"));
    });

    child.once("close", code => {
      clearTimeout(timer);
      if (timedOut) return fail(Error("FILE_TIME_LIMIT"));
      if (failed) return fail(Error("RESULT_TOO_LARGE"));
      try {
        const result = JSON.parse(stdout);
        if (!["PASSED", "BLOCKED", "FAILED", "FORM_PREVIEW_PREPARED"].includes(result.status) ||
            ![0, 1].includes(code ?? -1)) throw Error();
        done(result);
      } catch {
        fail(Error("INSPECTION_FAILED"));
      }
    });
  });
}

export async function startAudioIntake(options: {
  port?: number;
  mbRoot?: string;
  tempRoot?: string;
  livePreview?: LiveFormPreview;
  historyPath?: string;
} = {}) {
  const mbRoot = options.mbRoot ?? resolve(__dirname, "../..");
  const assets = join(mbRoot, "web/audio-intake");
  const token = randomBytes(32).toString("hex");
  let origin = "", busy = false, fileCount = 0, sessionBytes = 0;
  const pending = new Set<Promise<void>>();
  const temporaryDirectories = new Set<string>();
  const makeTemporaryDirectory = async () => {
    const directory = await fs.mkdtemp(join(options.tempRoot ?? tmpdir(), "mos-intake-copy-"));
    temporaryDirectories.add(directory);
    return directory;
  };
  const removeTemporaryDirectory = async (directory: string) => {
    await fs.rm(directory, { recursive: true, force: true });
    temporaryDirectories.delete(directory);
  };
  let closing = false;
  const releaseHistory = createReleaseHistory(options.historyPath ?? (options.port === 0
    ? join(tmpdir(), 'mos-test-release-history-' + token + '.json')
    : join(process.env.LOCALAPPDATA || join(homedir(), ".mos"), "MOS", "mediabase-history.json")));
  const livePreview = options.livePreview ??
    (process.env.MEDIABASE_LIVE_FORM_PREVIEW === "true" ? createLiveFormPreview() : undefined);
  let liveBusy = false, latestPreparedId = "";
  const previews = new Map<string, { plan: ExpectedFormState; expires: number; verified: boolean; staged?: boolean; recordingYear: string | null }>();
  const expiryTimer = setInterval(() => {
    for (const [id, item] of previews) if (item.expires < Date.now()) previews.delete(id);
  }, 60_000);
  expiryTimer.unref();

  const json = (res: ServerResponse, code: number, value: unknown) => {
    if (!res.destroyed) {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(value));
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url;
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Content-Security-Policy",
      `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-src 'self'; img-src 'none'; frame-ancestors ${path === "/form-preview" ? "'self'" : "'none'"}; base-uri 'none'; form-action 'none'`);

    if (closing || req.headers.host !== new URL(origin).host) {
      return json(res, 403, { error: "LOCAL_HOST_REQUIRED" });
    }
    // Only expose the static readiness message to the console. Audio, HTML
    // and session endpoints retain their existing same-origin checks.
    const caller = req.headers.origin;
    const consoleProbe = path === "/ready" && caller && (
      caller === "http://127.0.0.1:4319" || caller === "https://script.google.com" ||
      /^https:\/\/[a-z0-9-]+-script\.googleusercontent\.com$/.test(caller)
    );
    if (consoleProbe && (req.method === "GET" || req.method === "OPTIONS")) {
      res.setHeader("Access-Control-Allow-Origin", caller);
      res.setHeader("Vary", "Origin");
      if (req.method === "OPTIONS") {
        res.setHeader("Access-Control-Allow-Methods", "GET");
        res.setHeader("Access-Control-Allow-Private-Network", "true");
        res.writeHead(204).end();
        return;
      }
    } else if (caller && caller !== origin) {
      return json(res, 403, { error: "SAME_ORIGIN_REQUIRED" });
    }

    if (req.method === "GET" && path === "/ready") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("MOS Audio Intake is ready. Return to the console and open real audio intake.");
      return;
    }
    if (req.method === "GET" && ["/", "/app.js", "/style.css", "/review.js", "/form-fields.js", "/form-flow.js", "/form-preview", "/form-preview.css"].includes(path ?? "")) {
      if (req.headers["sec-fetch-site"] === "cross-site" &&
          req.headers["sec-fetch-mode"] !== "navigate") {
        return json(res, 403, { error: "SAME_ORIGIN_REQUIRED" });
      }
      const name = path === "/" ? "index.html" : path === "/form-preview" ? "form-preview.html" : path!.slice(1);
      const body = (await fs.readFile(join(assets, name), "utf8"))
        .replace("__INTAKE_TOKEN__", token)
        .replace("__MAX_FILE_BYTES__", String(INTAKE_LIMITS.maxFileBytes));

      res.writeHead(200, {
        "Content-Type": name.endsWith("html")
          ? "text/html; charset=utf-8"
          : name.endsWith("js")
            ? "text/javascript; charset=utf-8"
            : "text/css; charset=utf-8"
      });
      res.end(body);
      return;
    }

    if (path === "/api/release-history") {
      if (req.headers["x-intake-token"] !== token || req.headers["sec-fetch-site"] === "cross-site") {
        return json(res, 403, { error: "SESSION_REQUIRED" });
      }
      try {
        if (req.method === "POST" && caller === origin) {
          let payload = "";
          for await (const chunk of req) {
            payload += chunk;
            if (payload.length > 4096) return json(res, 413, { error: "REQUEST_TOO_LARGE" });
          }
          const { id, outcome, confirmation } = JSON.parse(payload);
          if (typeof id !== "string" || !["CONFIRMED", "REJECTED", "NOT_SENT"].includes(outcome) ||
              typeof confirmation !== "string" || confirmation.length > 240) {
            return json(res, 400, { error: "INVALID_RELEASE_OUTCOME" });
          }
          await releaseHistory.resolve(id, outcome as ReleaseOutcome, confirmation.trim());
        } else if (req.method !== "GET") return json(res, 405, { error: "METHOD_NOT_ALLOWED" });
        return json(res, 200, { entries: await releaseHistory.list() });
      } catch {
        return json(res, 422, { error: "RELEASE_HISTORY_UNAVAILABLE" });
      }
    }

    if (req.method === "POST" && (path === "/api/live-form-preview" || path === "/api/live-release")) {
      if (req.headers.origin !== origin || req.headers["x-intake-token"] !== token ||
          req.headers["sec-fetch-site"] === "cross-site") {
        return json(res, 403, { error: "SESSION_REQUIRED" });
      }
      const liveRelease = path === "/api/live-release";
      const submitNow = liveRelease && req.headers["x-confirm-submit-now"] === "true";
      const batch = submitNow && req.headers["x-submit-staged"] === "true";
      if (liveRelease && (req.headers["x-confirm-live-release"] !== "true" || req.headers["content-type"] !== "application/octet-stream")) return json(res, 400, { error: "LIVE_RELEASE_CONFIRMATION_REQUIRED" });
      if (!livePreview) return json(res, 409, { error: "LIVE_PREVIEW_DISABLED" });
      if (liveBusy || busy) return json(res, 409, { error: "LIVE_PREVIEW_BUSY" });
      liveBusy = true;
      let audio: LivePreviewAudio | undefined;
      let opened = false;
      let historyId: string | undefined;
      try {
        if (req.headers["content-type"] === "application/octet-stream") {
          const id = req.headers["x-live-preview-id"];
          if (req.headers["x-confirm-audio-preview"] !== "true" || typeof id !== "string") {
            return json(res, 400, { error: "EXPLICIT_LIVE_PREVIEW_REQUIRED" });
          }
          const saved = previews.get(id);
          const upload = saved?.plan.upload;
          if (!saved?.verified || (batch ? !saved.staged : id !== latestPreparedId) || saved.expires <= Date.now() || !upload) {
            return json(res, 409, { error: "VERIFIED_LOCAL_PREVIEW_REQUIRED" });
          }
          const name = upload.fileName;
          if (name !== basename(name) || /[\\/:*?"<>|\x00-\x1f\x7f]/.test(name) ||
              /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])\./i.test(name) ||
              ![".mp3", ".wav", ".wave"].includes(extname(name).toLowerCase()) ||
              Number(req.headers["content-length"]) !== upload.size ||
              upload.size <= 0 || upload.size > INTAKE_LIMITS.maxFileBytes) {
            return json(res, 400, { error: "INVALID_FILE_SELECTION" });
          }
          if (fileCount >= INTAKE_LIMITS.maxFiles || sessionBytes + upload.size > INTAKE_LIMITS.maxSessionBytes) {
            return json(res, 413, { error: "SESSION_LIMIT_RESTART_REQUIRED" });
          }
          fileCount++;
          sessionBytes += upload.size;
          const directory = await makeTemporaryDirectory();
          audio = { path: join(directory, name), recordingYear: saved.recordingYear,
            remove: () => removeTemporaryDirectory(directory) };
          await writeVerifiedCopy(req, audio.path, upload);
          if (closing || !saved.verified || saved.expires <= Date.now()) {
            return json(res, 409, { error: "VERIFIED_LOCAL_PREVIEW_REQUIRED" });
          }
          const original = req.headers["x-mediabase-layout"] === "original";
          if (liveRelease) {
            const attemptId = randomBytes(16).toString("hex");
            await releaseHistory.open({ id: attemptId, fileName: name, artist: saved.plan.text.artist ?? "",
              title: saved.plan.text.title ?? "", audioHash: upload.sha256, openedAt: new Date().toISOString() });
            historyId = attemptId;
            if (submitNow) audio.beginSubmit = () => releaseHistory.beginSubmit(attemptId, upload.sha256);
            else audio.submitted = timestamp => {
              void releaseHistory.attempted(attemptId, timestamp).catch(() => {
                console.error("Could not log the Mediabase upload attempt.");
              });
            };
          }
          const result = await livePreview.open(structuredClone(saved.plan), audio, original, liveRelease);
          const expectedStatus = submitNow ? "LIVE_SUBMISSION_OUTCOME_UNKNOWN" :
            liveRelease ? "LIVE_FORM_READY_FOR_OPERATOR" : "LIVE_AUDIO_PREVIEW_VERIFIED";
          if (result.status !== expectedStatus) throw Error("LIVE_AUDIO_VERIFICATION_FAILED");
          opened = true;
          if (batch) {
            previews.delete(id);
            await livePreview.close().catch(() => undefined);
          }
          return json(res, 200, original ? { ...result, layout: "original" } : result);
        }
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 2048) return json(res, 413, { error: "REQUEST_TOO_LARGE" });
          chunks.push(Buffer.from(chunk));
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || Object.keys(body).some(key => !["previewId", "confirmTextPreview"].includes(key)) ||
            typeof body.previewId !== "string" || body.confirmTextPreview !== true) {
          return json(res, 400, { error: "EXPLICIT_LIVE_PREVIEW_REQUIRED" });
        }
        const saved = previews.get(body.previewId);
        if (!saved || saved.expires < Date.now() || !saved.verified) {
          return json(res, 409, { error: "VERIFIED_LOCAL_PREVIEW_REQUIRED" });
        }
        const result = await livePreview.open(structuredClone(saved.plan));
        return json(res, 200, result);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        return json(res, 422, { error: (/^LIVE_[A-Z_]+(?::[A-Za-z]+)?$/.test(code) || code === "UPLOAD_INTEGRITY_FAILED")
          ? code : "LIVE_PREVIEW_FAILED" });
      } finally {
        liveBusy = false;
        if (!opened) {
          if (historyId) await releaseHistory.discard(historyId).catch(() => undefined);
          await audio?.remove();
        }
      }
    }

    if (req.method === "POST" && path === "/api/verify-form") {
      if (req.headers.origin !== origin || req.headers["x-intake-token"] !== token ||
          req.headers["sec-fetch-site"] === "cross-site") {
        return json(res, 403, { error: "SESSION_REQUIRED" });
      }
      try {
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 64 * 1024) return json(res, 413, { error: "OBSERVATION_TOO_LARGE" });
          chunks.push(Buffer.from(chunk));
        }
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        const saved = previews.get(body.previewId);
        if (!saved || saved.expires < Date.now()) {
          return json(res, 409, { error: "PREVIEW_EXPIRED_PREPARE_AGAIN" });
        }
        const observed = body.observed as ObservedFormState;
        saved.verified = false;
        const failures = compareFormState(saved.plan, observed);
        saved.verified = failures.length === 0;
        if (body.stage === true && saved.verified && body.previewId === latestPreparedId) {
          saved.staged = true;
          saved.expires = Date.now() + 60 * 60 * 1000;
        }
        return json(res, 200, {
          verified: failures.length === 0,
          staged: saved.staged === true && saved.verified,
          failures,
          submissionAttempts: 0,
          readyForSubmission: false
        });
      } catch {
        return json(res, 400, { error: "INVALID_FORM_OBSERVATION" });
      }
    }
    if (req.method !== "POST" || !["/api/file", "/api/prepare-form"].includes(path ?? "")) {
      return json(res, 404, { error: "NOT_FOUND" });
    }
    if (req.headers.origin !== origin ||
        req.headers["x-intake-token"] !== token ||
        req.headers["sec-fetch-site"] === "cross-site") {
      return json(res, 403, { error: "SESSION_REQUIRED" });
    }
    if (busy || liveBusy) return json(res, 409, { error: "ANOTHER_FILE_RUNNING" });

    let input: IntakeRequest;
    let review: AudioFormReview | undefined;
    try {
      if (typeof req.headers["x-audio-selection"] !== "string" ||
          req.headers["x-audio-selection"].length > 10000) throw Error();

      input = validateIntakeRequest(JSON.parse(
        decodeURIComponent(req.headers["x-audio-selection"])
      ));

      if (req.headers["content-type"] !== "application/octet-stream" ||
          Number(req.headers["content-length"]) !== input.size) throw Error();
    } catch {
      return json(res, 400, { error: "INVALID_FILE_SELECTION" });
    }

    if (path === "/api/prepare-form") {
      try {
        if (typeof req.headers["x-audio-review"] !== "string" ||
            req.headers["x-audio-review"].length > 32768) throw Error("INVALID_REVIEW");
        review = validateAudioFormReview(JSON.parse(
          decodeURIComponent(req.headers["x-audio-review"])
        ));
      } catch (error) {
        const message = String((error as Error).message);
        return json(res, 400, {
          error: "INVALID_REVIEW",
          reason: /^[A-Z_]+(?::[a-zA-Z]+)?$/.test(message) ? message : "INVALID_REVIEW"
        });
      }
    }

    if (fileCount >= INTAKE_LIMITS.maxFiles ||
        sessionBytes + input.size > INTAKE_LIMITS.maxSessionBytes) {
      return json(res, 413, { error: "SESSION_LIMIT_RESTART_REQUIRED" });
    }

    busy = true;
    fileCount++;
    sessionBytes += input.size;

    let directory = "";
    let responseCode = 200, responseValue: unknown;
    try {
      directory = await makeTemporaryDirectory();
      const copy = join(directory, "input" + extname(input.relativePath).toLowerCase());
      await writeVerifiedCopy(req, copy, input);

      const result = await runInspection(copy, mbRoot, review, input.relativePath);
      if (review) {
        for (const [key, item] of previews) {
          if (item.expires < Date.now()) previews.delete(key);
        }
        const prepared = result as {
          status: string;
          previewId: string;
          plan: ExpectedFormState;
          review?: { recordingYear: string | null };
        };
        if (prepared.status === "FORM_PREVIEW_PREPARED") {
          latestPreparedId = prepared.previewId;
          if (previews.size >= 100) previews.delete(previews.keys().next().value!);
          previews.set(prepared.previewId, {
            plan: structuredClone(prepared.plan),
            recordingYear: prepared.review?.recordingYear ?? null,
            verified: false,
            expires: Date.now() + 15 * 60 * 1000
          });
        }
      }
      responseValue = review ? result : {
        relativePath: input.relativePath,
        selectedBytesSha256: input.sha256,
        sourceAccess: "BROWSER_READ_ONLY",
        processed: "TEMPORARY_UPLOADED_COPY",
        originalDiskFileRehashed: false,
        actualApiCalls: 0,
        productionSubmissions: 0,
        result
      };
    } catch (error) {
      const known = [
        "UPLOAD_INTEGRITY_FAILED", "UPLOAD_SIZE_MISMATCH", "FILE_TIME_LIMIT",
        "INSPECTION_FAILED", "INSPECTION_START_FAILED", "RESULT_TOO_LARGE"
      ];
      const reason = known.includes((error as Error).message)
        ? (error as Error).message
        : "LOCAL_PROCESSING_FAILED";
      responseCode = 422;
      responseValue = { error: reason };
    } finally {
      if (directory) {
        await removeTemporaryDirectory(directory);
      }
      busy = false;
    }

    json(res, responseCode, responseValue);
  };

  const server = createServer({ maxHeaderSize: 64 * 1024 }, (req, res) => {
    const task = handle(req, res).catch(() =>
      json(res, 500, { error: "LOCAL_PROCESSING_FAILED" })
    );
    pending.add(task);
    task.finally(() => pending.delete(task));
  });

  server.requestTimeout = 180_000;
  server.headersTimeout = 15_000;

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port ?? 4318, "127.0.0.1", () => {
      server.removeListener("error", fail);
      done();
    });
  });

  const address = server.address();
  if (!address || typeof address === "string") throw Error("LOCAL_LISTENER_FAILED");
  origin = `http://127.0.0.1:${address.port}`;

  let closePromise: Promise<void> | undefined;
  return {
    origin,
    server,
    close() {
      return closePromise ??= (async () => {
        closing = true;
        previews.clear();
        clearInterval(expiryTimer);
        const closed = new Promise<void>((done, fail) =>
          server.close(error => error ? fail(error) : done())
        );
        server.closeIdleConnections();
        await Promise.allSettled([...pending]);
        if (livePreview) await livePreview.close().catch(() => undefined);
        server.closeAllConnections();
        await closed;
        for (const directory of temporaryDirectories) {
          await fs.rm(directory, { recursive: true, force: true });
        }
      })();
    }
  };
}
