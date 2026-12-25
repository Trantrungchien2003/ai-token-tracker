import { open } from "node:fs/promises";

import type { Usage } from "../usage/usage.ts";
import type { LogFile } from "./log-source.ts";

/** Most reads find nothing or a few lines; only the first one of an old log needs large parts. */
const SMALL_CHUNK_BYTES = 16 * 1024;
const LARGE_CHUNK_BYTES = 1024 * 1024;
const NEWLINE = 0x0a;

/** Turns the lines of one log into usage. It may remember earlier lines. */
export interface LineParser {
  parse(line: Buffer): Usage | undefined;
}

/**
 * A log with one JSON object per line that only grows. Every call opens the file and reads from where the
 * last one stopped, without asking whether the file changed: Windows can report an old size and time for a
 * file that another program still has open.
 */
export class LineLog implements LogFile {
  private readonly path: string;
  private readonly createParser: () => LineParser;
  private parser: LineParser;
  /** Where the first line that was not read yet starts. */
  private offset = 0;

  constructor(path: string, createParser: () => LineParser) {
    this.path = path;
    this.createParser = createParser;
    this.parser = createParser();
  }

  async read(): Promise<Usage[]> {
    const found: Usage[] = [];
    const file = await open(this.path, "r");
    try {
      const { size } = await file.stat();
      if (size < this.offset) {
        // Written again from the start.
        this.offset = 0;
        this.parser = this.createParser();
      }
      let position = this.offset;
      // The start of a line whose end was not read yet.
      let pending: Buffer[] = [];
      let chunkBytes = SMALL_CHUNK_BYTES;
      for (;;) {
        const { bytesRead, buffer } = await file.read(Buffer.allocUnsafe(chunkBytes), 0, chunkBytes, position);
        if (bytesRead === 0) break;
        chunkBytes = bytesRead < chunkBytes ? SMALL_CHUNK_BYTES : LARGE_CHUNK_BYTES;
        const chunk = buffer.subarray(0, bytesRead);
        let lineStart = 0;
        for (let end = chunk.indexOf(NEWLINE); end !== -1; end = chunk.indexOf(NEWLINE, lineStart)) {
          const rest = chunk.subarray(lineStart, end);
          const line = pending.length > 0 ? Buffer.concat([...pending, rest]) : rest;
          pending = [];
          lineStart = end + 1;
          this.offset = position + lineStart;
          const usage = this.parser.parse(line);
          if (usage) found.push(usage);
        }
        if (lineStart < bytesRead) pending.push(chunk.subarray(lineStart));
        position += bytesRead;
      }
    } finally {
      await file.close();
    }
    return found;
  }
}

/** The object on a line, or undefined when the line is damaged. */
export function parseObject(line: Buffer): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(line.toString("utf8")));
  } catch {
    return undefined;
  }
}

export function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** An ISO time as ms, or NaN. */
export function toTime(value: unknown): number {
  return typeof value === "string" ? Date.parse(value) : NaN;
}
