import { posix, win32 } from "node:path";

import { asObject, toTime } from "../sources/line-log.ts";
import type { Answer } from "./limit-watcher.ts";
import { createLimit, HOUR_MINUTES, WEEK_MINUTES, type Limit } from "./limit.ts";
import { askPrograms, getPathFolders, runProgram, type Computer } from "./program.ts";

/** Where the npm package keeps its program, next to the command that npm makes for it. */
const NPM_PROGRAM = ["node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe"];

/**
 * The way the Agent SDK talks to Claude Code: one JSON object per line. Without the settings and servers of
 * the user, so that asking runs none of their hooks and starts none of their tools.
 */
const ARGS = [
  "--print",
  ...["--input-format", "stream-json", "--output-format", "stream-json", "--verbose"],
  ...["--setting-sources", "", "--strict-mcp-config", "--no-session-persistence"],
];

const USAGE_ID = "usage";
const REQUESTS = [
  { type: "control_request", request_id: "start", request: { subtype: "initialize" } },
  { type: "control_request", request_id: USAGE_ID, request: { subtype: "get_usage", skip_behaviors: true } },
];

/** Asking is not use: it is not reported, and must not start an update. */
const ENV = { DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", DISABLE_AUTOUPDATER: "1" };

/** Where Claude Code can be: in its extension, or installed for the command line. */
export function getClaudePlaces(computer: Computer, extensionFolder: string | undefined): string[] {
  const { platform, env, home } = computer;
  const isWindows = platform === "win32";
  const { join } = isWindows ? win32 : posix;
  const name = isWindows ? "claude.exe" : "claude";
  const folders = [join(home, ".local", "bin"), ...getPathFolders(computer)];
  if (isWindows && env.APPDATA) folders.push(join(env.APPDATA, "npm"));
  if (!isWindows) folders.push("/usr/local/bin", "/opt/homebrew/bin");
  return [
    ...(extensionFolder ? [join(extensionFolder, "resources", "native-binary", name)] : []),
    // On Windows npm only makes scripts for the shell, and those need one.
    ...folders.flatMap((folder) => [join(folder, name), ...(isWindows ? [join(folder, ...NPM_PROGRAM)] : [])]),
  ];
}

/**
 * Asks Claude Code how much of the plan is left. It asks Anthropic with the login it has, sends no message
 * to a model and so uses no tokens.
 */
export function askClaude(places: string[], folder: string, signal?: AbortSignal): Promise<Answer> {
  const input = REQUESTS.map((request) => `${JSON.stringify(request)}\n`).join("");
  const isComplete = (output: string) => findAnswer(output) !== undefined;
  return askPrograms(places, async (program) => {
    const { code, output, error } = await runProgram(program, ARGS, { folder, env: ENV, input, isComplete, signal });
    const answer = findAnswer(output);
    if (answer) return readClaudeAnswer(answer);
    const problem = /unknown option/i.test(error) ? "outdated" : "failed";
    return { limits: [], problem, detail: error || `mã thoát ${code}` };
  });
}

/** The answer to the question about the plan, once its whole line has arrived. */
function findAnswer(output: string): Record<string, unknown> | undefined {
  for (const line of output.split("\n").slice(0, -1)) {
    if (!line.includes(`"${USAGE_ID}"`)) continue;
    const { type, response } = asObject(parse(line)) ?? {};
    const answer = asObject(response);
    if (type === "control_response" && answer?.request_id === USAGE_ID) return answer;
  }
  return undefined;
}

export function readClaudeAnswer({ subtype, response, error }: Record<string, unknown>): Answer {
  // An older version does not know the question.
  if (subtype !== "success") return { limits: [], problem: "outdated", detail: String(error ?? subtype) };
  const { rate_limits_available, rate_limits } = asObject(response) ?? {};
  // Signed out, or signed in with an API key.
  if (rate_limits_available === false) return { limits: [], problem: "noPlan" };
  const windows = asObject(rate_limits);
  if (!windows) return { limits: [], problem: "failed", detail: "Claude Code chưa lấy được hạn mức" };

  const limits: Limit[] = [];
  const add = (value: unknown, minutes: number, scope?: string) => {
    const { utilization, utilization_precise, resets_at } = asObject(value) ?? {};
    const limit = createLimit(minutes, utilization_precise ?? utilization, toTime(resets_at), scope);
    // A model can be there twice, once in the list of models and once under a name of its own.
    if (limit && !limits.some((known) => known.scope === scope && known.minutes === minutes)) limits.push(limit);
  };
  add(windows.five_hour, 5 * HOUR_MINUTES);
  add(windows.seven_day, WEEK_MINUTES);
  for (const model of Array.isArray(windows.model_scoped) ? windows.model_scoped : []) {
    add(model, WEEK_MINUTES, `Claude ${String(asObject(model)?.display_name)}`);
  }
  add(windows.seven_day_opus, WEEK_MINUTES, "Claude Opus");
  add(windows.seven_day_sonnet, WEEK_MINUTES, "Claude Sonnet");
  if (limits.length === 0) return { limits, problem: "failed", detail: "câu trả lời không có phần trăm nào" };
  return { limits };
}

function parse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
