import { toCount } from "../usage/usage.ts";

/** What is left of one limit of a plan. A provider counts use in windows of time, such as 5 hours or a week. */
export interface Limit {
  /** The length of the window in minutes, or 0 when the provider does not say. */
  minutes: number;
  /** The name of what the limit counts when that is not everything, such as "Claude Opus". */
  scope?: string;
  /** From 0 to 100. */
  percentLeft: number;
  /** When all of it is available again, in ms. */
  resetsAt?: number;
}

/** Why the limits of a plan are not known. */
export type LimitProblem = "noProgram" | "outdated" | "signedOut" | "noPlan" | "failed";

/** What was read last about the plan of one assistant. */
export interface PlanReading {
  limits: Limit[];
  /** When the limits were read, in ms. */
  readAt?: number;
  /** Why they could not be read again since then. */
  problem?: LimitProblem;
}

export const HOUR_MINUTES = 60;
export const DAY_MINUTES = 24 * HOUR_MINUTES;
export const WEEK_MINUTES = 7 * DAY_MINUTES;

/** Below this much left a limit needs attention, and below the second one it is nearly used up. */
export const LOW_PERCENT = 20;
export const CRITICAL_PERCENT = 10;

/**
 * A limit from the numbers of a provider, or undefined when it does not say how much is used. A window that
 * was not used yet has no end, which some providers write as the year 1970.
 */
export function createLimit(
  minutes: unknown,
  percentUsed: unknown,
  resetsAt: number,
  scope?: string,
): Limit | undefined {
  if (typeof percentUsed !== "number" || !Number.isFinite(percentUsed)) return undefined;
  return {
    minutes: toCount(minutes),
    percentLeft: Math.min(Math.max(100 - percentUsed, 0), 100),
    ...(scope && { scope }),
    ...(resetsAt > 0 && { resetsAt }),
  };
}

/** The limit as it is at `now`: when its window ended after the reading, all of it is available again. */
export function renewLimit(limit: Limit, now: number): Limit {
  if (limit.resetsAt === undefined || limit.resetsAt > now) return limit;
  const { resetsAt: _ended, ...rest } = limit;
  return { ...rest, percentLeft: 100 };
}

/** The limits that count everything first, and the shorter window before the longer one. */
export function sortLimits(limits: readonly Limit[]): Limit[] {
  return [...limits].sort((a, b) => (a.scope ?? "").localeCompare(b.scope ?? "") || a.minutes - b.minutes);
}

/** The limits that count everything. */
export function getMainLimits(limits: readonly Limit[]): Limit[] {
  return limits.filter(({ scope }) => !scope);
}

/** How much is left before a plan stops, which is as much as its scarcest main limit has. */
export function getPercentLeft(limits: readonly Limit[]): number | undefined {
  const main = getMainLimits(limits);
  return main.length > 0 ? Math.min(...main.map(({ percentLeft }) => percentLeft)) : undefined;
}
