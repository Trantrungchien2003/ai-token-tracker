import type { Usage } from "./usage.ts";

interface Entry {
  usage: Usage;
  /** The log file the response was first seen in. */
  file: string;
}

/** Every model response of the last days, each counted once. */
export class UsageStore {
  private readonly entries = new Map<string, Entry>();

  get size(): number {
    return this.entries.size;
  }

  /** Returns whether the response was not known yet. */
  add(usage: Usage, file: string): boolean {
    const known = this.entries.get(usage.key);
    if (!known) {
      this.entries.set(usage.key, { usage: { ...usage }, file });
      return true;
    }
    // Claude Code writes one line per content block with the usage of the whole response, so in one
    // file the last line says when the response ended. A forked conversation copies its history to
    // another file, where only the earlier time can be the real one.
    const { usage: merged } = known;
    merged.at = known.file === file ? Math.max(merged.at, usage.at) : Math.min(merged.at, usage.at);
    merged.input = Math.max(merged.input, usage.input);
    merged.output = Math.max(merged.output, usage.output);
    merged.cacheRead = Math.max(merged.cacheRead, usage.cacheRead);
    return false;
  }

  *values(): Generator<Usage> {
    for (const { usage } of this.entries.values()) yield usage;
  }

  /** Forgets responses from before `time`. */
  prune(time: number): void {
    for (const [key, { usage }] of this.entries) {
      if (usage.at < time) this.entries.delete(key);
    }
  }
}
