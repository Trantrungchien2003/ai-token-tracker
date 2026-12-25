import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { isEmpty, type Provider, type Usage } from "../usage/usage.ts";
import type { LogFile, LogSource } from "./log-source.ts";
import { Message } from "./protobuf.ts";
import { readWalVersion, SqliteFile, type Value } from "./sqlite-file.ts";

/**
 * Antigravity 2, its IDE and its command line keep each conversation in a SQLite database of its own,
 * `conversations/<id>.db` in a folder of `~/.gemini` whose name starts with "antigravity". Every model call
 * adds a row to its table `gen_metadata`. Antigravity 1 wrote encrypted `.pb` files, which only the app can
 * read.
 */
export const antigravitySource: LogSource = {
  provider: "gemini",
  app: "Antigravity",
  async folders() {
    const root = join(homedir(), ".gemini");
    const names = await readdir(root).catch(() => []);
    // The backup is a copy the app made when its format changed.
    return names
      .filter((name) => name.startsWith("antigravity") && !name.includes("backup"))
      .map((name) => join(root, name, "conversations"));
  },
  isLog: (name) => name.endsWith(".db"),
  isLocked: (name) => name.endsWith(".pb"),
  companions: ["-wal"],
  open: (path) => new AntigravityLog(path),
  async describe(newestLog) {
    const folders = (await readdir(join(homedir(), ".gemini")).catch(() => [])).join(", ");
    const lines = [`Trong thư mục .gemini: ${folders || "không có gì"}`];
    return newestLog === undefined ? lines : [...lines, ...(await describeDatabase(newestLog))];
  },
};

interface Call {
  rowId: number;
  key: string;
  usage: Usage | undefined;
}

export class AntigravityLog implements LogFile {
  private readonly path: string;
  private readonly conversationId: string;
  private version: string | undefined;
  private lastCall: Call | undefined;
  private readonly knownKeys = new Set<string>();

  constructor(path: string) {
    this.path = path;
    this.conversationId = basename(path, ".db");
  }

  async read(): Promise<Usage[]> {
    const { size, mtimeMs } = await stat(this.path);
    // Windows can report an old time for a file that is still open, so the log beside it counts too.
    const version = `${size}:${mtimeMs}:${await readWalVersion(this.path)}`;
    if (version === this.version) return [];
    const isFirstRead = this.version === undefined;

    let calls = await this.readCalls(this.lastCall?.rowId ?? 0, mtimeMs);
    if (this.lastCall && calls[0]?.key !== this.lastCall.key) {
      // Going back in a conversation removes its last calls, and new ones take their numbers.
      calls = await this.readCalls(0, mtimeMs);
    }
    this.version = version;
    this.lastCall = calls.at(-1);

    const now = Date.now();
    return calls.flatMap(({ key, usage }) => {
      if (!usage || this.knownKeys.has(key)) return [];
      this.knownKeys.add(key);
      // The row says when the call began, but one that appears while the meter is watching has just ended.
      return [isFirstRead ? usage : { ...usage, at: now }];
    });
  }

  private async readCalls(fromRowId: number, fallbackTime: number): Promise<Call[]> {
    const database = await SqliteFile.open(this.path);
    try {
      const table = await database.findTable("gen_metadata");
      if (!table) return [];
      const dataColumn = table.columns.indexOf("data");
      const calls: Call[] = [];
      for await (const { rowId, values } of database.rows(table, fromRowId)) {
        calls.push(await this.readCall(database, rowId, values[dataColumn], fallbackTime));
      }
      return calls;
    } finally {
      await database.close();
    }
  }

  /**
   * The fields, from the descriptors in Antigravity's language server:
   * CortexStepGeneratorMetadata: chat_model 1, step_indices 2.
   * ChatModelMetadata: usage 4, chat_start_metadata 9 (created_at 4), response_model 19, attributes 20,
   * model_display_name 21.
   * ModelUsageStats: input 2 (without the cache), output 3, cache_write 4, cache_read 5, thinking 9,
   * response 10, response_id 11.
   */
  private async readCall(
    database: SqliteFile,
    rowId: number,
    data: Value | undefined,
    fallbackTime: number,
  ): Promise<Call> {
    const root = Buffer.isBuffer(data) ? Message.from(data) : undefined;
    const chat = root?.message(1);
    const tokens = chat?.message(4);
    const key = `antigravity:${this.conversationId}:${rowId}:${tokens?.text(11) ?? ""}`;
    if (!root || !chat || !tokens) return { rowId, key, usage: undefined };
    const usage: Usage = { key, provider: getProvider(chat), at: 0, ...readTokens(tokens) };
    // A call that failed before the model answered.
    if (isEmpty(usage)) return { rowId, key, usage: undefined };
    usage.at =
      readTime(chat.message(9)?.message(4)) || (await readStepTime(database, root.numbers(2)[0])) || fallbackTime;
    return { rowId, key, usage };
  }
}

