import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { LineLog, parseObject, type LineParser } from "../src/sources/line-log.ts";
import type { Usage } from "../src/usage/usage.ts";
import { makeTempFolder } from "./helpers.ts";

const folder = makeTempFolder();

/** Uses the length of the text on a line as its token count, to see that no byte is lost. */
class EchoParser implements LineParser {
  parse(line: Buffer): Usage | undefined {
    const record = parseObject(line);
    if (typeof record?.text !== "string") return undefined;
    return { key: record.text.slice(0, 20), provider: "claude", at: 1, input: record.text.length, output: 0, cacheRead: 0 };
  }
}

const toLine = (text: string) => `${JSON.stringify({ text })}\n`;
const openLog = (path: string) => new LineLog(path, () => new EchoParser());
const readLengths = async (log: LineLog) => (await log.read()).map(({ input }) => input);

test("reads only what was added since the last time", async () => {
  const path = join(folder, "growing.jsonl");
  writeFileSync(path, toLine("một") + toLine("hai!"));
  const log = openLog(path);
  assert.deepEqual(await readLengths(log), [3, 4]);
  assert.deepEqual(await readLengths(log), []);
  appendFileSync(path, toLine("thứ ba"));
  assert.deepEqual(await readLengths(log), [6]);
});

test("waits for the end of a line that is still being written", async () => {
  const path = join(folder, "partial.jsonl");
  const line = Buffer.from(toLine("đang viết dở"));
  // Cut in the middle of a letter that takes several bytes.
  const cut = line.indexOf(Buffer.from("ế")) + 1;
  writeFileSync(path, line.subarray(0, cut));
  const log = openLog(path);
  assert.deepEqual(await readLengths(log), []);
  assert.deepEqual(await readLengths(log), []);
  appendFileSync(path, line.subarray(cut));
  assert.deepEqual(await readLengths(log), [12]);
});

test("reads lines that are longer than the parts the file is read in", async () => {
  const path = join(folder, "long.jsonl");
  const lengths = [10, 16_360, 16_384, 1024 * 1024 - 13, 3_500_000, 5, 1024 * 1024, 2 * 1024 * 1024 + 1, 1];
  writeFileSync(path, lengths.map((length) => toLine("x".repeat(length))).join(""));
  const log = openLog(path);
  assert.deepEqual(await readLengths(log), lengths);
  appendFileSync(path, lengths.map((length) => toLine("y".repeat(length))).join(""));
  assert.deepEqual(await readLengths(log), lengths);
});

test("starts again when the file was replaced by a shorter one", async () => {
  const path = join(folder, "replaced.jsonl");
  writeFileSync(path, toLine("nội dung cũ dài hơn"));
  const log = openLog(path);
  assert.equal((await log.read()).length, 1);
  writeFileSync(path, toLine("mới"));
  assert.deepEqual(await readLengths(log), [3]);
});

test("skips damaged and foreign lines", async () => {
  const path = join(folder, "damaged.jsonl");
  writeFileSync(path, `{"text": "cut\n\n[1,2]\nnull\n\u0000\u0000\u0000\n${toLine("tốt")}`);
  assert.deepEqual(await readLengths(openLog(path)), [3]);
});

test("reports a file that is gone, and works again when it is back", async () => {
  const path = join(folder, "gone.jsonl");
  const log = openLog(path);
  await assert.rejects(log.read(), { code: "ENOENT" });
  writeFileSync(path, toLine("có lại"));
  assert.deepEqual(await readLengths(log), [6]);
});
