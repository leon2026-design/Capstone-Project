import { expect, test } from "@playwright/test";
import { analyzeMetadataGaps } from "../src/metadata/metadataGapAnalyzer";
import { buildMetadataResearchTasks } from "../src/metadata/metadataResearch";
import { importOrchardCsv } from "../src/metadata/orchardImporter";
import { OpenAIMetadataResearchProvider, createOpenAIResearchProviderFromEnv,
  loadOpenAIResearchConfig, parseOpenAIResearchResponse, type OpenAIResearchFetch } from "../src/research/openaiResearchProvider";
import { createResearchProviderFromEnv } from "../src/research/researchProviderFactory";
import { GeminiMetadataResearchProvider } from "../src/research/geminiResearchProvider";
import { runMetadataResearch } from "../src/research/researchOrchestrator";
import { SourceVerifier, parseApprovedSources } from "../src/research/sourceVerifier";

const config = { model: "fictional-offline-model", timeoutMs: 1000, maxOutputTokens: 1024, maxToolCalls: 2 };
const key = "fictional-offline-credential";
const url = "https://fictional-label.example/release";
function fixture() {
  const record = importOrchardCsv("TRACK,TRACK ARTIST,PRODUCT ARTIST,PRODUCT,PRODUCT TYPE,VERSION\nGlass Coast,Mara Quill,Tidewater Collective,Low Tide Atlas,Album,Radio Edit\n", "fictional.csv").records[0];
  const task = buildMetadataResearchTasks(record, analyzeMetadataGaps(record)).find(t => t.field === "label")!;
  const proposal = { recordingId: task.recordingId, gapId: task.gapId, field: task.field,
    suggestedValue: "Fictional Records", evidence: [{ sourceId: "Fictional label", url, category: "official-label",
      quote: "Label: Fictional Records", supportedValue: "Fictional Records" }],
    explanation: "The fictional label page identifies this release.", confidence: "HIGH", conflictingEvidence: [], outcome: "PROPOSED" };
  return { record, task, proposal };
}
function response(proposal: unknown = fixture().proposal): any {
  return { status: "completed", output: [
    { type: "web_search_call", status: "completed", action: { type: "search", sources: [{ type: "url", url, title: "Fictional label" }] } },
    { type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(proposal) }] }
  ], usage: { input_tokens: 100, output_tokens: 40, total_tokens: 140, output_tokens_details: { reasoning_tokens: 10 } } };
}
const fake = (body: unknown, status = 200, headers = {}): OpenAIResearchFetch => async () => new Response(JSON.stringify(body), { status, headers });

test("uses the existing task schema, fixed endpoint and bounded request without mutating input", async () => {
  const { task } = fixture(); const before = structuredClone(task);
  let calls = 0;
  const provider = new OpenAIMetadataResearchProvider(config, key, async (endpoint, init) => {
    calls++;
    expect(endpoint).toBe("https://api.openai.com/v1/responses");
    expect(init.redirect).toBe("error"); expect(init.signal).toBeTruthy();
    const body = JSON.parse(init.body as string);
    expect(body).toMatchObject({ store: false, model: config.model, max_tool_calls: 2,
      max_output_tokens: 1024, include: ["web_search_call.action.sources"], text: { format: { strict: true } } });
    expect(body.text.format.schema.properties.recordingId.enum).toEqual([task.recordingId]);
    expect(body.instructions).toContain("pending human review");
    expect(body.input).not.toContain(key);
    return new Response(JSON.stringify(response()));
  });
  const result = await provider.researchWithGrounding(task);
  expect(calls).toBe(1); expect(task).toEqual(before);
  expect(result.grounding.sources[0].uri).toBe(url);
  expect(result.usage).toMatchObject({ promptTokens: 100, candidatesTokens: 30, thoughtsTokens: 10, totalTokens: 140, searchQueries: 1 });
});

test("does not promote model JSON or citation text to search grounding", () => {
  const raw = response(); raw.output.shift();
  const result = parseOpenAIResearchResponse(raw);
  expect(result.grounding).toEqual({ searchEnabled: false, sources: [], searchQueryCount: 0 });
});

