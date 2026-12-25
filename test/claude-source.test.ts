import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { claudeSource, ClaudeParser } from "../src/sources/claude-source.ts";
import { listFiles } from "../src/sources/list-files.ts";
import { UsageStore } from "../src/usage/usage-store.ts";
import { makeTempFolder } from "./helpers.ts";

const TIME = Date.parse("2026-12-24T08:00:00.000Z");

interface LineOptions {
  id?: string;
  requestId?: string | undefined;
  at?: number;
  usage?: Record<string, unknown> | null;
  type?: string;
}

/** One line of a transcript, with the fields Claude Code writes. */
function claudeLine(options: LineOptions = {}): string {
  const { id = "msg_1", requestId = "req_1", at = TIME, type = "assistant" } = options;
  const usage =
    options.usage === undefined
      ? {
          input_tokens: 10,
          cache_creation_input_tokens: 2_000,
          cache_read_input_tokens: 50_000,
          output_tokens: 300,
          cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 2_000 },
          service_tier: "standard",
        }
      : options.usage;
  return JSON.stringify({
    parentUuid: "a",
    isSidechain: false,
    type,
    message: { id, type: "message", role: "assistant", model: "claude-opus-5-5", content: [], usage },
    requestId,
    uuid: "b",
    timestamp: new Date(at).toISOString(),
  });
}

const parse = (line: string) => new ClaudeParser().parse(Buffer.from(line));

test("adds what was written to the cache to the input and keeps cache reads apart", () => {
  assert.deepEqual(parse(claudeLine()), {
    key: "claude:msg_1:req_1",
    provider: "claude",
    at: TIME,
    input: 2_010,
    output: 300,
    cacheRead: 50_000,
  });
});

test("ignores lines without a real response", () => {
  assert.equal(parse(claudeLine({ type: "user" })), undefined, "a user line that quotes a usage");
  assert.equal(parse(claudeLine({ usage: null })), undefined, "no usage");
  assert.equal(parse(claudeLine({ usage: { input_tokens: 0, output_tokens: 0 } })), undefined, "a synthetic message");
  assert.equal(parse(claudeLine().replace(new Date(TIME).toISOString(), "hôm qua")), undefined, "no time");
  assert.equal(parse(claudeLine().slice(0, -5)), undefined, "a damaged line");
  assert.equal(parse('{"type":"assistant","message":{"usage":"nhiều"}}'), undefined, "usage of another kind");
});

test("counts a response with several lines once, at the time it ended", async () => {
  const folder = makeTempFolder();
  const path = join(folder, "session.jsonl");
  const lines = [0, 400, 900].map((later) => claudeLine({ at: TIME + later }));
  writeFileSync(path, `${lines.join("\n")}\n${claudeLine({ id: "msg_2", requestId: "req_2", at: TIME + 5_000 })}\n`);
  const store = new UsageStore();
  const added = (await claudeSource.open(path).read()).map((usage) => store.add(usage, path));
  assert.deepEqual(added, [true, false, false, true]);
  assert.deepEqual(
    [...store.values()].map(({ at, output }) => [at - TIME, output]),
    [
      [900, 300],
      [5_000, 300],
    ],
  );
});

test("counts the history of a forked conversation once, at its first time", async () => {
  const folder = makeTempFolder();
  const original = join(folder, "original.jsonl");
  const fork = join(folder, "fork.jsonl");
  writeFileSync(original, `${claudeLine()}\n${claudeLine({ at: TIME + 700 })}\n`);
  // The copy carries the time it was made.
  const forkedAt = TIME + 3_600_000;
  const own = claudeLine({ id: "msg_9", requestId: "req_9", at: forkedAt + 60_000 });
  writeFileSync(fork, `${claudeLine({ at: forkedAt })}\n${own}\n`);
  for (const order of [
    [original, fork],
    [fork, original],
  ]) {
    const store = new UsageStore();
    for (const path of order) for (const usage of await claudeSource.open(path).read()) store.add(usage, path);
    assert.equal(store.size, 2);
    const [first] = [...store.values()].sort((a, b) => a.at - b.at);
    assert.ok(first && first.at < forkedAt, "not at the time of the copy");
  }
});

test("finds the transcripts of sessions and subagents of every project", async () => {
  const home = makeTempFolder();
  const projects = join(home, "projects");
  const files = ["D--App/1.jsonl", "D--App/1/subagents/agent-a.jsonl", "C--Khac/2.jsonl"];
  for (const file of [...files, "D--App/1/tool-results/x.txt", "D--App/memory/MEMORY.md"]) {
    mkdirSync(join(projects, file, ".."), { recursive: true });
    writeFileSync(join(projects, file), "");
  }
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  try {
    const [folder] = await claudeSource.folders();
    assert.equal(folder, projects);
    const found = await listFiles(folder, claudeSource.isLog);
    assert.deepEqual(found.map(({ path }) => path).sort(), files.map((file) => join(projects, file)).sort());
  } finally {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  }
});
