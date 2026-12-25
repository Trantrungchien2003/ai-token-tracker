import { renewLimit, sortLimits, type Limit, type LimitProblem, type PlanReading } from "../limits/limit.ts";
import { PROVIDERS, type Provider, type Usage } from "./usage.ts";

export const RANGES = ["live", "hour", "today", "week"] as const;

export type RangeId = (typeof RANGES)[number];

/** Whether an assistant's logs can be read: no log on this computer, or only encrypted ones. */
export type SourceState = "ready" | "missing" | "locked";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** "week" is today and the 6 days before it. */
export const HISTORY_DAYS = 7;

/** Limits that were read this long before the last response say too little about what is left. */
const OUTDATED_MS = 15 * MINUTE;

/** What is known about the plan of an assistant. */
export interface Plan {
  limits: Limit[];
  /** When the limits were read. */
  readAt?: number;
  /** The assistant was used for a while since then. */
  isOutdated: boolean;
  problem?: LimitProblem;
}

export interface Row {
  provider: Provider;
  state: SourceState;
  /** Tokens of the last minute. */
  perMinute: number;
  /** How much more that is than the minute before; negative when it is less. */
  change: number;
  /** Tokens of the whole range. */
  total: number;
  input: number;
  output: number;
  cacheRead: number;
  /** One number for each of the snapshot's `times`. */
  points: number[];
  /** When the last response was finished, or 0. */
  lastUsedAt: number;
  /** Missing when the reader does not want to know. */
  plan?: Plan;
}

/** The tokens of one stretch of the clock, such as an hour. */
export interface Period {
  start: number;
  /** One number for each of the snapshot's `rows`. */
  tokens: number[];
}

/** Everything the panel shows, so that the panel itself adds up nothing. */
export interface Snapshot {
  range: RangeId;
  /** Older logs are still being read, so the totals can still grow. */
  loading: boolean;
  includesCacheReads: boolean;
  start: number;
  end: number;
  /**
   * What each point adds up: the tokens of this many ms before its time. In "week" a point is instead the
   * whole local day that starts at its time.
   */
  window: number;
  times: number[];
  rows: Row[];
  /** The range cut into periods that do not overlap, so that they add up to the totals. */
  periods: Period[];
}

export interface SnapshotOptions {
  range: RangeId;
  now: number;
  includeCacheReads: boolean;
  loading: boolean;
  states: Record<Provider, SourceState>;
  plans: Partial<Record<Provider, PlanReading>>;
}

/** Midnight in local time, `days` days after the day of `time`. */
export function startOfDay(time: number, days = 0): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/** The oldest time any range shows. */
export function historyStart(now: number): number {
  return startOfDay(now, 1 - HISTORY_DAYS);
}

interface Timeline {
  start: number;
  end: number;
  window: number;
  times: number[];
  periodStarts: number[];
}

/** Multiples of `step` counted from `origin`, from the last one at or before `start` up to before `end`. */
function getSteps(origin: number, start: number, end: number, step: number): number[] {
  const times: number[] = [];
  for (let time = origin + Math.floor((start - origin) / step) * step; time < end; time += step) times.push(time);
  return times;
}

/**
 * The points of a range. Each adds up a rolling period that ends at the point, so the last one, at `now`,
 * covers as much time as the others instead of dropping because its period has only begun.
 */
function getTimeline(range: RangeId, now: number): Timeline {
  const after = now + 1;
  switch (range) {
    case "live": {
      const start = now - 15 * MINUTE;
      const times = [...getSteps(0, start, now, 15 * SECOND), now];
      return { start, end: now, window: MINUTE, times, periodStarts: getSteps(0, start, after, MINUTE) };
    }
    case "hour": {
      const start = now - HOUR;
      const times = [...getSteps(0, start, now, MINUTE), now];
      return { start, end: now, window: MINUTE, times, periodStarts: getSteps(0, start, after, 5 * MINUTE) };
    }
    case "today": {
      const start = startOfDay(now);
      const times = [...getSteps(start, start, now, 30 * MINUTE), now];
      // Just after midnight the day is too short to draw.
      const end = Math.max(now, start + HOUR);
      return { start, end, window: 30 * MINUTE, times, periodStarts: getSteps(start, start, after, HOUR) };
    }
    case "week": {
      const days = Array.from({ length: HISTORY_DAYS }, (_, index) => startOfDay(now, index + 1 - HISTORY_DAYS));
      return { start: historyStart(now), end: startOfDay(now, 1), window: 24 * HOUR, times: days, periodStarts: days };
    }
  }
}

/** The index of the first of the ascending `times` that is not before `time`. */
function firstAtOrAfter(times: readonly number[], time: number): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((times[middle] ?? Infinity) < time) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function buildSnapshot(usages: Iterable<Usage>, options: SnapshotOptions): Snapshot {
  const { range, now, includeCacheReads, loading, states, plans } = options;
  const { start, end, window, times, periodStarts } = getTimeline(range, now);
  const rows = PROVIDERS.map(
    (provider): Row => ({
      provider,
      state: states[provider],
      perMinute: 0,
      change: 0,
      total: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      points: times.map(() => 0),
      lastUsedAt: 0,
    }),
  );
  const periods = periodStarts.map((time): Period => ({ start: time, tokens: rows.map(() => 0) }));

  for (const usage of usages) {
    const { at } = usage;
    // A clock that was set back can leave responses in the future.
    if (at > now) continue;
    const column = PROVIDERS.indexOf(usage.provider);
    const row = rows[column];
    if (!row) continue;
    const tokens = countTokens(usage, includeCacheReads);
    row.state = "ready";
    row.lastUsedAt = Math.max(row.lastUsedAt, at);

    if (at > now - MINUTE) {
      row.perMinute += tokens;
      row.change += tokens;
    } else if (at > now - 2 * MINUTE) {
      row.change -= tokens;
    }

    if (at >= start) {
      row.total += tokens;
      row.input += usage.input;
      row.output += usage.output;
      row.cacheRead += usage.cacheRead;
      const period = periods[firstAtOrAfter(periodStarts, at + 1) - 1];
      if (period) period.tokens[column] = (period.tokens[column] ?? 0) + tokens;
    }

    if (range === "week") continue;
    for (let index = firstAtOrAfter(times, at); index < times.length; index++) {
      if ((times[index] ?? 0) - window >= at) break;
      row.points[index] = (row.points[index] ?? 0) + tokens;
    }
  }
  if (range === "week") {
    rows.forEach((row, column) => (row.points = periods.map(({ tokens }) => tokens[column] ?? 0)));
  }
  for (const row of rows) {
    const reading = plans[row.provider];
    if (reading) row.plan = toPlan(reading, row.lastUsedAt, now);
  }
  return { range, loading, includesCacheReads: includeCacheReads, start, end, window, times, rows, periods };
}

function toPlan({ limits, readAt, problem }: PlanReading, lastUsedAt: number, now: number): Plan {
  return {
    limits: sortLimits(limits).map((limit) => renewLimit(limit, now)),
    isOutdated: readAt !== undefined && lastUsedAt - readAt > OUTDATED_MS,
    ...(readAt && { readAt }),
    ...(problem && { problem }),
  };
}

export function countTokens(usage: Usage, includeCacheReads: boolean): number {
  return usage.input + usage.output + (includeCacheReads ? usage.cacheRead : 0);
}