test("ignores unfinished tool calls and unsafe source URLs", () => {
  const raw = response(); raw.output[0].status = "failed";
  expect(parseOpenAIResearchResponse(raw).grounding.sources).toEqual([]);
  raw.output[0].status = "completed";
  raw.output[0].action.sources = [{ url: "http://example.com" }, { url: "https://secret@example.com" }, { url }];
  expect(parseOpenAIResearchResponse(raw).grounding.sources).toHaveLength(1);
});
for (const status of ["incomplete", "failed", "cancelled"]) {
  test(`rejects ${status} responses even when JSON is present`, () => {
    const raw = response(); raw.status = status;
    expect(() => parseOpenAIResearchResponse(raw)).toThrow();
  });
}
test("rejects refusals and malformed output without leaking raw messages", () => {
  const raw = response(); raw.output[1].content = [{ type: "refusal", refusal: key }];
  expect(() => parseOpenAIResearchResponse(raw)).toThrow("structured research response");
  raw.output[1].content = [{ type: "output_text", text: key }];
  expect(() => parseOpenAIResearchResponse(raw)).toThrow("structured research response");
});
for (const [status, code, expected] of [
  [429, "insufficient_quota", "QUOTA_EXHAUSTED"], [429, "rate_limit_exceeded", "RATE_LIMITED"],
  [401, "", "AUTHENTICATION_ERROR"], [400, "", "CONFIGURATION_ERROR"], [503, "", "TRANSIENT"]
] as const) {
  test(`maps HTTP ${status} ${code} safely with no internal retry`, async () => {
    let calls = 0;
    const provider = new OpenAIMetadataResearchProvider(config, key, async () => {
      calls++; return new Response(JSON.stringify({ error: { code, message: key } }), { status, headers: { "retry-after": "2" } });
    });
    await expect(provider.research(fixture().task)).rejects.toMatchObject({ code: expected });
    expect(calls).toBe(1);
    try { await provider.research(fixture().task); } catch (error) { expect(String(error)).not.toContain(key); }
  });
}
test("maps timeouts and network failures to existing retry codes", async () => {
  for (const [error, code] of [[new DOMException(key, "TimeoutError"), "TIMEOUT"], [new TypeError(key), "TRANSIENT"]] as const) {
    const provider = new OpenAIMetadataResearchProvider(config, key, async () => { throw error; });
    await expect(provider.research(fixture().task)).rejects.toMatchObject({ code });
  }
});
test("rejects oversized responses", async () => {
  const provider = new OpenAIMetadataResearchProvider(config, key, async () => new Response("x".repeat(2000001)));
  await expect(provider.research(fixture().task)).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
});
test("defaults to OpenAI, permits explicit Gemini selection and blocks live factories without approval", () => {
  expect(() => createResearchProviderFromEnv({})).toThrow("disabled");
  expect(() => createOpenAIResearchProviderFromEnv({ OPENAI_API_KEY: key })).toThrow("disabled");
  expect(() => createResearchProviderFromEnv({ MEDIABASE_RESEARCH_PROVIDER: "unexpected" })).toThrow("must be");
  expect(createResearchProviderFromEnv({ OPENAI_API_KEY: key, MEDIABASE_OPENAI_MODEL: config.model,
    MEDIABASE_LIVE_RESEARCH_APPROVED: "true" })).toBeInstanceOf(OpenAIMetadataResearchProvider);
  expect(createResearchProviderFromEnv({ GEMINI_API_KEY: key, MEDIABASE_RESEARCH_PROVIDER: "gemini",
    MEDIABASE_LIVE_RESEARCH_APPROVED: "true" })).toBeInstanceOf(GeminiMetadataResearchProvider);
});
test("requires an explicit model and rejects invalid budgets", () => {
  expect(() => loadOpenAIResearchConfig({ OPENAI_API_KEY: key })).toThrow("MODEL");
  expect(() => loadOpenAIResearchConfig({ OPENAI_API_KEY: key, MEDIABASE_OPENAI_MODEL: config.model,
    MEDIABASE_OPENAI_MAX_TOOL_CALLS: "0" })).toThrow("limits");
});
test("existing verifier checks source content and orchestrator leaves the recording pending human review", async () => {
  const { record, task } = fixture(); const before = structuredClone(record);
  const provider = new OpenAIMetadataResearchProvider(config, key, fake(response()));
  const verifier = new SourceVerifier({ approvedSources: parseApprovedSources("fictional-label.example=official-label") },
    { fetch: async () => new Response("<html><p>Low Tide Atlas Tidewater Collective Mara Quill Radio Edit Label: Fictional Records</p></html>", { headers: { "content-type": "text/html" } }),
    resolveHost: async () => ["93.184.216.34"] });
  const result = await runMetadataResearch([task], { mode: "live", provider, verifier });
  expect(result.results[0].status).toBe("PROPOSAL_PENDING_REVIEW");
  expect(result.results[0].verification.verifiedSupportingCount).toBe(1);
  expect(record).toEqual(before);
});
test("schema mismatches fail existing validation and quotas do not retry", async () => {
  const { task, proposal } = fixture();
  const invalid = new OpenAIMetadataResearchProvider(config, key, fake(response({ ...proposal, recordingId: "wrong" })));
  const result = await runMetadataResearch([task], { mode: "live", provider: invalid });
  expect(result.results[0].status).toBe("FAILED");
  let calls = 0;
  const quota = new OpenAIMetadataResearchProvider(config, key, async () => {
    calls++; return new Response(JSON.stringify({ error: { code: "insufficient_quota" } }), { status: 429 });
  });
  const failed = await runMetadataResearch([task], { mode: "live", provider: quota, limits: { maxRetries: 2, maxProviderCalls: 3 } });
  expect(calls).toBe(1); expect(failed.results[0].failure?.errorCode).toBe("QUOTA_EXHAUSTED");
});

test("ungrounded OpenAI claims remain unresolved in the existing pipeline", async () => {
  const raw = response(); raw.output.shift();
  const provider = new OpenAIMetadataResearchProvider(config, key, fake(raw));
  const result = await runMetadataResearch([fixture().task], { mode: "live", provider });
  expect(result.results[0].proposal?.suggestedValue).toBeNull();
  expect(result.results[0].verification.verifiedSupportingCount).toBe(0);
});
test("orchestrator retries rate limits within its provider-call budget", async () => {
  let calls = 0;
  const provider = new OpenAIMetadataResearchProvider(config, key, async () => {
    calls++;
    return calls === 1 ? new Response(JSON.stringify({ error: { code: "rate_limit_exceeded" } }), { status: 429 })
      : new Response(JSON.stringify(response()));
  });
  const result = await runMetadataResearch([fixture().task], { mode: "live", provider,
    limits: { maxRetries: 1, maxProviderCalls: 2, initialBackoffMs: 1, maxBackoffMs: 1 } });
  expect(calls).toBe(2); expect(result.usage.providerCalls).toBe(2);
});
