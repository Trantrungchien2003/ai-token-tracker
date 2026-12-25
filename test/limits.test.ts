import assert from "node:assert/strict";
import { test } from "node:test";

process.env.TZ = "Asia/Ho_Chi_Minh";

const { readAntigravityAnswer } = await import("../src/limits/antigravity-limits.ts");
const { readClaudeAnswer } = await import("../src/limits/claude-limits.ts");
const { CodexLimits } = await import("../src/limits/codex-limits.ts");
const { describeLimit, formatReset, formatShortReset, getLimitName, getProblemText, getWindowName } = await import(
  "../src/limits/labels.ts"
);
const { createLimit, getPercentLeft, renewLimit, sortLimits } = await import("../src/limits/limit.ts");
const { formatPercent } = await import("../src/usage/format.ts");
const { buildSnapshot } = await import("../src/usage/snapshot.ts");

type Usage = import("../src/usage/usage.ts").Usage;
type PlanReading = import("../src/limits/limit.ts").PlanReading;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A Friday, 10:51:05 in Vietnam. */
const NOW = Date.parse("2026-12-25T03:51:05.000Z");

test("makes a limit from what is used", () => {
  assert.deepEqual(createLimit(300, 37.5, NOW), { minutes: 300, percentLeft: 62.5, resetsAt: NOW });
  assert.deepEqual(createLimit(300, 104, NaN), { minutes: 300, percentLeft: 0 });
  assert.deepEqual(createLimit(null, -3, NOW, "Claude Opus"), { minutes: 0, percentLeft: 100, scope: "Claude Opus", resetsAt: NOW });
  // A window that was not used yet ends in 1970, and never at all in Go.
  assert.deepEqual(createLimit(300, 0, 0), { minutes: 300, percentLeft: 100 });
  assert.deepEqual(createLimit(300, 0, Date.parse("0001-01-01T00:00:00Z")), { minutes: 300, percentLeft: 100 });
  for (const unknown of [null, undefined, "12", NaN]) assert.equal(createLimit(300, unknown, NOW), undefined);
});

test("a limit is full again when its window has ended", () => {
  const limit = { minutes: 300, percentLeft: 4, resetsAt: NOW };
  assert.equal(renewLimit(limit, NOW - 1), limit);
  assert.deepEqual(renewLimit(limit, NOW), { minutes: 300, percentLeft: 100 });
  assert.deepEqual(renewLimit({ minutes: 300, percentLeft: 4 }, NOW), { minutes: 300, percentLeft: 4 });
});

test("a plan has as much left as its scarcest main limit", () => {
  const limits = [
    { minutes: 10_080, percentLeft: 31 },
    { minutes: 10_080, percentLeft: 2, scope: "Claude Opus" },
    { minutes: 300, percentLeft: 63 },
  ];
  assert.equal(getPercentLeft(limits), 31);
  assert.equal(getPercentLeft([]), undefined);
  assert.equal(getPercentLeft(limits.slice(1, 2)), undefined);
  assert.deepEqual(sortLimits(limits).map(({ percentLeft }) => percentLeft), [63, 31, 2]);
});

/** What Codex 0.180.0 wrote to its log. */
const CODEX = {
  limit_id: "codex",
  limit_name: null,
  primary: { used_percent: 24.5, window_minutes: 300, resets_at: 1798182185 },
  secondary: { used_percent: 61.0, window_minutes: 10080, resets_at: 1798494665 },
  credits: { has_credits: false, unlimited: false, balance: null },
  individual_limit: null,
  spend_control_reached: null,
  plan_type: null,
  rate_limit_reached_type: null,
};

test("ChatGPT: reads the limits in the log and keeps the newest of each", () => {
  const codex = new CodexLimits();
  assert.deepEqual(codex.read(NOW), { limits: [] });
  codex.add(CODEX, NOW);
  const main = [
    { minutes: 300, percentLeft: 75.5, resetsAt: 1798182185_000 },
    { minutes: 10_080, percentLeft: 39, resetsAt: 1798494665_000 },
  ];
  assert.deepEqual(codex.read(NOW), { limits: main, readAt: NOW });

  // Logs are read in any order, and one without limits (an API key) says nothing.
  codex.add({ ...CODEX, primary: { ...CODEX.primary, used_percent: 5 } }, NOW - HOUR);
  codex.add({ ...CODEX, primary: null, secondary: null }, NOW + MINUTE);
  codex.add(null, NOW + MINUTE);
  codex.add(CODEX, NaN);
  assert.deepEqual(codex.read(NOW), { limits: main, readAt: NOW });

  // The limit of one model does not take the place of the main one.
  const spark = { limit_id: "codex_other", limit_name: "GPT-5.5-Spark", primary: { ...CODEX.primary, used_percent: 3 } };
  codex.add(spark, NOW + 2 * MINUTE);
  const other = { minutes: 300, percentLeft: 97, scope: "GPT-5.5-Spark", resetsAt: 1798182185_000 };
  assert.deepEqual(codex.read(NOW), { limits: [...main, other], readAt: NOW + 2 * MINUTE });
  // It is gone when its window has ended, while the main one is only full again.
  assert.equal(codex.read(NOW + 6 * HOUR).limits.length, 2);
});

