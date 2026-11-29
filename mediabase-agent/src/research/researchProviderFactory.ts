import { createGeminiResearchProviderFromEnv } from "./geminiResearchProvider";
import { createOpenAIResearchProviderFromEnv } from "./openaiResearchProvider";
import type { GroundedMetadataResearchProvider } from "./researchProvider";
export class ResearchProviderConfigurationError extends Error {}
/** Explicit live opt-in applies to both choices; no automatic paid fallback. */
export function createResearchProviderFromEnv(env: NodeJS.ProcessEnv = process.env): GroundedMetadataResearchProvider {
  const provider = (env.MEDIABASE_RESEARCH_PROVIDER ?? "openai").trim().toLowerCase();
  if (!["openai", "gemini"].includes(provider)) throw new ResearchProviderConfigurationError("MEDIABASE_RESEARCH_PROVIDER must be openai or gemini.");
  if (env.MEDIABASE_LIVE_RESEARCH_APPROVED !== "true") {
    throw new ResearchProviderConfigurationError("Live research is disabled pending approval. Offline tests and dry runs require no API key.");
  }
  return provider === "openai" ? createOpenAIResearchProviderFromEnv(env) : createGeminiResearchProviderFromEnv(env);
}
