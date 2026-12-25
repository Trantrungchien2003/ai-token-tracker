import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { AntigravityLog, antigravitySource } from "../src/sources/antigravity-source.ts";
import { listFiles } from "../src/sources/list-files.ts";
import { encodeMessage, makeTempFolder } from "./helpers.ts";

const TIME = Date.parse("2026-12-24T08:00:00.250Z");

interface CallOptions {
  input?: number;
  output?: number;
  cacheWrite?: number;
  cacheRead?: number;
  thinking?: number;
  response?: number;
  responseId?: string;
  at?: number | undefined;
  model?: string;
  displayName?: string;
  modelEnum?: string;
  steps?: number[];
}

const timestamp = (at: number) => ({ 1: Math.floor(at / 1000), 2: (at % 1000) * 1e6 });

/** One model call as Antigravity stores it, with a prompt around the fields the meter reads. */
function encodeCall(options: CallOptions): Buffer {
  const { input = 0, output = 0, cacheWrite = 0, cacheRead = 0, thinking = 0, response = 0 } = options;
  return encodeMessage({
    1: {
      1: "lời nhắc hệ thống ".repeat(400),
      4: {
        1: 246,
        2: input,
        3: output,
        4: cacheWrite,
        5: cacheRead,
        6: 24,
        9: thinking,
        10: response,
        11: options.responseId ?? "",
      },
      9: options.at === undefined ? { 2: 1 } : { 4: timestamp(options.at) },
      19: options.model ?? "gemini-3-pro",
      20: [
        { 1: "model_enum", 2: options.modelEnum ?? "MODEL_PLACEHOLDER_M8" },
        { 1: "other", 2: "x" },
      ],
      21: options.displayName ?? "Gemini 3 Pro (High)",
    },
    2: Buffer.from(options.steps ?? [0]),
  });
}

