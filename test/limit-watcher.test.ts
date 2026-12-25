import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import {
  isDue,
  LimitWatcher,
  type Answer,
  type LimitPace,
  type LimitSource,
  type SavedAnswer,
} from "../src/limits/limit-watcher.ts";
import { makeTempFolder } from "./helpers.ts";

const PACE: LimitPace = { active: 50, idle: 300, search: 10, look: 5, giveUp: 400 };
const MINUTE = 60_000;
const NOW = 1_000 * MINUTE;
const GOOD: Answer = { limits: [{ minutes: 300, percentLeft: 60 }], program: "/bin/claude" };

const FOLDER = makeTempFolder();
const makeFolder = () => mkdtempSync(join(FOLDER, "window-"));

/** An assistant that answers with these one after the other, the last one again and again. */
function createSource(...answers: (Answer | Error)[]) {
  const source = {
    provider: "claude" as const,
    asked: 0,
    async ask(): Promise<Answer> {
      const answer = answers[Math.min(source.asked++, answers.length - 1)];
      await sleep(20);
      if (!answer || answer instanceof Error) throw answer;
      return answer;
    },
  } satisfies LimitSource & { asked: number };
  return source;
}

test("asks again only when the numbers can have changed", () => {
  const pace: LimitPace = { active: 5 * MINUTE, idle: 30 * MINUTE, search: MINUTE, look: 0, giveUp: 0 };
  const before = (minutes: number) => NOW - minutes * MINUTE;
  const answer = (askedAt: number, more: Partial<SavedAnswer> = {}): SavedAnswer => ({ limits: [], askedAt, readAt: askedAt, failures: 0, ...more });
  const cases: [name: string, saved: SavedAnswer | undefined, lastUsedAt: number, isWatched: boolean, isDue: boolean][] = [
    ["never asked", undefined, 0, true, true],
    ["never asked, nobody looks", undefined, before(1), false, false],
    ["the first question got no answer", answer(0), 0, true, true],
    ["the clock was set back", answer(NOW + MINUTE), 0, true, true],
    ["used since", answer(before(5)), before(1), false, true],
    ["used since, but asked just now", answer(before(4)), before(1), true, false],
    ["not used since", answer(before(29)), before(40), true, false],
    ["maybe used elsewhere", answer(before(30)), before(40), true, true],
    ["maybe used elsewhere, nobody looks", answer(before(300)), before(400), false, false],
    ["a window has ended", answer(before(6), { limits: [{ minutes: 300, percentLeft: 5, resetsAt: before(1) }] }), 0, false, true],
    ["a window had ended before", answer(before(6), { limits: [{ minutes: 300, percentLeft: 5, resetsAt: before(7) }] }), 0, true, false],
    ["the program is missing", answer(before(1), { problem: "noProgram", failures: 9 }), 0, true, true],
    ["failed once", answer(before(5), { problem: "failed", failures: 1 }), 0, true, true],
    ["failed twice", answer(before(9), { problem: "failed", failures: 2 }), before(1), true, false],
    ["signed out for long", answer(before(39), { problem: "signedOut", failures: 50 }), before(1), true, false],
    ["signed out for longer", answer(before(40), { problem: "signedOut", failures: 50 }), 0, true, true],
  ];
  for (const [name, saved, lastUsedAt, isWatched, expected] of cases) {
    assert.equal(isDue(saved, lastUsedAt, isWatched, NOW, pace), expected, name);
  }
});

