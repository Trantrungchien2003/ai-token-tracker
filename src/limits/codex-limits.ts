import { asObject } from "../sources/line-log.ts";
import { createLimit, type Limit, type PlanReading } from "./limit.ts";

/** The limit of the whole plan. Some models have another one of their own. */
const MAIN_LIMIT = "codex";

const SECOND = 1000;

/**
 * The limits of the ChatGPT plan. Codex notes them in its logs after every response, together with the
 * tokens, but only the limit that counted the response.
 */
export class CodexLimits {
  private readonly readings = new Map<string, { at: number; limits: Limit[] }>();

  /** Takes the `rate_limits` of a log line written at `at`. */
  add(rateLimits: unknown, at: number): void {
    const { limit_id, limit_name, primary, secondary } = asObject(rateLimits) ?? {};
    const id = typeof limit_id === "string" ? limit_id : MAIN_LIMIT;
    if (Number.isNaN(at) || at < (this.readings.get(id)?.at ?? 0)) return;
    const scope = id === MAIN_LIMIT ? undefined : typeof limit_name === "string" ? limit_name : id;
    const limits = [primary, secondary].flatMap((value) => {
      const window = asObject(value);
      const resetsAt = typeof window?.resets_at === "number" ? window.resets_at * SECOND : NaN;
      return createLimit(window?.window_minutes, window?.used_percent, resetsAt, scope) ?? [];
    });
    // With an API key there are none.
    if (limits.length > 0) this.readings.set(id, { at, limits });
  }

  /** The newest limits found so far. The limit of one model drops out when its windows have ended. */
  read(now: number): PlanReading {
    const limits: Limit[] = [];
    let readAt: number | undefined;
    for (const reading of this.readings.values()) {
      const isRunning = reading.limits.some(({ resetsAt }) => resetsAt === undefined || resetsAt > now);
      if (reading.limits[0]?.scope && !isRunning) continue;
      limits.push(...reading.limits);
      readAt = Math.max(readAt ?? 0, reading.at);
    }
    return { limits, ...(readAt && { readAt }) };
  }
}
