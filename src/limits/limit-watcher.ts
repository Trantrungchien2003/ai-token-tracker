import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Provider } from "../usage/usage.ts";
import type { Limit, LimitProblem, PlanReading } from "./limit.ts";

const MINUTE = 60_000;

export interface LimitPace {
  /** ms between two questions while the assistant is used. */
  active: number;
  /** The same while it is not used here but somebody looks: the plan may be used elsewhere. */
  idle: number;
  /** ms between two searches for a program that is missing. */
  search: number;
  /** ms between two looks at what the other windows of the editor were told. */
  look: number;
  /** ms after which a question without an answer was given up, for example because its window was closed. */
  giveUp: number;
}

const PACE: LimitPace = { active: 5 * MINUTE, idle: 30 * MINUTE, search: MINUTE, look: 15_000, giveUp: 40_000 };

/** Problems that stay are asked about less and less often, up to this many times the usual pause. */
const MAX_PAUSE_FACTOR = 8;

const MAX_DETAIL_LENGTH = 300;

export interface Answer {
  limits: Limit[];
  problem?: LimitProblem;
  /** The program that was asked. */
  program?: string;
  /** What went wrong, for the report. */
  detail?: string;
}

/** An assistant with a program that knows how much of the plan is left. */
export interface LimitSource {
  provider: Provider;
  ask(folder: string, signal: AbortSignal): Promise<Answer>;
}

/** The last answer, kept in a file for all windows of the editor. */
export interface SavedAnswer extends Answer, PlanReading {
  /** When the question was asked, or 0 before the first answer. */
  askedAt: number;
  /** When a window began to ask again, until it has the answer. */
  startedAt?: number;
  /** How many answers in a row had a problem. */
  failures: number;
}

type ShouldAsk = (saved: SavedAnswer | undefined, provider: Provider) => boolean;

/** Whether the numbers can have changed enough to ask again. */
export function isDue(
  saved: SavedAnswer | undefined,
  lastUsedAt: number,
  isWatched: boolean,
  now: number,
  pace: LimitPace,
): boolean {
  if (!saved || saved.askedAt === 0 || saved.askedAt > now) return isWatched;
  const { askedAt, limits, problem, failures } = saved;
  const hasEnded = limits.some(({ resetsAt = 0 }) => resetsAt > askedAt && resetsAt <= now);
  const isUsed = hasEnded || lastUsedAt > askedAt;
  if (!isUsed && !isWatched) return false;
  let pause = isUsed ? pace.active : pace.idle;
  if (problem === "noProgram") pause = pace.search;
  else if (problem) pause = pace.active * Math.min(2 ** (failures - 1), MAX_PAUSE_FACTOR);
  return now - askedAt >= pause;
}

/**
 * Asks the programs of the assistants how much of the plan is left. All windows of the editor share the
 * answers, so that however many are open, one of them asks.
 */
export class LimitWatcher {
  private readonly sources: readonly LimitSource[];
  private readonly folder: string;
  private readonly onUpdate: () => void;
  private readonly pace: LimitPace;
  private readonly answers = new Map<Provider, SavedAnswer>();
  private readonly stop = new AbortController();
  private round: Promise<void> | undefined;
  private nextLookAt = 0;

  constructor(sources: readonly LimitSource[], folder: string, onUpdate: () => void, pace: LimitPace = PACE) {
    this.sources = sources;
    this.folder = folder;
    this.onUpdate = onUpdate;
    this.pace = pace;
  }

  dispose(): void {
    this.stop.abort();
  }

  get(provider: Provider): SavedAnswer | undefined {
    return this.answers.get(provider);
  }

  /** To be called often, with the time each assistant was last used here and whether somebody looks. */
  check(lastUses: ReadonlyMap<Provider, number>, isWatched: boolean): void {
    if (this.round || Date.now() < this.nextLookAt) return;
    this.start((saved, provider) => isDue(saved, lastUses.get(provider) ?? 0, isWatched, Date.now(), this.pace));
  }

  /** Asks now. */
  async refresh(): Promise<void> {
    await this.round;
    await this.start(() => true);
  }

  private start(shouldAsk: ShouldAsk): Promise<void> {
    this.round = this.lookAtAll(shouldAsk).finally(() => {
      this.round = undefined;
      this.nextLookAt = Date.now() + this.pace.look;
    });
    return this.round;
  }

  private async lookAtAll(shouldAsk: ShouldAsk): Promise<void> {
    // The programs run in this folder too. When it cannot be made, their answers say so.
    await mkdir(this.folder, { recursive: true }).catch(() => {});
    await Promise.all(this.sources.map((source) => this.look(source, shouldAsk)));
  }

  private async look(source: LimitSource, shouldAsk: ShouldAsk): Promise<void> {
    const { provider } = source;
    const path = join(this.folder, `limits-${provider}.json`);
    const saved = (await load(path)) ?? this.answers.get(provider);
    if (saved) this.set(provider, saved);
    const askedAt = Date.now();
    const isAsking = saved?.startedAt !== undefined && Math.abs(askedAt - saved.startedAt) < this.pace.giveUp;
    if (isAsking || this.stop.signal.aborted || !shouldAsk(saved, provider)) return;

    await save(path, { ...(saved ?? { limits: [], askedAt: 0, failures: 0 }), startedAt: askedAt });
    const answer = await source
      .ask(this.folder, this.stop.signal)
      .catch((reason: unknown): Answer => ({ limits: [], problem: "failed", detail: String(reason) }));
    if (this.stop.signal.aborted) return;
    const next = toSaved(answer, askedAt, saved);
    this.set(provider, next);
    await save(path, next);
  }

  private set(provider: Provider, answer: SavedAnswer): void {
    const knownAt = this.answers.get(provider)?.askedAt ?? 0;
    this.answers.set(provider, answer);
    if (answer.askedAt !== knownAt) this.onUpdate();
  }
}

function toSaved(answer: Answer, askedAt: number, before: SavedAnswer | undefined): SavedAnswer {
  if (!answer.problem) return { ...answer, askedAt, readAt: askedAt, failures: 0 };
  const saved = { ...answer, detail: shorten(answer.detail), askedAt, failures: (before?.failures ?? 0) + 1 };
  // Not answering once does not change what was read before.
  if (answer.problem !== "failed" || before?.readAt === undefined) return saved;
  return { ...saved, limits: before.limits, readAt: before.readAt };
}

/** The beginning of what a program said, without the address of an account. */
function shorten(detail = ""): string {
  const lines = detail.split(/\r?\n/).filter((line) => line.trim() !== "");
  return lines.slice(0, 3).join(" / ").replace(/\S+@\S+/g, "…@…").slice(0, MAX_DETAIL_LENGTH);
}

async function load(path: string): Promise<SavedAnswer | undefined> {
  try {
    const answer = JSON.parse(await readFile(path, "utf8")) as SavedAnswer;
    // Another version may have written something else.
    const isValid = Number.isFinite(answer.askedAt) && answer.limits.every(({ percentLeft }) => percentLeft >= 0);
    return isValid ? answer : undefined;
  } catch {
    // There is none yet, or another window is writing it right now.
    return undefined;
  }
}

async function save(path: string, answer: SavedAnswer): Promise<void> {
  try {
    await writeFile(path, JSON.stringify(answer));
  } catch {
    // This window still knows the answer.
  }
}
