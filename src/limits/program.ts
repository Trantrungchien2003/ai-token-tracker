import { spawn } from "node:child_process";
import { open, stat } from "node:fs/promises";
import { posix, win32 } from "node:path";

import type { Answer } from "./limit-watcher.ts";

/** Starting a program can take long while an antivirus looks at it. */
const TIME_LIMIT_MS = 25_000;

/** How long the last output may take to arrive after a program ended. */
const LAST_OUTPUT_MS = 500;

const MAX_OUTPUT_LENGTH = 1024 * 1024;

/**
 * Variables of the editor that change how other programs run, of a Claude Code session around the editor,
 * and keys that Claude Code would use in place of the plan.
 */
const FOREIGN_VARIABLES =
  /^(ELECTRON_.*|VSCODE_.*|NODE_OPTIONS|CLAUDECODE|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|SESSION.*)|ANTHROPIC_(API_KEY|AUTH_TOKEN))$/i;

/** Holds stand-ins for apps. The one called "claude" opens the desktop app, not Claude Code. */
const APP_ALIASES = /\\Microsoft\\WindowsApps\\?$/i;

/** What the places of programs depend on. */
export interface Computer {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  home: string;
}

export interface RunOptions {
  /** The folder it runs in. */
  folder: string;
  env?: NodeJS.ProcessEnv;
  /** What to write to the program at the start. */
  input?: string;
  /** Whether the output has everything, so that the program can end. Without it the input ends at once. */
  isComplete?: (output: string) => boolean;
  timeLimit?: number;
  signal?: AbortSignal;
}

export interface RunResult {
  /** The exit code, or undefined when the program did not start or did not end by itself. */
  code: number | undefined;
  output: string;
  /** What it wrote to stderr, or why it did not start or end. */
  error: string;
}

/** Runs a program without a window and without a shell. */
export function runProgram(path: string, args: string[], options: RunOptions): Promise<RunResult> {
  const { folder, env = {}, input = "", isComplete, timeLimit = TIME_LIMIT_MS, signal } = options;
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let output = "";
    let error = "";
    const child = spawn(path, args, {
      cwd: folder,
      env: { ...withoutForeignVariables(process.env), ...env },
      windowsHide: true,
      timeout: timeLimit,
      killSignal: "SIGKILL",
      signal,
    });
    const finish = (code: number | null, killSignal: NodeJS.Signals | null) => {
      child.stdout.destroy();
      child.stderr.destroy();
      const stopped = killSignal ? `bị dừng sau ${((Date.now() - startedAt) / 1000).toFixed(1)} giây\n` : "";
      resolve({ code: code ?? undefined, output, error: stopped + error });
    };
    child.on("error", ({ message }) => {
      error = message;
      finish(null, null);
    });
    child.on("close", finish);
    // Something the program started can keep the output open after it ended.
    child.on("exit", (code, killSignal) => setTimeout(() => finish(code, killSignal), LAST_OUTPUT_MS));
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (output.length > MAX_OUTPUT_LENGTH) child.kill("SIGKILL");
      else if (isComplete?.(output)) child.stdin.end();
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      if (error.length < MAX_OUTPUT_LENGTH) error += text;
    });
    // A program that ended does not read any more.
    child.stdin.on("error", () => {});
    if (isComplete) child.stdin.write(input);
    else child.stdin.end(input);
  });
}

function withoutForeignVariables(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !FOREIGN_VARIABLES.test(name)));
}

/** The folders where the shell looks for programs. Relative ones would depend on the open project. */
export function getPathFolders({ platform, env }: Computer): string[] {
  const { delimiter, isAbsolute } = platform === "win32" ? win32 : posix;
  const [, value = ""] = Object.entries(env).find(([name]) => name.toUpperCase() === "PATH") ?? [];
  return value
    .split(delimiter)
    .map((folder) => folder.replace(/^"(.*)"$/, "$1"))
    .filter((folder) => isAbsolute(folder) && !APP_ALIASES.test(folder));
}

/** Asks the programs at these places one after the other, until one is new enough to know the answer. */
export async function askPrograms(
  places: readonly string[],
  ask: (program: string) => Promise<Answer>,
  isWanted: (path: string) => Promise<boolean> = async () => true,
): Promise<Answer> {
  const detail = [`đã tìm ${places.length} chỗ, như`, ...places].join("\n");
  let answer: Answer = { limits: [], problem: "noProgram", detail };
  for (const program of new Set(places)) {
    if (!(await isFile(program)) || !(await isWanted(program))) continue;
    answer = { program, ...(await ask(program)) };
    if (answer.problem !== "outdated") break;
  }
  return answer;
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/** Whether a file is a script instead of a native program. */
export async function isScript(path: string): Promise<boolean> {
  const file = await open(path, "r");
  try {
    const { buffer } = await file.read(Buffer.alloc(2), 0, 2, 0);
    return buffer.toString("latin1") === "#!";
  } finally {
    await file.close();
  }
}
