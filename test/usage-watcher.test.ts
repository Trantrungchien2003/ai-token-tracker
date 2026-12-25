import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import { ClaudeParser } from "../src/sources/claude-source.ts";
import { LineLog } from "../src/sources/line-log.ts";
import type { LogSource } from "../src/sources/log-source.ts";
import { UsageStore } from "../src/usage/usage-store.ts";
import { UsageWatcher, type Pace } from "../src/usage/usage-watcher.ts";
import { makeTempFolder } from "./helpers.ts";

const HOUR = 3_600_000;
const FAST: Pace = { visible: 5, hidden: 5, search: 10 };

let nextId = 0;
const makeLine = (output: number, at = Date.now()) => {
  const id = nextId++;
  const message = { id: `msg_${id}`, usage: { input_tokens: 0, output_tokens: output } };
  return `${JSON.stringify({ type: "assistant", timestamp: new Date(at).toISOString(), requestId: `r${id}`, message })}\n`;
};

const makeSource = (folder: string, changes: Partial<LogSource> = {}): LogSource => ({
  provider: "claude",
  app: "Thử",
  folders: async () => [folder],
  isLog: (name) => name.endsWith(".jsonl"),
  isLocked: (name) => name.endsWith(".pb"),
  open: (path) => new LineLog(path, () => new ClaudeParser()),
  ...changes,
});

function watch(sources: LogSource[], pace = FAST) {
  const store = new UsageStore();
  const waiting = new Set<() => void>();
  let rounds = 0;
  const watcher = new UsageWatcher(
    sources,
    store,
    () => {
      rounds++;
      for (const check of waiting) check();
    },
    pace,
  );
  after(() => watcher.dispose());
  watcher.start();
  const total = () => [...store.values()].reduce((sum, { output }) => sum + output, 0);
  /** Resolves as soon as a round ends in the wanted state. */
  const until = (isReached: () => boolean, what: string) =>
    new Promise<void>((resolve, reject) => {
      const check = () => {
        if (!isReached()) return;
        waiting.delete(check);
        clearTimeout(limit);
        resolve();
      };
      const limit = setTimeout(() => reject(new Error(`${what}; total is ${total()}`)), 5_000);
      waiting.add(check);
      check();
    });
  return { store, watcher, total, until, getRounds: () => rounds };
}

test("reads old logs, then follows the ones that grow and the new ones", async () => {
  const folder = makeTempFolder();
  mkdirSync(join(folder, "a"));
  const first = join(folder, "a", "1.jsonl");
  writeFileSync(first, makeLine(100) + makeLine(20));
  const { watcher, total, until } = watch([makeSource(folder)]);
  assert.equal(watcher.isLoading, true);
  await until(() => !watcher.isLoading, "old logs are read");
  assert.equal(total(), 120);
  assert.equal(watcher.getStates().claude, "ready");
  assert.equal(watcher.getStates().chatgpt, "missing");

  appendFileSync(first, makeLine(3));
  await until(() => total() === 123, "the log grew");
  mkdirSync(join(folder, "b", "subagents"), { recursive: true });
  writeFileSync(join(folder, "b", "subagents", "2.jsonl"), makeLine(1_000));
  await until(() => total() === 1_123, "a new log");
  rmSync(first);
  appendFileSync(join(folder, "b", "subagents", "2.jsonl"), makeLine(5_000));
  await until(() => total() === 6_123, "another log was deleted");
});

test("follows a log whose time does not change while its app keeps it open", async () => {
  const folder = makeTempFolder();
  const path = join(folder, "1.jsonl");
  writeFileSync(path, makeLine(1));
  const old = new Date(Date.now() - 3 * HOUR);
  utimesSync(path, old, old);
  const { watcher, total, until } = watch([makeSource(folder)]);
  await until(() => !watcher.isLoading, "old logs are read");
  appendFileSync(path, makeLine(10));
  utimesSync(path, old, old);
  await until(() => total() === 11, "the log grew without a new time");
});

