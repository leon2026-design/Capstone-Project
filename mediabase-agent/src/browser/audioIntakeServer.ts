import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { promises as fs, createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, extname, dirname } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";

import { compareFormState, type ExpectedFormState, type ObservedFormState } from "../submission/formPreflight";
import { validateAudioFormReview, type AudioFormReview } from "../audio/audioFormPreparation";
import { MediabasePreviewLengthError, openMediabasePreview, reviewedMediabaseFields, type MediabasePreviewFields } from "./mediabasePreSubmit";
import { MEDIABASE_FIELD_NAMES } from "./mediabaseReadOnlyInspection";

const { safeEnv } = require("../../../scripts/test-suite.cjs") as {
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
  openLivePreview?: (fields: MediabasePreviewFields) => Promise<{ close(): Promise<void> }>;
} = {}) {
  const mbRoot = options.mbRoot ?? resolve(__dirname, "../..");
  const assets = join(mbRoot, "web/audio-intake");
  const token = randomBytes(32).toString("hex");
  let origin = "", busy = false, fileCount = 0, sessionBytes = 0;
  const pending = new Set<Promise<void>>();
  const temporaryDirectories = new Set<string>();
  let closing = false;
  let currentPreviewId: string | undefined;
  let openingLivePreview = false;
  let livePreview: { close(): Promise<void> } | undefined;
  let livePreviewClosing: Promise<void> | undefined;
  const previews = new Map<string, { plan: ExpectedFormState; expires: number; verified: boolean }>();

  const closeLivePreview = async () => {
    if (livePreview && !livePreviewClosing) {
      livePreviewClosing = livePreview.close().then(() => { livePreview = undefined; })
        .finally(() => { livePreviewClosing = undefined; });
    }
    await livePreviewClosing;
  };
  const expiryTimer = setInterval(() => {
    for (const [id, item] of previews) if (item.expires < Date.now()) previews.delete(id);
    if (!currentPreviewId || !previews.get(currentPreviewId)?.verified) {
      void closeLivePreview().catch(() => undefined);
    }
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
    if (req.headers.origin && req.headers.origin !== origin) {
      return json(res, 403, { error: "SAME_ORIGIN_REQUIRED" });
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

    if (req.method === "POST" && (path === "/api/verify-form" || path === "/api/preview-live-form")) {
      if (req.headers.origin !== origin || req.headers["x-intake-token"] !== token ||
          req.headers["sec-fetch-site"] === "cross-site") {
        return json(res, 403, { error: "SESSION_REQUIRED" });
      }

      const isLivePreview = path === "/api/preview-live-form";
      let body: { previewId?: unknown; observed?: unknown };
      try {
        if (isLivePreview && !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? "")) throw Error();
        let size = 0;
        const maxSize = isLivePreview ? 1024 : 64 * 1024;
        const chunks: Buffer[] = [];
        for await (const chunk of req) {
          size += chunk.length;
          if (size > maxSize) return json(res, 413, { error: isLivePreview ? "INVALID_LIVE_PREVIEW_REQUEST" : "OBSERVATION_TOO_LARGE" });
          chunks.push(Buffer.from(chunk));
        }
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!body || typeof body.previewId !== "string" ||
            (isLivePreview && Object.keys(body).length !== 1)) throw Error();
      } catch {
        return json(res, 400, { error: isLivePreview ? "INVALID_LIVE_PREVIEW_REQUEST" : "INVALID_FORM_OBSERVATION" });
      }

      const previewId = body.previewId as string;
      const saved = previews.get(previewId);
      if (!saved || saved.expires < Date.now() || (isLivePreview && previewId !== currentPreviewId)) {
        return json(res, 409, { error: "PREVIEW_EXPIRED_PREPARE_AGAIN" });
      }

      if (isLivePreview) {
        if (!saved.verified) return json(res, 409, { error: "LOCAL_FORM_VERIFICATION_REQUIRED" });
        if (busy || openingLivePreview) return json(res, 409, { error: "LIVE_PREVIEW_BUSY" });
        openingLivePreview = true;
        try {
          await closeLivePreview();
          if (closing || !saved.verified || saved.expires < Date.now()) {
            return json(res, 409, { error: "PREVIEW_EXPIRED_PREPARE_AGAIN" });
          }
          const openLivePreview = options.openLivePreview ?? openMediabasePreview;
          livePreview = await openLivePreview(reviewedMediabaseFields(saved.plan));
          if (closing || !saved.verified || saved.expires < Date.now()) {
            await closeLivePreview();
            return json(res, 409, { error: "PREVIEW_EXPIRED_PREPARE_AGAIN" });
          }
          return json(res, 200, { verified: true });
        } catch (error) {
          if (error instanceof MediabasePreviewLengthError && Object.hasOwn(MEDIABASE_FIELD_NAMES, error.field)) {
            return json(res, 422, { error: "LIVE_TEXT_TOO_LONG", field: MEDIABASE_FIELD_NAMES[error.field] });
          }
          return json(res, 502, { error: "LIVE_FORM_UNAVAILABLE" });
        } finally {
          openingLivePreview = false;
        }
      }

      saved.verified = false;
      try {
        const observed = body.observed as ObservedFormState;
        const failures = compareFormState(saved.plan, observed);
        saved.verified = failures.length === 0;
        if (!saved.verified && previewId === currentPreviewId) await closeLivePreview();
        return json(res, 200, {
          verified: saved.verified,
          failures,
          submissionAttempts: 0,
          readyForSubmission: false
        });
      } catch {
        if (previewId === currentPreviewId) await closeLivePreview().catch(() => undefined);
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
    if (busy) return json(res, 409, { error: "ANOTHER_FILE_RUNNING" });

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
    if (review && openingLivePreview) return json(res, 409, { error: "LIVE_PREVIEW_BUSY" });

    busy = true;
    fileCount++;
    sessionBytes += input.size;

    let directory = "";
    let responseCode = 200, responseValue: unknown;
    try {
      if (review) {
        currentPreviewId = undefined;
        await closeLivePreview();
      }
      directory = await fs.mkdtemp(
        join(options.tempRoot ?? tmpdir(), "mos-intake-copy-")
      );
      temporaryDirectories.add(directory);
      const copy = join(directory, "input" + extname(input.relativePath).toLowerCase());
      let bytes = 0;
      const hash = createHash("sha256");

      const meter = new Transform({
        transform(chunk, _encoding, callback) {
          bytes += chunk.length;
          if (bytes > input.size) return callback(Error("UPLOAD_SIZE_MISMATCH"));
          hash.update(chunk);
          callback(null, chunk);
        }
      });

      await pipeline(
        req, meter, createWriteStream(copy, { flags: "wx", mode: 0o600 })
      );

      if (bytes !== input.size || hash.digest("hex") !== input.sha256) {
        throw Error("UPLOAD_INTEGRITY_FAILED");
      }

      const result = await runInspection(copy, mbRoot, review, input.relativePath);
      if (review) {
        for (const [key, item] of previews) {
          if (item.expires < Date.now()) previews.delete(key);
        }
        const prepared = result as {
          status: string;
          previewId: string;
          plan: ExpectedFormState
        };
        if (prepared.status === "FORM_PREVIEW_PREPARED") {
          if (previews.size >= 100) previews.delete(previews.keys().next().value!);
          previews.set(prepared.previewId, {
            plan: structuredClone(prepared.plan),
            expires: Date.now() + 15 * 60 * 1000,
            verified: false
          });
          currentPreviewId = prepared.previewId;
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
        await fs.rm(directory, { recursive: true, force: true });
        temporaryDirectories.delete(directory);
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
        await closed;
        await closeLivePreview();
        for (const directory of temporaryDirectories) {
          await fs.rm(directory, { recursive: true, force: true });
        }
      })();
    }
  };
}