test("ChatGPT: the week alone, as some plans have it", () => {
  const codex = new CodexLimits();
  codex.add({ primary: { used_percent: 100, window_minutes: 10079, resets_at: null }, secondary: null }, NOW);
  assert.deepEqual(codex.read(NOW).limits, [{ minutes: 10_079, percentLeft: 0 }]);
});

/** What Claude Code 2.1.358 answered. */
const CLAUDE = {
  session: { total_cost_usd: 0 },
  subscription_type: "max",
  rate_limits_available: true,
  rate_limits: {
    five_hour: { utilization: 37, resets_at: "2026-12-25T05:55:24.201Z" },
    seven_day: { utilization: 69, resets_at: "2026-12-27T05:49:24.201Z" },
    seven_day_oauth_apps: null,
    seven_day_opus: null,
    seven_day_sonnet: { utilization: 12, resets_at: "2026-12-27T05:49:24.201Z" },
    extra_usage: { is_enabled: false, monthly_limit: null, used_credits: null, utilization: null },
    limits: [{ kind: "session", group: "session", percent: 37, resets_at: "2026-12-25T05:55:24.201Z", scope: null }],
    model_scoped: [{ display_name: "Fable", utilization: 82, resets_at: "2026-12-27T05:49:24.201Z" }],
  },
  behaviors: null,
};

test("Claude: reads the answer of Claude Code", () => {
  const session = Date.parse("2026-12-25T05:55:24.201Z");
  const week = Date.parse("2026-12-27T05:49:24.201Z");
  assert.deepEqual(readClaudeAnswer({ subtype: "success", response: CLAUDE }), {
    limits: [
      { minutes: 300, percentLeft: 63, resetsAt: session },
      { minutes: 10_080, percentLeft: 31, resetsAt: week },
      { minutes: 10_080, percentLeft: 18, scope: "Claude Fable", resetsAt: week },
      { minutes: 10_080, percentLeft: 88, scope: "Claude Sonnet", resetsAt: week },
    ],
  });
});

test("Claude: takes the precise number, a window without an end, and each model once", () => {
  const rate_limits = {
    five_hour: { utilization: 0, resets_at: null },
    seven_day: { utilization: 99, utilization_precise: 98.6, resets_at: null },
    seven_day_sonnet: { utilization: 10, resets_at: null },
    seven_day_opus: { utilization: null, resets_at: null },
    model_scoped: [{ display_name: "Sonnet", utilization: 11, resets_at: null }],
  };
  const { limits } = readClaudeAnswer({ subtype: "success", response: { rate_limits_available: true, rate_limits } });
  assert.deepEqual(limits.map(({ scope, percentLeft }) => [scope, Math.round(percentLeft * 10) / 10]), [
    [undefined, 100],
    [undefined, 1.4],
    ["Claude Sonnet", 89],
  ]);
});

test("Claude: says why there are no limits", () => {
  const getProblem = (answer: Record<string, unknown>) => readClaudeAnswer(answer).problem;
  const signedOut = { subscription_type: null, rate_limits_available: false, rate_limits: null };
  assert.equal(getProblem({ subtype: "success", response: signedOut }), "noPlan");
  // The server of Anthropic is busy.
  assert.equal(getProblem({ subtype: "success", response: { ...CLAUDE, rate_limits: null } }), "failed");
  assert.equal(getProblem({ subtype: "success", response: { ...CLAUDE, rate_limits: {} } }), "failed");
  assert.equal(getProblem({ subtype: "error", error: "Unsupported control request subtype: get_usage" }), "outdated");
});

/** What `agy usage --json` 1.5.22 printed, as the tests of ClaudeBar have it. */
const AGY = {
  conversation_id: "",
  status: "SUCCESS",
  response: "Gemini Models\tWeekly Limit Remaining\t86%\t2026-12-08T06:13:58Z\n",
  duration_seconds: 0,
  num_turns: 0,
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Gemini Models",
          buckets: [
            { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.85, reset_time: "2026-12-28T06:13:58Z" },
            { id: "gemini-5h", window: "5h", remaining_fraction: 0.42, reset_time: "2026-12-25T06:13:58Z" },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { id: "3p-weekly", window: "weekly", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
            { id: "3p-5h", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
          ],
        },
      ],
    },
  },
};

test("Gemini: reads the answer of agy", () => {
  const round = (output: string) =>
    readAntigravityAnswer(output)?.limits.map((limit) => ({ ...limit, percentLeft: Math.round(limit.percentLeft) }));
  const expected = [
    { minutes: 10_080, percentLeft: 85, resetsAt: Date.parse("2026-12-28T06:13:58Z") },
    { minutes: 300, percentLeft: 42, resetsAt: Date.parse("2026-12-25T06:13:58Z") },
    { minutes: 10_080, percentLeft: 100, scope: "Claude/GPT ở Antigravity" },
    { minutes: 300, percentLeft: 100, scope: "Claude/GPT ở Antigravity" },
  ];
  assert.deepEqual(round(JSON.stringify(AGY)), expected);
  assert.deepEqual(round(`A new version of agy is available.\r\n${JSON.stringify(AGY, undefined, 2)}\r\n`), expected);
});

