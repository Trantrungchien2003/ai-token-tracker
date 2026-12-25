import { posix, win32 } from "node:path";

import { asObject, toTime } from "../sources/line-log.ts";
import type { Answer } from "./limit-watcher.ts";
import { createLimit, DAY_MINUTES, HOUR_MINUTES, WEEK_MINUTES, type LimitProblem } from "./limit.ts";
import { askPrograms, getPathFolders, isScript, runProgram, type Computer } from "./program.ts";

const NAMED_WINDOWS: Record<string, number> = { daily: DAY_MINUTES, weekly: WEEK_MINUTES, monthly: 30 * DAY_MINUTES };
const UNITS: Record<string, number> = { m: 1, h: HOUR_MINUTES, d: DAY_MINUTES };

/** What `agy` says when it cannot answer. The first that matches counts: a list of commands has "Log in" too. */
const PROBLEMS: [pattern: RegExp, problem: LimitProblem][] = [
  [/unknown (sub)?command|available commands|^\s*usage:/im, "outdated"],
  [/api key/i, "noPlan"],
  [/sign(ed)?[ -]in|log(ged)?[ -]in|unauthenticated/i, "signedOut"],
];

/** Where the Antigravity command line can be. */
export function getAntigravityPlaces(computer: Computer): string[] {
  const { platform, env, home } = computer;
  const isWindows = platform === "win32";
  const { join } = isWindows ? win32 : posix;
  const folders = [join(home, ".local", "bin"), ...getPathFolders(computer)];
  if (isWindows && env.LOCALAPPDATA) folders.unshift(join(env.LOCALAPPDATA, "agy", "bin"));
  if (!isWindows) folders.push("/usr/local/bin", "/opt/homebrew/bin");
  return folders.map((folder) => join(folder, isWindows ? "agy.exe" : "agy"));
}

/** Asks the Antigravity command line how much of the plan is left. It sends no message to a model. */
export function askAntigravity(places: string[], folder: string, signal?: AbortSignal): Promise<Answer> {
  const ask = async (program: string): Promise<Answer> => {
    const { code, output, error } = await runProgram(program, ["usage", "--json"], { folder, signal });
    const answer = readAntigravityAnswer(output);
    if (answer) return answer;
    const text = `${error}\n${output}`;
    const [, problem = "failed"] = PROBLEMS.find(([pattern]) => pattern.test(text)) ?? [];
    return { limits: [], problem, detail: text.trim() || `mã thoát ${code}` };
  };
  // The editor has had a script of the same name, which opens a file called "usage".
  return askPrograms(places, ask, async (path) => !(await isScript(path)));
}

/** The limits in what `agy usage --json` printed, or undefined when it did not succeed. */
export function readAntigravityAnswer(output: string): Answer | undefined {
  const { status, command } = asObject(parse(output)) ?? {};
  if (status !== "SUCCESS") return undefined;
  const { groups } = asObject(asObject(command)?.data) ?? {};
  const limits = asObjects(groups).flatMap(({ name, buckets }) =>
    asObjects(buckets).flatMap(({ id, window, remaining_fraction, reset_time, disabled }) => {
      if (disabled === true || typeof remaining_fraction !== "number") return [];
      // Antigravity counts the models of other companies ("3p") apart from Gemini.
      const isOther = String(id).startsWith("3p");
      const scope = String(id).startsWith("gemini") ? undefined : isOther ? "Claude/GPT ở Antigravity" : String(name ?? id);
      return createLimit(getMinutes(window), 100 - remaining_fraction * 100, toTime(reset_time), scope) ?? [];
    }),
  );
  return limits.length > 0 ? { limits } : { limits, problem: "failed", detail: "câu trả lời không có phần trăm nào" };
}

/** The length of a window such as "5h" or "weekly", or 0 when it has another name. */
function getMinutes(window: unknown): number {
  const name = String(window);
  const [, count, unit = ""] = /^(\d+)([mhd])$/.exec(name) ?? [];
  return NAMED_WINDOWS[name] ?? Number(count ?? 0) * (UNITS[unit] ?? 0);
}

function asObjects(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map((item) => asObject(item) ?? {}) : [];
}

function parse(output: string): unknown {
  try {
    // A notice, for example about an update, may stand before the answer.
    return JSON.parse(output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1));
  } catch {
    return undefined;
  }
}