test("reads only the logs that are being written in every round", async () => {
  const folder = makeTempFolder();
  const old = new Date(Date.now() - 3 * HOUR);
  writeFileSync(join(folder, "old.jsonl"), makeLine(1, old.getTime()));
  utimesSync(join(folder, "old.jsonl"), old, old);
  writeFileSync(join(folder, "new.jsonl"), makeLine(1));
  const reads = { "old.jsonl": 0, "new.jsonl": 0 };
  const source = makeSource(folder, {
    open(path) {
      const log = new LineLog(path, () => new ClaudeParser());
      return {
        read() {
          reads[path.endsWith("old.jsonl") ? "old.jsonl" : "new.jsonl"]++;
          return log.read();
        },
      };
    },
  });
  const { until } = watch([source], { visible: 2, hidden: 2, search: 30_000 });
  await until(() => reads["new.jsonl"] > 10, "the new log is read often");
  assert.equal(reads["old.jsonl"], 1);
});

test("leaves out what is older than the last days", async () => {
  const folder = makeTempFolder();
  const old = new Date(Date.now() - 9 * 24 * HOUR);
  writeFileSync(join(folder, "old.jsonl"), makeLine(7, old.getTime()));
  utimesSync(join(folder, "old.jsonl"), old, old);
  writeFileSync(join(folder, "long.jsonl"), makeLine(100, old.getTime()) + makeLine(30));
  let opened = 0;
  const source = makeSource(folder, {
    open: (path) => {
      opened++;
      return new LineLog(path, () => new ClaudeParser());
    },
  });
  const { store, watcher, total, until } = watch([source]);
  await until(() => !watcher.isLoading, "old logs are read");
  assert.equal(opened, 1, "a log from long ago is not even opened");
  assert.equal(total(), 30);
  assert.equal(store.size, 1);
});

test("counts each response once in the report and names what went wrong", async () => {
  const folder = makeTempFolder();
  const line = makeLine(5);
  writeFileSync(join(folder, "1.jsonl"), line + line + line);
  writeFileSync(join(folder, "2.jsonl"), "");
  writeFileSync(join(folder, "old.pb"), "");
  const source = makeSource(folder, {
    open: (path) =>
      path.endsWith("2.jsonl")
        ? { read: () => Promise.reject(new Error("bị khoá")) }
        : new LineLog(path, () => new ClaudeParser()),
  });
  const { watcher, until } = watch([source]);
  await until(() => !watcher.isLoading, "old logs are read");
  const [status] = watcher.getStatuses();
  assert.deepEqual(status?.folders, [{ path: folder, exists: true, logs: 2, lockedLogs: 1 }]);
  assert.equal(status?.responses, 1);
  assert.match(status?.error ?? "", /2\.jsonl: bị khoá$/);
  assert.ok((status?.newestLog?.modifiedAt ?? 0) > Date.now() - HOUR);
});

test("tells encrypted logs from missing ones", async () => {
  const locked = makeTempFolder();
  writeFileSync(join(locked, "old.pb"), "");
  const missing = join(locked, "không có");
  const { watcher, until } = watch([
    makeSource(locked, { provider: "gemini" }),
    makeSource(missing, { provider: "chatgpt" }),
  ]);
  await until(() => !watcher.isLoading, "the folders are searched");
  assert.deepEqual(watcher.getStates(), { chatgpt: "missing", claude: "missing", gemini: "locked" });
  assert.deepEqual(
    watcher.getStatuses().map(({ folders }) => folders[0]?.exists),
    [true, false],
  );
});

test("reads at once when the panel is opened and stops when it is disposed", async () => {
  const folder = makeTempFolder();
  const path = join(folder, "1.jsonl");
  writeFileSync(path, makeLine(1));
  const slow: Pace = { visible: 30_000, hidden: 30_000, search: 30_000 };
  const { watcher, total, until, getRounds } = watch([makeSource(folder)], slow);
  await until(() => !watcher.isLoading, "old logs are read");
  appendFileSync(path, makeLine(2));
  const rounds = getRounds();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(getRounds(), rounds, "the hidden panel waits");
  watcher.setVisible(true);
  await until(() => total() === 3, "the panel was opened");

  watcher.dispose();
  const last = getRounds();
  watcher.setVisible(false);
  watcher.setVisible(true);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(getRounds(), last);
});