test("windows share one answer", async () => {
  const folder = join(makeFolder(), "not", "there", "yet");
  const source = createSource(GOOD);
  let updates = 0;
  const windows = [0, 1, 2].map(() => new LimitWatcher([source], folder, () => updates++, PACE));
  const startedAt = Date.now();
  windows[0]?.check(new Map(), true);
  await sleep(10);
  for (let round = 0; round < 6; round++) {
    for (const window of windows) window.check(new Map(), true);
    await sleep(10);
  }
  assert.equal(source.asked, 1);
  assert.equal(updates, 3);
  for (const window of windows) {
    const answer = window.get("claude");
    assert.deepEqual(answer?.limits, GOOD.limits);
    assert.ok(answer.askedAt >= startedAt && answer.readAt === answer.askedAt && answer.startedAt === undefined);
  }
  // A new window knows the answer without asking, and used again it is asked again.
  const late = new LimitWatcher([source], folder, () => {}, PACE);
  late.check(new Map(), false);
  await sleep(20);
  assert.equal(late.get("claude")?.limits.length, 1);
  await sleep(PACE.active);
  late.check(new Map([["claude", Date.now()]]), false);
  await sleep(60);
  assert.equal(source.asked, 2);
});

test("a failure keeps the numbers that were read before, a lost login does not", async () => {
  const source = createSource(
    GOOD,
    new Error("spawn EPERM"),
    { limits: [], problem: "failed", detail: "\r\nHi an.nguyen@example.com,\r\n\r\nline 2\nline 3\nline 4" },
    { limits: [], problem: "signedOut", detail: "x".repeat(1_000) },
    GOOD,
  );
  const watcher = new LimitWatcher([source], makeFolder(), () => {}, PACE);
  const ask = async () => {
    await watcher.refresh();
    return watcher.get("claude");
  };
  const readAt = (await ask())?.readAt;
  const failed = await ask();
  assert.deepEqual(failed?.limits, GOOD.limits);
  assert.deepEqual([failed?.readAt, failed?.problem, failed?.failures, failed?.detail], [readAt, "failed", 1, "Error: spawn EPERM"]);
  assert.ok((failed?.askedAt ?? 0) > (readAt ?? 0));
  const again = await ask();
  assert.deepEqual([again?.limits.length, again?.failures, again?.detail], [1, 2, "Hi …@… / line 2 / line 3"]);
  const signedOut = await ask();
  assert.deepEqual([signedOut?.limits, signedOut?.readAt, signedOut?.failures, signedOut?.detail?.length], [[], undefined, 3, 300]);
  const good = await ask();
  assert.deepEqual([good?.limits.length, good?.problem, good?.failures, good?.detail], [1, undefined, 0, undefined]);
});

test("asks when another window gave up or left something unreadable", async () => {
  const folder = makeFolder();
  const path = join(folder, "limits-claude.json");
  const source = createSource(GOOD);
  const check = async () => {
    const watcher = new LimitWatcher([source], folder, () => {}, PACE);
    watcher.check(new Map(), true);
    await sleep(50);
    return watcher.get("claude")?.limits.length;
  };
  const waiting: SavedAnswer = { limits: [], askedAt: 0, failures: 0, startedAt: Date.now() };
  writeFileSync(path, JSON.stringify(waiting));
  assert.equal(await check(), 0);
  assert.equal(source.asked, 0);
  writeFileSync(path, JSON.stringify({ ...waiting, startedAt: Date.now() - PACE.giveUp }));
  assert.equal(await check(), 1);
  for (const text of ["", "{", "null", "[]", '{"askedAt":1}', '{"askedAt":1,"limits":[{}]}', '{"askedAt":"1","limits":[]}']) {
    writeFileSync(path, text);
    assert.equal(await check(), 1, text);
    assert.deepEqual((JSON.parse(readFileSync(path, "utf8")) as SavedAnswer).limits, GOOD.limits);
  }
  assert.equal(source.asked, 8);
});

test("works without a folder, and stops with the window", async () => {
  const file = join(makeFolder(), "file");
  writeFileSync(file, "");
  const source = createSource(GOOD);
  let updates = 0;
  const watcher = new LimitWatcher([source], join(file, "folder"), () => updates++, PACE);
  await watcher.refresh();
  assert.equal(watcher.get("claude")?.limits.length, 1);
  const round = watcher.refresh();
  watcher.dispose();
  await round;
  assert.equal(updates, 1);
});
