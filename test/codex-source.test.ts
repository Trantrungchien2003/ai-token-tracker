import assert from "node:assert/strict";
import { test } from "node:test";

import { CodexLimits } from "../src/limits/codex-limits.ts";
import { CodexParser, createCodexSource } from "../src/sources/codex-source.ts";
import type { Usage } from "../src/usage/usage.ts";

const TIME = Date.parse("2026-12-24T08:00:00.000Z");

type Tokens = [input: number, cached: number, output: number];

const toUsage = ([input, cached, output]: Tokens) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: Math.floor(output / 2),
  total_tokens: input + output,
});

const line = (later: number, type: string, payload: unknown) =>
  JSON.stringify({ timestamp: new Date(TIME + later).toISOString(), type, payload });

const tokenCount = (later: number, total: Tokens, last: Tokens) =>
  line(later, "event_msg", {
    type: "token_count",
    info: { total_token_usage: toUsage(total), last_token_usage: toUsage(last), model_context_window: 400_000 },
    rate_limits: { primary: { used_percent: 12, window_minutes: 300, resets_at: 1 }, plan_type: "plus" },
  });

/** What newer versions write just before the event. */
const usageRecord = (later: number, id: string, total: Tokens, last: Tokens) =>
  line(later, "token_usage_record", {
    thread_id: "t",
    response_id: id,
    model: "gpt-5.5",
    usage: toUsage(last),
    turn_token_usage: toUsage(last),
    thread_token_usage: toUsage(total),
  });

function parseAll(lines: string[]): Usage[] {
  const parser = new CodexParser(new CodexLimits());
  return lines.flatMap((text) => parser.parse(Buffer.from(text)) ?? []);
}

const summarize = (usages: Usage[]) =>
  usages.map(({ at, input, output, cacheRead }) => [at - TIME, input, output, cacheRead]);

test("reads the usage of each response, without the cached part of its input", () => {
  const usages = parseAll([
    line(0, "session_meta", { id: "s", cwd: "D:\\App" }),
    tokenCount(1_000, [9_000, 2_000, 500], [9_000, 2_000, 500]),
    tokenCount(9_000, [21_000, 10_000, 800], [12_000, 8_000, 300]),
  ]);
  assert.deepEqual(summarize(usages), [
    [1_000, 7_000, 500, 2_000],
    [9_000, 4_000, 300, 8_000],
  ]);
  assert.ok(usages.every(({ provider }) => provider === "chatgpt"));
});

test("skips events that report only the limits, and the same response logged twice", () => {
  const usages = parseAll([
    line(0, "event_msg", { type: "token_count", info: null, rate_limits: {} }),
    tokenCount(1_000, [9_000, 0, 500], [9_000, 0, 500]),
    tokenCount(1_050, [9_000, 0, 500], [9_000, 0, 500]),
    line(1_100, "event_msg", { type: "token_count", info: null, rate_limits: {} }),
    tokenCount(1_200, [9_000, 0, 500], [9_000, 0, 500]),
    tokenCount(5_000, [10_000, 0, 600], [1_000, 0, 100]),
  ]);
  assert.deepEqual(
    summarize(usages).map(([later]) => later),
    [1_000, 5_000],
  );
});

test("skips the history a forked session starts with", () => {
  const usages = parseAll([
    line(0, "session_meta", { id: "new", forked_from_id: "old" }),
    line(1, "session_meta", { id: "old" }),
    tokenCount(2, [5_000, 0, 100], [5_000, 0, 100]),
    line(3, "response_item", { type: "message", role: "user", content: [] }),
    tokenCount(4, [9_000, 0, 300], [4_000, 0, 200]),
    // The first message of the new session.
    line(20_000, "event_msg", { type: "user_message", message: "tiếp" }),
    tokenCount(20_050, [9_000, 0, 300], [4_000, 0, 200]),
    tokenCount(31_000, [12_000, 0, 450], [3_000, 0, 150]),
  ]);
  assert.deepEqual(summarize(usages), [[31_000, 3_000, 150, 0]]);
});

