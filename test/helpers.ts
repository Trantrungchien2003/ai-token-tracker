import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after } from "node:test";

/** A folder that is removed when the test file ends. */
export function makeTempFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "token-meter-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}

/** The same "random" numbers on every run, from 0 up to 1. */
export function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

type ProtoValue = number | string | Uint8Array | ProtoValue[] | { [field: number]: ProtoValue };

/** Encodes a protobuf message from its field numbers, for test data. */
export function encodeMessage(fields: { [field: number]: ProtoValue }): Buffer {
  const parts: Buffer[] = [];
  const encodeNumber = (value: number) => {
    const bytes: number[] = [];
    let rest = value;
    do {
      const byte = rest % 128;
      rest = Math.floor(rest / 128);
      bytes.push(rest > 0 ? byte + 128 : byte);
    } while (rest > 0);
    return Buffer.from(bytes);
  };
  const add = (field: number, value: ProtoValue) => {
    if (Array.isArray(value)) {
      for (const item of value) add(field, item);
    } else if (typeof value === "number") {
      if (value !== 0) parts.push(encodeNumber(field * 8), encodeNumber(value));
    } else {
      const bytes =
        typeof value === "string" ? Buffer.from(value) : value instanceof Uint8Array ? value : encodeMessage(value);
      parts.push(encodeNumber(field * 8 + 2), encodeNumber(bytes.length), Buffer.from(bytes));
    }
  };
  for (const [field, value] of Object.entries(fields)) add(Number(field), value);
  return Buffer.concat(parts);
}
