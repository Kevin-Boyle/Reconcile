import type Anthropic from "@anthropic-ai/sdk";

/**
 * List prices in US dollars for one million tokens, from Anthropic's price list
 * as of December 2026. Check them before you set spending limits.
 */
export const MODELS = {
  "claude-opus-5-6": {
    name: "Claude Opus 5.6",
    input: 4,
    cacheWrite: 5,
    cacheRead: 0.2,
    output: 20,
  },
  "claude-sonnet-5-6": {
    name: "Claude Sonnet 5.6",
    input: 2,
    cacheWrite: 2.5,
    cacheRead: 0.1,
    output: 10,
  },
} as const;

export type ModelId = keyof typeof MODELS;

export const DEFAULT_MODEL: ModelId = "claude-opus-5-6";

export interface TokenUsage {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export const NO_USAGE: TokenUsage = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };

export function addUsage(total: TokenUsage, usage: Anthropic.Usage): TokenUsage {
  return {
    input: total.input + usage.input_tokens,
    cacheWrite: total.cacheWrite + (usage.cache_creation_input_tokens ?? 0),
    cacheRead: total.cacheRead + (usage.cache_read_input_tokens ?? 0),
    output: total.output + usage.output_tokens,
  };
}

export function addTotals(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input: a.input + b.input,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    cacheRead: a.cacheRead + b.cacheRead,
    output: a.output + b.output,
  };
}

/** Gives the cost in millionths of a dollar. */
export function costMicros(model: ModelId, usage: TokenUsage): number {
  const price = MODELS[model];
  return Math.round(
    usage.input * price.input +
      usage.cacheWrite * price.cacheWrite +
      usage.cacheRead * price.cacheRead +
      usage.output * price.output,
  );
}