function readTokens(tokens: Message): Pick<Usage, "input" | "output" | "cacheRead"> {
  return {
    input: tokens.number(2) + tokens.number(4),
    // Some calls only have the parts of the output, not their sum.
    output: Math.max(tokens.number(3), tokens.number(9) + tokens.number(10)),
    cacheRead: tokens.number(5),
  };
}

/** Ids Antigravity writes for the Claude models it offers when it writes no name. */
const CLAUDE_MODEL_IDS = new Set(["MODEL_PLACEHOLDER_M26", "MODEL_PLACEHOLDER_M35"]);

/** Everything a call says about its model: the model's own name, its id and the name in the app. */
function getModelNames(chat: Message): string[] {
  const id = chat.messages(20).find((attribute) => attribute.text(1) === "model_enum")?.text(2) ?? "";
  return [chat.text(19), id, chat.text(21)].filter((name) => name !== "");
}

/** Antigravity also offers models of other companies; their tokens belong to those assistants. */
function getProvider(chat: Message): Provider {
  const names = getModelNames(chat);
  if (names.some((name) => /claude/i.test(name) || CLAUDE_MODEL_IDS.has(name))) return "claude";
  return names.some((name) => /(^|[^a-z])gpt/i.test(name)) ? "chatgpt" : "gemini";
}

/** A google.protobuf.Timestamp in ms, or 0. */
function readTime(timestamp: Message | undefined): number {
  return timestamp ? timestamp.number(1) * 1000 + Math.floor(timestamp.number(2) / 1e6) : 0;
}

/** When a step of the conversation began, or 0. */
async function readStepTime(database: SqliteFile, index: number | undefined): Promise<number> {
  const table = index === undefined ? undefined : await database.findTable("steps");
  if (index === undefined || !table) return 0;
  const metadataColumn = table.columns.indexOf("metadata");
  for await (const { rowId, values } of database.rows(table, index)) {
    const metadata = values[metadataColumn];
    return rowId === index && Buffer.isBuffer(metadata) ? readTime(Message.from(metadata)?.message(1)) : 0;
  }
  return 0;
}

/** The tables of a conversation and which fields its model calls have, but none of their texts. */
async function describeDatabase(path: string): Promise<string[]> {
  const database = await SqliteFile.open(path);
  try {
    const tables = await database.readTables();
    const lines = [`Bảng trong file mới nhất: ${tables.map(({ name }) => name).join(", ")}`];
    const table = tables.find(({ name }) => name === "gen_metadata");
    if (!table) return lines;
    const dataColumn = table.columns.indexOf("data");
    const models = new Set<string>();
    let calls = 0;
    let callsWithTokens = 0;
    let fields = "";
    for await (const { values } of database.rows(table, 0)) {
      calls++;
      const data = values[dataColumn];
      const root = Buffer.isBuffer(data) ? Message.from(data) : undefined;
      const chat = root?.message(1);
      const tokens = chat?.message(4);
      if (tokens && !isEmpty(readTokens(tokens))) callsWithTokens++;
      if (chat) models.add(getModelNames(chat).join(" / "));
      const parts: [name: string, message: Message | undefined][] = [
        ["gốc", root],
        ["1", chat],
        ["1.4", tokens],
        ["1.9", chat?.message(9)],
      ];
      fields = parts.map(([name, part]) => `${name}(${part?.fieldNumbers().join(" ") ?? "không có"})`).join(" ");
    }
    lines.push(
      `gen_metadata (${table.columns.join(", ")}): ${calls} lượt gọi, ${callsWithTokens} lượt có số token`,
      `Trường của lượt cuối: ${fields}`,
      `Model: ${[...models].join("; ")}`,
    );
    return lines;
  } finally {
    await database.close();
  }
}
