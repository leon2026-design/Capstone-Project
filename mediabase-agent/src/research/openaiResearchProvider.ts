import type { MetadataResearchTask } from "../metadata/metadataResearch";
import { redactResearchText } from "../metadata/metadataResearch";
import { buildResearchPrompt, researchResponseJsonSchema, RESEARCH_SYSTEM_INSTRUCTION } from "./researchContract";
import { ResearchProviderError, type GroundedMetadataResearchProvider,
  type GroundedResearchResult, type GroundingSource } from "./researchProvider";

export type OpenAIResearchConfig = {
  model: string;
  timeoutMs: number;
  maxOutputTokens: number;
  maxToolCalls: number;
};
export type OpenAIResearchFetch = (url: string, init: RequestInit) => Promise<Response>;
export class OpenAIConfigurationError extends Error {
  constructor(message: string) { super(message); this.name = "OpenAIConfigurationError"; }
}
function integer(value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new OpenAIConfigurationError("OpenAI research limits are invalid.");
  }
  return value;
}
export function validateOpenAIResearchConfig(config: OpenAIResearchConfig): OpenAIResearchConfig {
  const model = config.model.trim();
  // Syntax validation only: account access and tool/model compatibility need an approved live check.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(model)) {
    throw new OpenAIConfigurationError("Set MEDIABASE_OPENAI_MODEL to a Responses model supporting web search and structured output.");
  }
  return { model, timeoutMs: integer(config.timeoutMs, 1000, 300000),
    maxOutputTokens: integer(config.maxOutputTokens, 256, 32768),
    maxToolCalls: integer(config.maxToolCalls, 1, 6) };
}
export function loadOpenAIResearchConfig(env: NodeJS.ProcessEnv = process.env): OpenAIResearchConfig & { apiKey: string } {
  const apiKey = env.OPENAI_API_KEY?.trim();
  if (!apiKey || /[\r\n]/.test(apiKey)) throw new OpenAIConfigurationError("Set OPENAI_API_KEY locally; never put credentials in source files.");
  const number = (name: string, fallback: number): number => {
    const raw = env[name]?.trim();
    if (raw && !/^\d+$/.test(raw)) throw new OpenAIConfigurationError("OpenAI research limits must be whole numbers.");
    return raw ? Number(raw) : fallback;
  };
  return { ...validateOpenAIResearchConfig({ model: env.MEDIABASE_OPENAI_MODEL ?? "",
    timeoutMs: number("MEDIABASE_OPENAI_TIMEOUT_MS", 60000),
    maxOutputTokens: number("MEDIABASE_OPENAI_MAX_OUTPUT_TOKENS", 8192),
    maxToolCalls: number("MEDIABASE_OPENAI_MAX_TOOL_CALLS", 2) }), apiKey };
}
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
const array = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
const count = (v: unknown): number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0;
function safeSource(v: unknown): GroundingSource | null {
  const item = object(v);
  if (typeof item.url !== "string" || item.url.length > 2000) return null;
  try {
    const uri = new URL(item.url);
    if (uri.protocol !== "https:" || uri.username || uri.password) return null;
    return { uri: uri.href, domain: uri.hostname,
      title: typeof item.title === "string" ? redactResearchText(item.title).replace(/\s+/g, " ").slice(0, 300) : null };
  } catch { return null; }
}
/** Sources come only from completed tool output, never the model's JSON claims or prose citations. */
export function parseOpenAIResearchResponse(raw: unknown): GroundedResearchResult {
  const body = object(raw);
  if (body.status !== "completed" || body.error || body.incomplete_details) throw new ResearchProviderError("INVALID_RESPONSE");
  const output = array(body.output);
  const calls = output.map(object).filter(item => item.type === "web_search_call" && item.status === "completed");
  const sources = new Map<string, GroundingSource>();
  let searches = 0;
  for (const call of calls) {
    const action = object(call.action);
    if (action.type === "search") searches++;
    for (const rawSource of array(action.sources)) {
      const source = safeSource(rawSource);
      if (source) sources.set(source.uri, source);
    }
  }
  let text = "";
  for (const item of output.map(object)) {
    if (item.type !== "message" || item.role !== "assistant" || item.status !== "completed") continue;
    for (const part of array(item.content).map(object)) {
      if (part.type === "refusal") throw new ResearchProviderError("INVALID_RESPONSE");
      if (part.type === "output_text" && typeof part.text === "string") text += part.text;
    }
  }
  let response: unknown;
  try { response = JSON.parse(text); } catch { throw new ResearchProviderError("INVALID_RESPONSE"); }
  const parsed = object(response);
  if (!Object.keys(parsed).length) throw new ResearchProviderError("INVALID_RESPONSE");
  if (typeof parsed.explanation === "string") parsed.explanation = parsed.explanation.replace(/[\r\n\t]+/g, " ").trim();
  const usage = object(body.usage);
  const reasoning = count(object(usage.output_tokens_details).reasoning_tokens);
  const outputTokens = count(usage.output_tokens);
  return { response, grounding: { searchEnabled: searches > 0, sources: [...sources.values()], searchQueryCount: searches },
    usage: Object.keys(usage).length ? { providerCalls: 1, promptTokens: count(usage.input_tokens),
      candidatesTokens: Math.max(0, outputTokens - reasoning), thoughtsTokens: reasoning,
      toolUsePromptTokens: 0, totalTokens: count(usage.total_tokens), searchQueries: searches } : null };
}
function httpError(status: number, body: unknown, headers: Headers): ResearchProviderError {
  const code = object(object(body).error).code;
  const options = { httpStatus: status };
  if (status === 429) {
    if (code === "insufficient_quota") return new ResearchProviderError("QUOTA_EXHAUSTED", options);
    const retry = headers.get("retry-after");
    const delay = retry && /^\d+(?:\.\d+)?$/.test(retry) ? Math.ceil(Number(retry) * 1000) : null;
    return new ResearchProviderError("RATE_LIMITED", { ...options, retryAfterMs: delay !== null && Number.isSafeInteger(delay) ? delay : null });
  }
  if (status === 401 || status === 403) return new ResearchProviderError("AUTHENTICATION_ERROR", options);
  if ([408, 504].includes(status)) return new ResearchProviderError("TIMEOUT", options);
  if (status >= 500) return new ResearchProviderError("TRANSIENT", options);
  if ([400, 404, 422].includes(status)) return new ResearchProviderError("CONFIGURATION_ERROR", options);
  return new ResearchProviderError("PROVIDER_ERROR", options);
}

