import { homedir } from "node:os";
import { join } from "node:path";

import { isEmpty, toCount, type Usage } from "../usage/usage.ts";
import { asObject, LineLog, parseObject, toTime, type LineParser } from "./line-log.ts";
import type { LogSource } from "./log-source.ts";

/**
 * Claude Code writes a transcript for every session, and one for every subagent, to
 * `~/.claude/projects/<project>/`. A response takes one line per content block, and every line repeats the
 * usage of the whole response, so lines with the same message and request id are one response.
 */
export const claudeSource: LogSource = {
  provider: "claude",
  app: "Claude Code",
  async folders() {
    const roots = [process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), join(homedir(), ".config", "claude")];
    return roots.map((root) => join(root, "projects"));
  },
  isLog: (name) => name.endsWith(".jsonl"),
  open: (path) => new LineLog(path, () => new ClaudeParser()),
};

export class ClaudeParser implements LineParser {
  parse(line: Buffer): Usage | undefined {
    // Most of a transcript is prompts and tool results, which are not worth decoding.
    if (!line.includes('"usage"')) return undefined;
    const record = parseObject(line);
    const message = asObject(record?.message);
    const tokens = asObject(message?.usage);
    if (record?.type !== "assistant" || !tokens || typeof message?.id !== "string") return undefined;
    const at = toTime(record.timestamp);
    if (Number.isNaN(at)) return undefined;
    const usage: Usage = {
      key: `claude:${message.id}:${String(record.requestId ?? "")}`,
      provider: "claude",
      at,
      input: toCount(tokens.input_tokens) + toCount(tokens.cache_creation_input_tokens),
      output: toCount(tokens.output_tokens),
      cacheRead: toCount(tokens.cache_read_input_tokens),
    };
    return isEmpty(usage) ? undefined : usage;
  }
}
