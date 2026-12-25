import assert from "node:assert/strict";
import { test } from "node:test";

// The user's time zone, set before the first date is made.
process.env.TZ = "Asia/Ho_Chi_Minh";

const { formatClock, formatClockSeconds, formatDay, formatExact, formatTokens, formatWeekday } = await import("../src/usage/format.ts");
const { buildSnapshot, historyStart, RANGES, startOfDay } = await import("../src/usage/snapshot.ts");
const { UsageStore } = await import("../src/usage/usage-store.ts");
const { PROVIDERS, toCount } = await import("../src/usage/usage.ts");
const { createRandom } = await import("./helpers.ts");

type Usage = import("../src/usage/usage.ts").Usage;
type SnapshotOptions = import("../src/usage/snapshot.ts").SnapshotOptions;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A Thursday, 15:20:07 in Vietnam. */
const NOW = Date.parse("2026-12-24T08:20:07.300Z");

let nextKey = 0;
const makeUsage = (ago: number, tokens: Partial<Usage> = {}): Usage => ({
  key: `k${nextKey++}`,
  provider: "claude",
  at: NOW - ago,
  input: 0,
  output: 0,
  cacheRead: 0,
  ...tokens,
});

const snapshot = (usages: Usage[], options: Partial<SnapshotOptions> = {}) =>
  buildSnapshot(usages, {
    range: "live",
    now: NOW,
    includeCacheReads: false,
    loading: false,
    states: { chatgpt: "missing", claude: "missing", gemini: "locked" },
    plans: {},
    ...options,
  });

test("formats token counts", () => {
  const cases: [number, string][] = [
    [0, "0"],
    [7.4, "7"],
    [950, "950"],
    [999, "999"],
    [1_000, "1k"],
    [1_249, "1,2k"],
    [12_345, "12,3k"],
    [99_949, "99,9k"],
    [99_951, "100k"],
    [123_456, "123k"],
    [999_499, "999k"],
    [999_500, "1M"],
    [1_234_567, "1,2M"],
    [45_600_000, "45,6M"],
    [2_340_000_000, "2,3B"],
  ];
  for (const [value, text] of cases) assert.equal(formatTokens(value), text);
  assert.equal(formatExact(1_234_567), "1.234.567");
  assert.equal(formatExact(999), "999");
  assert.equal(formatExact(0), "0");
});

test("formats times in local time", () => {
  assert.equal(formatClock(NOW), "15:20");
  assert.equal(formatClockSeconds(NOW), "15:20:07");
  assert.equal(formatWeekday(NOW), "T5");
  assert.equal(formatWeekday(NOW + 3 * DAY), "CN");
  assert.equal(formatDay(NOW), "24/12");
  assert.equal(startOfDay(NOW), Date.parse("2026-12-24T00:00:00+07:00"));
  assert.equal(historyStart(NOW), Date.parse("2026-12-18T00:00:00+07:00"));
});

test("reads only real counts from a log", () => {
  assert.deepEqual([12, 0, -5, NaN, Infinity, "12", null, undefined].map(toCount), [12, 0, 0, 0, 0, 0, 0, 0]);
});

test("adds up the range, the last minute and the change to the minute before", () => {
  const { rows } = snapshot([
    makeUsage(10_000, { input: 100, output: 20, cacheRead: 9_000 }),
    makeUsage(59_999, { output: 5 }),
    makeUsage(60_000, { output: 40 }),
    makeUsage(14 * MINUTE, { input: 1_000 }),
    makeUsage(16 * MINUTE, { input: 7_777 }),
    makeUsage(-5_000, { input: 3 }),
    makeUsage(30_000, { provider: "gemini", output: 8 }),
  ]);
  assert.deepEqual(
    rows.map(({ provider, perMinute, change, total, input, output, cacheRead }) => {
      return [provider, perMinute, change, total, input, output, cacheRead];
    }),
    [
      ["chatgpt", 0, 0, 0, 0, 0, 0],
      ["claude", 125, 85, 1_165, 1_100, 65, 9_000],
      ["gemini", 8, 8, 8, 0, 8, 0],
    ],
  );
  assert.deepEqual(
    rows.map(({ state }) => state),
    ["missing", "ready", "ready"],
    "a response from another app is enough to be ready",
  );
});