test("counts a fork that only names its parent's history from its first response", () => {
  const usages = parseAll([
    line(0, "session_meta", { id: "new", forked_from_id: "old", history_base: { thread_id: "old" } }),
    line(5, "event_msg", { type: "task_started" }),
    usageRecord(900, "resp_7", [14_000, 9_000, 500], [5_000, 4_000, 200]),
    tokenCount(901, [14_000, 9_000, 500], [5_000, 4_000, 200]),
  ]);
  assert.deepEqual(summarize(usages), [[900, 1_000, 200, 4_000]]);
});

test("reads the records of newer versions instead of their events", () => {
  const usages = parseAll([
    // Begun with an older version.
    tokenCount(0, [1_000, 0, 10], [1_000, 0, 10]),
    usageRecord(5_000, "resp_1", [3_000, 1_000, 30], [2_000, 1_000, 20]),
    tokenCount(5_001, [3_000, 1_000, 30], [2_000, 1_000, 20]),
    // A total that was calculated in another way must not count the response again.
    usageRecord(9_000, "resp_2", [7_000, 3_000, 60], [4_000, 2_000, 30]),
    tokenCount(9_001, [7_500, 3_000, 60], [4_000, 2_000, 30]),
  ]);
  assert.deepEqual(summarize(usages), [
    [0, 1_000, 10, 0],
    [5_000, 1_000, 20, 1_000],
    [9_000, 2_000, 30, 2_000],
  ]);
  assert.deepEqual(
    usages.slice(1).map(({ key }) => key),
    ["codex:resp_1", "codex:resp_2"],
  );
});

test("ignores text that only mentions a token count", () => {
  assert.deepEqual(
    parseAll([
      line(0, "response_item", { type: "message", content: '{"type":"token_count"}' }),
      line(1, "response_item", { type: "token_count", info: {} }),
      '{"type":"event_msg","payload":{"type":"token_count"',
    ]),
    [],
  );
});

test("notes the limits of the plan, with or without usage", () => {
  const limits = new CodexLimits();
  const parser = new CodexParser(limits);
  const window = (used_percent: number, window_minutes: number) => ({ used_percent, window_minutes, resets_at: TIME / 1000 + 60 });
  const event = (later: number, used: number) =>
    Buffer.from(line(later, "event_msg", { type: "token_count", info: null, rate_limits: { primary: window(used, 300) } }));
  assert.equal(parser.parse(event(0, 10)), undefined);
  assert.equal(limits.read(TIME).limits[0]?.percentLeft, 90);

  // The history of the parent session was copied a week later, and says nothing about today.
  const fork = new CodexParser(limits);
  fork.parse(Buffer.from(line(5_000, "session_meta", { id: "f", forked_from_id: "s" })));
  fork.parse(event(5_001, 99));
  assert.equal(limits.read(TIME).limits[0]?.percentLeft, 90);
  fork.parse(event(9_000, 30));
  assert.deepEqual(limits.read(TIME), { limits: [{ minutes: 300, percentLeft: 70, resetsAt: TIME + 60_000 }], readAt: TIME + 9_000 });
});

test("never counts more cached tokens than input", () => {
  const [usage] = parseAll([tokenCount(0, [100, 400, 10], [100, 400, 10])]);
  assert.deepEqual(usage && [usage.input, usage.output, usage.cacheRead], [0, 10, 100]);
});

test("recognizes rollout files, archived or not", async () => {
  const codexSource = createCodexSource(new CodexLimits());
  assert.ok(codexSource.isLog("rollout-2026-12-24T15-00-00-0199-abc.jsonl"));
  assert.ok(!codexSource.isLog("history.jsonl"));
  assert.ok(!codexSource.isLog("rollout-2026-12-24.json"));
  const folders = await codexSource.folders();
  assert.deepEqual(
    folders.map((folder) => folder.split(/[\\/]/).at(-1)),
    ["sessions", "archived_sessions"],
  );
});