/** A conversation that stays open, as in the running app. */
class Conversation {
  readonly path: string;
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode = wal;
      CREATE TABLE trajectory_meta (trajectory_id text, PRIMARY KEY (trajectory_id));
      CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob, PRIMARY KEY (idx));
      CREATE TABLE gen_metadata (idx integer, data blob, size integer DEFAULT 0, PRIMARY KEY (idx));`);
  }

  setCall(index: number, options: CallOptions): void {
    const data = encodeCall(options);
    this.db.prepare("INSERT OR REPLACE INTO gen_metadata VALUES (?, ?, ?)").run(index, data, data.length);
  }

  setStep(index: number, at: number): void {
    const metadata = encodeMessage({ 1: timestamp(at) });
    this.db.prepare("INSERT OR REPLACE INTO steps VALUES (?, 1, ?, ?)").run(index, metadata, Buffer.alloc(9_000));
  }

  removeCallsFrom(index: number): void {
    this.db.prepare("DELETE FROM gen_metadata WHERE idx >= ?").run(index);
  }

  close(): void {
    this.db.close();
  }
}

test("reads the calls of a conversation the app still has open", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "one.db"));
  conversation.setCall(0, { input: 12_000, output: 900, thinking: 600, response: 300, responseId: "a", at: TIME });
  conversation.setCall(1, { input: 800, cacheRead: 12_000, thinking: 40, response: 60, responseId: "b", at: TIME + 9_000 });
  const usages = await new AntigravityLog(conversation.path).read();
  assert.deepEqual(
    usages.map(({ provider, at, input, output, cacheRead }) => [provider, at - TIME, input, output, cacheRead]),
    [
      ["gemini", 0, 12_000, 900, 0],
      ["gemini", 9_000, 800, 100, 12_000],
    ],
  );
  conversation.close();
});

test("reports each call once while the conversation grows", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "two.db"));
  const log = new AntigravityLog(conversation.path);
  assert.deepEqual(await log.read(), []);
  const keys = new Set<string>();
  for (let index = 0; index < 40; index++) {
    conversation.setStep(index, TIME);
    // A call that began long ago and has just ended counts now.
    conversation.setCall(index, { input: index + 1, output: 1, responseId: `r${index}`, at: TIME });
    const before = Date.now();
    const usages = await log.read();
    assert.deepEqual(
      usages.map(({ input }) => input),
      [index + 1],
    );
    assert.ok(usages.every(({ at }) => at >= before && at <= Date.now()));
    for (const { key } of usages) keys.add(key);
    assert.deepEqual(await log.read(), []);
  }
  assert.equal(keys.size, 40);
  conversation.close();
  assert.deepEqual(await log.read(), [], "nothing new when the app closes it");
});

test("counts a call that is written before its usage is known", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "late.db"));
  const log = new AntigravityLog(conversation.path);
  conversation.setCall(0, { at: TIME });
  assert.deepEqual(await log.read(), []);
  conversation.setCall(0, { input: 70, output: 7, responseId: "late", at: TIME });
  assert.deepEqual(
    (await log.read()).map(({ input, output }) => [input, output]),
    [[70, 7]],
  );
  conversation.close();
});

test("counts the calls that replace others after going back in the conversation", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "back.db"));
  for (let index = 0; index < 5; index++) {
    conversation.setCall(index, { input: 100 + index, output: 1, responseId: `first-${index}`, at: TIME });
  }
  const log = new AntigravityLog(conversation.path);
  assert.equal((await log.read()).length, 5);
  conversation.removeCallsFrom(2);
  conversation.setCall(2, { input: 502, output: 1, responseId: "second-2", at: TIME });
  assert.deepEqual(
    (await log.read()).map(({ input }) => input),
    [502],
  );
  conversation.setCall(3, { input: 503, output: 1, responseId: "second-3", at: TIME });
  assert.deepEqual(
    (await log.read()).map(({ input }) => input),
    [503],
  );
  conversation.close();
});

test("gives the tokens of other companies' models to their assistants", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "models.db"));
  const calls: [CallOptions, string][] = [
    [{ model: "claude-opus-4-6-thinking", displayName: "Claude Opus 4.6 (Thinking)" }, "claude"],
    [{ model: "", displayName: "", modelEnum: "MODEL_PLACEHOLDER_M26" }, "claude"],
    [{ model: "", displayName: "GPT-OSS 120B (Medium)", modelEnum: "MODEL_OPENAI_GPT_OSS_120B_MEDIUM" }, "chatgpt"],
    [{ model: "gemini-3-flash", displayName: "Gemini 3 Flash" }, "gemini"],
    [{ model: "", displayName: "", modelEnum: "MODEL_PLACEHOLDER_M999" }, "gemini"],
  ];
  calls.forEach(([options], index) => conversation.setCall(index, { ...options, input: 1, at: TIME }));
  assert.deepEqual(
    (await new AntigravityLog(conversation.path).read()).map(({ provider }) => provider),
    calls.map(([, provider]) => provider),
  );
  conversation.close();
});

test("takes the time from the step or the file when the call has none", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "times.db"));
  conversation.setStep(3, TIME + 1_000);
  conversation.setCall(0, { input: 1, steps: [3, 4] });
  conversation.setCall(1, { input: 1, steps: [9] });
  conversation.close();
  const fileTime = new Date(TIME + 60_000);
  utimesSync(conversation.path, fileTime, fileTime);
  assert.deepEqual(
    (await new AntigravityLog(conversation.path).read()).map(({ at }) => at - TIME),
    [1_000, 60_000],
  );
});

test("reads a database without the table as empty and refuses other files", async () => {
  const folder = makeTempFolder();
  const empty = new DatabaseSync(join(folder, "empty.db"));
  empty.exec("CREATE TABLE other (a)");
  empty.close();
  assert.deepEqual(await new AntigravityLog(join(folder, "empty.db")).read(), []);
  writeFileSync(join(folder, "text.db"), "không phải cơ sở dữ liệu".repeat(20));
  await assert.rejects(new AntigravityLog(join(folder, "text.db")).read(), /not a SQLite database/);
});

test("describes how a conversation is built without any of its text", async () => {
  const conversation = new Conversation(join(makeTempFolder(), "described.db"));
  conversation.setCall(0, { at: TIME });
  conversation.setCall(1, { input: 5, output: 1, responseId: "secret-id", at: TIME });
  const text = (await antigravitySource.describe?.(conversation.path))?.join("\n") ?? "";
  assert.match(text, /trajectory_meta, steps, gen_metadata/);
  assert.match(text, /gen_metadata \(idx, data, size\): 2 lượt gọi, 1 lượt có số token/);
  assert.match(text, /gốc\(1 2\) 1\(1 4 9 19 20 21\) 1\.4\(1 2 3 6 11\) 1\.9\(4\)/);
  assert.match(text, /gemini-3-pro \/ MODEL_PLACEHOLDER_M8 \/ Gemini 3 Pro \(High\)/);
  assert.doesNotMatch(text, /lời nhắc|secret-id/);
  conversation.close();
});

test("looks in the folder of every Antigravity app, but not in its backup", async () => {
  const home = makeTempFolder();
  for (const name of ["antigravity", "antigravity-ide", "antigravity-cli", "antigravity-backup", "tmp"]) {
    mkdirSync(join(home, ".gemini", name, "conversations"), { recursive: true });
  }
  const conversations = join(home, ".gemini", "antigravity-ide", "conversations");
  for (const name of ["a.db", "a.db-wal", "a.db-shm", "old.pb", "b.db.tmp"]) writeFileSync(join(conversations, name), "");
  const past = new Date(TIME);
  utimesSync(join(conversations, "a.db"), past, past);

  const previous = process.env.HOME;
  process.env.HOME = home;
  try {
    const folders = await antigravitySource.folders();
    assert.deepEqual(
      folders.map((folder) => folder.slice(home.length).split(/[\\/]/)[2]).sort(),
      ["antigravity", "antigravity-cli", "antigravity-ide"],
    );
    assert.match((await antigravitySource.describe?.(undefined))?.join() ?? "", /antigravity-ide/);
    const isWanted = (name: string) => antigravitySource.isLog(name) || !!antigravitySource.isLocked?.(name);
    const found = await listFiles(conversations, isWanted, antigravitySource.companions);
    assert.deepEqual(found.map(({ name }) => name).sort(), ["a.db", "old.pb"]);
    const database = found.find(({ name }) => name === "a.db");
    assert.ok(database && database.modifiedAt > TIME, "changed when its log did");
  } finally {
    process.env.HOME = previous;
  }
});