test("counts cache reads only when asked to", () => {
  const usages = [makeUsage(1_000, { input: 1, output: 2, cacheRead: 500 })];
  assert.equal(snapshot(usages).rows[1]?.total, 3);
  const { rows, includesCacheReads } = snapshot(usages, { includeCacheReads: true });
  assert.deepEqual([rows[1]?.total, rows[1]?.perMinute, includesCacheReads], [503, 503, true]);
});

test("ends every range now, with points in order", () => {
  for (const now of [NOW, startOfDay(NOW), startOfDay(NOW) + 1, startOfDay(NOW) + 30 * MINUTE, NOW - 7_300]) {
    for (const range of RANGES) {
      const { start, end, times, rows, periods } = snapshot([], { range, now });
      assert.ok(times.every((time, index) => index === 0 || time > (times[index - 1] ?? 0)), `${range} in order`);
      assert.ok(start < end && end >= now);
      assert.ok(rows.every(({ points }) => points.length === times.length));
      if (range !== "week") {
        assert.equal(times.at(-1), now);
        assert.ok((times[0] ?? Infinity) <= start, "the line starts at the left edge");
      }
      assert.ok((periods[0]?.start ?? Infinity) <= start && (periods.at(-1)?.start ?? Infinity) <= now);
    }
  }
  assert.equal(snapshot([], { range: "week" }).times.length, 7);
});

test("agrees with adding up every response for every point", () => {
  const random = createRandom(7);
  const usages = Array.from({ length: 3_000 }, () => {
    const ago = random() ** 3 * 8 * DAY - MINUTE;
    const provider = PROVIDERS[Math.floor(random() * 3)] ?? "claude";
    const count = () => Math.floor(random() * 10_000);
    return makeUsage(ago, { provider, input: count(), output: count(), cacheRead: count() });
  });
  for (const range of RANGES) {
    for (const includeCacheReads of [false, true]) {
      const { rows, times, window, start, periods } = snapshot(usages, { range, includeCacheReads });
      for (const [column, row] of rows.entries()) {
        const own = usages.filter(({ provider, at }) => provider === row.provider && at <= NOW);
        const sum = (from: number, to: number) =>
          own
            .filter(({ at }) => at > from && at <= to)
            .reduce((total, usage) => {
              return total + usage.input + usage.output + (includeCacheReads ? usage.cacheRead : 0);
            }, 0);
        assert.equal(row.total, sum(start - 1, NOW), `${range} total`);
        assert.equal(row.perMinute, sum(NOW - MINUTE, NOW));
        assert.equal(row.change, sum(NOW - MINUTE, NOW) - sum(NOW - 2 * MINUTE, NOW - MINUTE));
        const expected = times.map((time) =>
          range === "week" ? sum(time - 1, startOfDay(time, 1) - 1) : sum(time - window, time),
        );
        assert.deepEqual(row.points, expected, `${range} points`);
        const inPeriods = periods.map(({ tokens }) => tokens[column] ?? 0);
        assert.deepEqual(
          inPeriods,
          periods.map((period, index) =>
            sum(Math.max(period.start, start) - 1, Math.min((periods[index + 1]?.start ?? Infinity) - 1, NOW)),
          ),
          `${range} periods`,
        );
        assert.equal(
          inPeriods.reduce((total, value) => total + value, 0),
          row.total,
          "the periods add up to the total",
        );
      }
    }
  }
});

test("keeps the largest counts of a response and forgets old ones", () => {
  const store = new UsageStore();
  const usage = makeUsage(5_000, { input: 5, output: 1 });
  assert.equal(store.add(usage, "a"), true);
  assert.equal(store.add({ ...usage, at: NOW - 1_000, output: 9 }, "a"), false);
  assert.equal(store.add({ ...usage, at: NOW - 9_000, output: 3 }, "b"), false);
  assert.deepEqual([...store.values()], [{ ...usage, at: NOW - 9_000, output: 9 }]);
  assert.equal(usage.output, 1, "the caller's object stays as it was");
  store.prune(NOW - 9_000);
  assert.equal(store.size, 1);
  store.prune(NOW - 8_999);
  assert.equal(store.size, 0);
});