test("Gemini: leaves out what has no percentage", () => {
  const read = (buckets: unknown) =>
    readAntigravityAnswer(JSON.stringify({ status: "SUCCESS", command: { data: { groups: [{ name: "Gemini Models", buckets }] } } }));
  const good = { id: "gemini-daily", window: "daily", remaining_fraction: 0, reset_time: "soon" };
  assert.deepEqual(read([{ ...good, disabled: true }, { id: "gemini-5h", window: "5h" }, null, good]), {
    limits: [{ minutes: 1_440, percentLeft: 0 }],
  });
  assert.deepEqual(read([{ id: "x", window: "14d", remaining_fraction: 0.5 }])?.limits, [{ minutes: 20_160, percentLeft: 50, scope: "Gemini Models" }]);
  assert.deepEqual(read([{ id: "x", window: "session", remaining_fraction: 0.5 }])?.limits[0]?.minutes, 0);
  assert.equal(read([])?.problem, "failed");
  assert.equal(read(undefined)?.problem, "failed");
  for (const output of ["", "Error: Please sign in", '{"status":"ERROR"}', "[]", "{"]) {
    assert.equal(readAntigravityAnswer(output), undefined, output);
  }
});

test("names the windows by their length", () => {
  const cases: [number, string][] = [
    [0, "hạn mức"],
    [20, "20 phút"],
    [60, "1 giờ"],
    [299, "5 giờ"],
    [300, "5 giờ"],
    [1_440, "ngày"],
    [4_320, "3 ngày"],
    [10_079, "tuần"],
    [10_080, "tuần"],
    [40_320, "tháng"],
    [44_640, "tháng"],
  ];
  for (const [minutes, name] of cases) assert.equal(getWindowName(minutes), name);
  assert.equal(getLimitName("chatgpt", { minutes: 300, percentLeft: 1 }), "ChatGPT 5 giờ");
  assert.equal(getLimitName("claude", { minutes: 10_080, percentLeft: 1, scope: "Claude Opus" }), "Claude Opus tuần");
});

test("writes when a limit is full again", () => {
  const cases: [later: number, long: string, short: string][] = [
    [2 * HOUR, "12:51", "12:51"],
    [14 * HOUR, "T7 26/12 00:51", "00:51"],
    [2 * DAY, "CN 27/12 10:51", "CN"],
    [7 * DAY, "T6 1/1 10:51", "1/1"],
  ];
  for (const [later, long, short] of cases) {
    assert.equal(formatReset(NOW + later, NOW), long);
    assert.equal(formatShortReset(NOW + later, NOW), short);
  }
  assert.equal(describeLimit({ minutes: 300, percentLeft: 62.5, resetsAt: NOW + 2 * HOUR }, NOW), "còn 63%, đầy lại lúc 12:51");
  assert.equal(describeLimit({ minutes: 300, percentLeft: 100 }, NOW), "còn 100%");
  assert.deepEqual([0, 0.2, 0.99, 1, 9.4, 99.6, 100].map(formatPercent), ["0%", "<1%", "<1%", "1%", "9%", "100%", "100%"]);
});

test("has words for every problem", () => {
  for (const problem of ["noProgram", "outdated", "signedOut", "noPlan", "failed", undefined] as const) {
    for (const provider of ["chatgpt", "claude", "gemini"] as const) assert.ok(getProblemText(provider, problem).short);
  }
});

test("the snapshot has the plans as they are now", () => {
  const usage: Usage = { key: "a", provider: "claude", at: NOW - MINUTE, input: 5, output: 5, cacheRead: 0 };
  const read = (claude: PlanReading) =>
    buildSnapshot([usage, { ...usage, key: "b", at: NOW - HOUR }], {
      range: "live",
      now: NOW,
      includeCacheReads: false,
      loading: false,
      states: { chatgpt: "missing", claude: "missing", gemini: "missing" },
      plans: { claude },
    }).rows;
  const week = { minutes: 10_080, percentLeft: 31, resetsAt: NOW + DAY };
  const session = { minutes: 300, percentLeft: 3, resetsAt: NOW - MINUTE };
  const [chatgpt, claude] = read({ limits: [week, session], readAt: NOW - 5 * MINUTE });
  assert.equal(chatgpt?.plan, undefined);
  assert.equal(claude?.lastUsedAt, NOW - MINUTE);
  assert.deepEqual(claude?.plan, {
    limits: [{ minutes: 300, percentLeft: 100 }, week],
    readAt: NOW - 5 * MINUTE,
    isOutdated: false,
  });
  // Used for a while since the limits were read, for example because Claude Code does not answer.
  const old = read({ limits: [week], readAt: NOW - 30 * MINUTE, problem: "failed" })[1]?.plan;
  assert.deepEqual([old?.isOutdated, old?.problem], [true, "failed"]);
  assert.deepEqual(read({ limits: [] })[1]?.plan, { limits: [], isOutdated: false });
});
