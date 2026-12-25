import { homedir } from "node:os";
import { join } from "node:path";

import type { CodexLimits } from "../limits/codex-limits.ts";
import { isEmpty, toCount, type Usage } from "../usage/usage.ts";
import { asObject, LineLog, parseObject, toTime, type LineParser } from "./line-log.ts";
import type { LogSource } from "./log-source.ts";

/**
 * Codex, both the command line and the ChatGPT extension, writes one rollout file per session to
 * `~/.codex/sessions/<year>/<month>/<day>/`. After every response it adds a `token_count` event, and newer
 * versions a `token_usage_record` before it. Both hold the usage of that response and the running total of
 * the session. The event also says how much of the plan is used, which goes to `limits`.
 */
export function createCodexSource(limits: CodexLimits): LogSource {
  return {
    provider: "chatgpt",
    app: "Codex",
    async folders() {
      const root = process.env.CODEX_HOME || join(homedir(), ".codex");
      return [join(root, "sessions"), join(root, "archived_sessions")];
    },
    isLog: (name) => name.startsWith("rollout-") && name.endsWith(".jsonl"),
    open: (path) => new LineLog(path, () => new CodexParser(limits)),
  };
}

/** Codex writes a copied history at once, so a longer pause than this means the new session has begun. */
const COPY_PAUSE_MS = 1500;

interface Response {
  id: string | undefined;
  tokens: Record<string, unknown>;
  /** The running total after the response. */
  total: Record<string, unknown>;
}

export class CodexParser implements LineParser {
  private readonly limits: CodexLimits;
  /** The running total of the last response: the same total again is the same response logged twice. */
  private lastTotal: string | undefined;
  private hasRecords = false;
  /** Inside the history of the parent session, which a session forked by an older version starts with. */
  private isCopying = false;
  private previousAt = NaN;

  constructor(limits: CodexLimits) {
    this.limits = limits;
  }

  parse(line: Buffer): Usage | undefined {
    const mayHaveUsage = line.includes('"token_count"') || line.includes('"token_usage_record"');
    if (!mayHaveUsage && !this.isCopying && !line.includes('"forked_from_id"')) return undefined;
    const record = parseObject(line);
    const payload = asObject(record?.payload);
    if (!record || !payload) return undefined;
    const at = toTime(record.timestamp);

    if (record.type === "session_meta" && !this.isCopying) {
      // Newer versions name the place in the parent's file instead of copying it.
      this.isCopying = typeof payload.forked_from_id === "string" && !asObject(payload.history_base);
      this.previousAt = at;
      return undefined;
    }
    if (this.isCopying) {
      if (at - this.previousAt > COPY_PAUSE_MS) this.isCopying = false;
      this.previousAt = at;
    }
    // A copied line has the time of the copy, not the time when its limits were read.
    if (payload.type === "token_count" && !this.isCopying) this.limits.add(payload.rate_limits, at);

    const response = this.readResponse(record.type, payload);
    if (!response || Number.isNaN(at)) return undefined;
    const { id, tokens, total } = response;
    const totalKey = [total.input_tokens, total.cached_input_tokens, total.output_tokens].map(toCount).join("-");
    if (totalKey === this.lastTotal) return undefined;
    this.lastTotal = totalKey;
    if (this.isCopying) return undefined;

    const cacheRead = Math.min(toCount(tokens.cached_input_tokens), toCount(tokens.input_tokens));
    const usage: Usage = {
      // Never with the session, so that a response that is in two files still counts once.
      key: `codex:${id ?? `${at}:${totalKey}`}`,
      provider: "chatgpt",
      at,
      input: toCount(tokens.input_tokens) - cacheRead,
      output: toCount(tokens.output_tokens),
      cacheRead,
    };
    return isEmpty(usage) ? undefined : usage;
  }

  private readResponse(type: unknown, payload: Record<string, unknown>): Response | undefined {
    if (type === "token_usage_record") {
      const tokens = asObject(payload.usage);
      const total = asObject(payload.thread_token_usage);
      if (!tokens || !total) return undefined;
      this.hasRecords = true;
      return { id: typeof payload.response_id === "string" ? payload.response_id : undefined, tokens, total };
    }
    if (type !== "event_msg" || payload.type !== "token_count" || this.hasRecords) return undefined;
    // An event without usage only reports the limits of the plan.
    const info = asObject(payload.info);
    const tokens = asObject(info?.last_token_usage);
    const total = asObject(info?.total_token_usage);
    return tokens && total && { id: undefined, tokens, total };
  }
}
