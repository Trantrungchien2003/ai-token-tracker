/** The assistants the meter compares, in the order they are always shown. */
export const PROVIDERS = ["chatgpt", "claude", "gemini"] as const;

export type Provider = (typeof PROVIDERS)[number];

/** The tokens of one model response. */
export interface Usage {
  /** The same for every copy of one response in the logs, so that it counts once. */
  key: string;
  provider: Provider;
  /** When the response was finished, in ms. */
  at: number;
  /** Tokens the model read for the first time, including the ones it wrote to the cache. */
  input: number;
  /** Tokens the model wrote, including its thinking. */
  output: number;
  /** Tokens read again from the cache. */
  cacheRead: number;
}

/** A token count from a log: anything that is not a positive number counts as none. */
export function toCount(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

export function isEmpty(usage: Pick<Usage, "input" | "output" | "cacheRead">): boolean {
  return usage.input + usage.output + usage.cacheRead === 0;
}