/** One HTTP request, fixed endpoint, no SDK retries or automatic follow-up requests. */
export class OpenAIMetadataResearchProvider implements GroundedMetadataResearchProvider {
  readonly model: string;
  private readonly config: OpenAIResearchConfig;
  constructor(config: OpenAIResearchConfig, private readonly apiKey: string,
    private readonly request: OpenAIResearchFetch = fetch) {
    this.config = validateOpenAIResearchConfig(config);
    if (!apiKey.trim() || /[\r\n]/.test(apiKey)) throw new OpenAIConfigurationError("OpenAI credentials are invalid.");
    this.model = this.config.model;
  }
  async research(task: Readonly<MetadataResearchTask>): Promise<unknown> {
    return (await this.researchWithGrounding(task)).response;
  }
  async researchWithGrounding(task: Readonly<MetadataResearchTask>): Promise<GroundedResearchResult> {
    const snapshot = structuredClone(task);
    try {
      const result = await this.request("https://api.openai.com/v1/responses", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(this.config.timeoutMs),
        headers: { "Authorization": `Bearer ${this.apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: this.model, store: false,
          instructions: RESEARCH_SYSTEM_INSTRUCTION, input: buildResearchPrompt(snapshot),
          tools: [{ type: "web_search", search_context_size: "low" }], tool_choice: "auto",
          max_tool_calls: this.config.maxToolCalls, include: ["web_search_call.action.sources"],
          max_output_tokens: this.config.maxOutputTokens,
          text: { format: { type: "json_schema", name: "metadata_research", strict: true,
            schema: researchResponseJsonSchema(snapshot) } } })
      });
      // Keep response size bounded without returning raw provider data in errors.
      const reader = result.body?.getReader();
      let bytes = 0;
      const chunks: Uint8Array[] = [];
      if (reader) {
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > 2000000) { await reader.cancel(); throw new ResearchProviderError("INVALID_RESPONSE"); }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
      }
      let raw: unknown;
      try { raw = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { if (!result.ok) throw httpError(result.status, {}, result.headers); throw new ResearchProviderError("INVALID_RESPONSE"); }
      if (!result.ok) throw httpError(result.status, raw, result.headers);
      return parseOpenAIResearchResponse(raw);
    } catch (error) {
      if (error instanceof ResearchProviderError) throw error;
      if (error instanceof Error && ["AbortError", "TimeoutError"].includes(error.name)) throw new ResearchProviderError("TIMEOUT");
      if (error instanceof TypeError) throw new ResearchProviderError("TRANSIENT");
      throw new ResearchProviderError("PROVIDER_ERROR");
    }
  }
}
export function createOpenAIResearchProviderFromEnv(env: NodeJS.ProcessEnv = process.env): OpenAIMetadataResearchProvider {
  if (env.MEDIABASE_LIVE_RESEARCH_APPROVED !== "true") {
    throw new OpenAIConfigurationError("Live research is disabled. Obtain approval before enabling MEDIABASE_LIVE_RESEARCH_APPROVED.");
  }
  const { apiKey, ...config } = loadOpenAIResearchConfig(env);
  return new OpenAIMetadataResearchProvider(config, apiKey);
}
