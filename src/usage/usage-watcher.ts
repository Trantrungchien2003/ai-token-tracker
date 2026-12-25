import { listFiles } from "../sources/list-files.ts";
import { exists, type LogFile, type LogSource } from "../sources/log-source.ts";
import { historyStart, type SourceState } from "./snapshot.ts";
import type { UsageStore } from "./usage-store.ts";
import type { Provider } from "./usage.ts";

const MINUTE = 60_000;

export interface Pace {
  /** ms between two reads of the logs that are being written, while the panel is visible. */
  visible: number;
  /** The same while it is hidden. */
  hidden: number;
  /** ms between two searches of the folders for new logs. */
  search: number;
}

const PACE: Pace = { visible: 2_000, hidden: 10_000, search: 15_000 };

/** Searching takes at most 1/50 of the time, however slow the disk is. */
const SEARCH_REST_FACTOR = 50;

/** A log that got something new this recently is read every time, one of the last day at every search. */
const ACTIVE_MS = 10 * MINUTE;
const RECENT_MS = 24 * 60 * MINUTE;

/** How long older logs are read before the panel is updated with what they added. */
const BACKLOG_MS = 500;

interface WatchedLog {
  path: string;
  source: LogSource;
  file: LogFile;
  modifiedAt: number;
  wasRead: boolean;
  /** When a read last found something new. */
  grewAt: number;
}

/** What the watcher found for one source, for the report that helps to find out why a number is missing. */
export interface SourceStatus {
  source: LogSource;
  folders: { path: string; exists: boolean; logs: number; lockedLogs: number }[];
  newestLog: { path: string; modifiedAt: number } | undefined;
  /** Responses of the last days found since the editor started. */
  responses: number;
  /** The last log that could not be read, and why. */
  error: string | undefined;
}

/** Keeps a store up to date with the logs of all sources, for as long as the editor runs. */
export class UsageWatcher {
  private readonly sources: readonly LogSource[];
  private readonly store: UsageStore;
  private readonly onUpdate: () => void;
  private readonly pace: Pace;
  private readonly logs = new Map<string, WatchedLog>();
  /** Logs that were not read yet, the newest first. */
  private backlog: WatchedLog[] = [];
  private statuses = new Map<LogSource, SourceStatus>();
  private searchAt = 0;
  private hasSearched = false;
  private isVisible = false;
  private isRunning = false;
  private isDisposed = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(sources: readonly LogSource[], store: UsageStore, onUpdate: () => void, pace: Pace = PACE) {
    this.sources = sources;
    this.store = store;
    this.onUpdate = onUpdate;
    this.pace = pace;
  }

  /** Whether logs of the last days are still waiting to be read. */
  get isLoading(): boolean {
    return !this.hasSearched || this.backlog.length > 0;
  }

  start(): void {
    this.schedule(0);
  }

  dispose(): void {
    this.isDisposed = true;
    clearTimeout(this.timer);
  }

  /** Reads often while somebody is looking, and at once when they start to. */
  setVisible(isVisible: boolean): void {
    if (isVisible === this.isVisible) return;
    this.isVisible = isVisible;
    if (isVisible) this.schedule(0);
  }

  getStates(): Record<Provider, SourceState> {
    const states: Record<Provider, SourceState> = { chatgpt: "missing", claude: "missing", gemini: "missing" };
    for (const { source, folders } of this.statuses.values()) {
      if (folders.some(({ logs }) => logs > 0)) states[source.provider] = "ready";
      else if (folders.some(({ lockedLogs }) => lockedLogs > 0)) states[source.provider] = "locked";
    }
    return states;
  }

  getStatuses(): SourceStatus[] {
    return [...this.statuses.values()];
  }

  private schedule(pause: number): void {
    // A running round schedules the next one itself.
    if (this.isRunning || this.isDisposed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), pause);
  }

  private async run(): Promise<void> {
    this.isRunning = true;
    const wasVisible = this.isVisible;
    try {
      await this.readNew();
    } finally {
      this.isRunning = false;
    }
    if (this.isDisposed) return;
    this.onUpdate();
    const becameVisible = this.isVisible && !wasVisible;
    if (this.backlog.length > 0 || becameVisible) this.schedule(0);
    else this.schedule(this.isVisible ? this.pace.visible : this.pace.hidden);
  }

  private async readNew(): Promise<void> {
    const startedAt = Date.now();
    if (startedAt >= this.searchAt) {
      const recent = await this.search(startedAt);
      const endedAt = Date.now();
      this.searchAt = endedAt + Math.max(this.pace.search, (endedAt - startedAt) * SEARCH_REST_FACTOR);
      for (const log of recent) await this.read(log);
    } else {
      for (const log of this.logs.values()) if (startedAt - log.grewAt < ACTIVE_MS) await this.read(log);
    }

    const backlogUntil = Date.now() + BACKLOG_MS;
    while (this.backlog.length > 0 && Date.now() < backlogUntil && !this.isDisposed) {
      const log = this.backlog.shift();
      if (log) await this.read(log);
    }
  }

  /** Looks for new logs and returns the known ones that may have grown. */
  private async search(now: number): Promise<WatchedLog[]> {
    const oldest = historyStart(now);
    const recent: WatchedLog[] = [];
    for (const source of this.sources) {
      const status: SourceStatus = {
        source,
        folders: [],
        newestLog: undefined,
        responses: this.statuses.get(source)?.responses ?? 0,
        error: this.statuses.get(source)?.error,
      };
      for (const folder of new Set(await source.folders())) {
        const isWanted = (name: string) => source.isLog(name) || (source.isLocked?.(name) ?? false);
        const files = await listFiles(folder, isWanted, source.companions);
        const logs = files.filter(({ name }) => source.isLog(name));
        status.folders.push({
          path: folder,
          exists: files.length > 0 || (await exists(folder)),
          logs: logs.length,
          lockedLogs: files.length - logs.length,
        });
        for (const { path, modifiedAt } of logs) {
          if (modifiedAt > (status.newestLog?.modifiedAt ?? 0)) status.newestLog = { path, modifiedAt };
          const known = this.logs.get(path);
          if (!known) {
            if (modifiedAt < oldest) continue;
            const file = source.open(path);
            const log: WatchedLog = { path, source, file, modifiedAt, wasRead: false, grewAt: modifiedAt };
            this.logs.set(path, log);
            this.backlog.push(log);
          } else if (modifiedAt !== known.modifiedAt || now - known.grewAt < RECENT_MS) {
            known.modifiedAt = modifiedAt;
            recent.push(known);
          }
        }
      }
      this.statuses.set(source, status);
    }
    this.hasSearched = true;
    const waiting = new Set(this.backlog);
    this.backlog.sort((a, b) => b.modifiedAt - a.modifiedAt);
    this.store.prune(oldest);
    return recent.filter((log) => !waiting.has(log));
  }

  private async read(log: WatchedLog): Promise<void> {
    const status = this.statuses.get(log.source);
    try {
      const oldest = historyStart(Date.now());
      const usages = await log.file.read();
      // What the first read finds may have been there for days.
      if (usages.length > 0 && log.wasRead) log.grewAt = Date.now();
      log.wasRead = true;
      for (const usage of usages) {
        if (usage.at < oldest) continue;
        const isNew = this.store.add(usage, log.path);
        if (isNew && status) status.responses++;
      }
    } catch (error) {
      // The app may be writing right now or have deleted the file. The next round tries again.
      if (status) status.error = `${log.path}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}
