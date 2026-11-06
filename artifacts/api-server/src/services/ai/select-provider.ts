import type { AIProvider } from "./types";
import { ProviderError } from "./provider";
import { createAnthropicProvider } from "./anthropic";
import { createOpenRouterProvider } from "./openrouter";

/**
 * Picks the AI provider for a request.
 * JARVIS_AI_PROVIDER = "anthropic" | "openrouter" chooses explicitly; when unset,
 * Claude is used if ANTHROPIC_API_KEY is configured, otherwise OpenRouter.
 */
export function createAIProvider(env: NodeJS.ProcessEnv = process.env): AIProvider {
  const choice = env.JARVIS_AI_PROVIDER?.trim().toLowerCase();
  if (choice === "anthropic") return createAnthropicProvider(env.ANTHROPIC_API_KEY, env.ANTHROPIC_MODEL?.trim() || undefined);
  if (choice === "openrouter") return createOpenRouterProvider(env.OPENROUTER_API_KEY, env.OPENROUTER_MODEL ?? undefined);
  if (choice) {
    return {
      id: "misconfigured",
      model: "none",
      complete: async () => {
        throw new ProviderError("missing_key", 503, 'JARVIS_AI_PROVIDER must be "anthropic" or "openrouter".');
      },
    };
  }
  if (env.ANTHROPIC_API_KEY?.trim()) return createAnthropicProvider(env.ANTHROPIC_API_KEY, env.ANTHROPIC_MODEL?.trim() || undefined);
  return createOpenRouterProvider(env.OPENROUTER_API_KEY, env.OPENROUTER_MODEL ?? undefined);
}
