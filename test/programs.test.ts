import assert from "node:assert/strict";
import { chmodSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { askAntigravity, getAntigravityPlaces } from "../src/limits/antigravity-limits.ts";
import { askClaude, getClaudePlaces } from "../src/limits/claude-limits.ts";
import { getPathFolders, runProgram } from "../src/limits/program.ts";
import { makeTempFolder } from "./helpers.ts";

/** The programs that stand in for the real ones are scripts and links. */
const POSIX_ONLY = { skip: process.platform === "win32" };

const FOLDER = realpathSync(makeTempFolder());

/** Runs JavaScript as a program of its own. */
const run = (code: string, options: Partial<Parameters<typeof runProgram>[2]> = {}) =>
  runProgram(process.execPath, ["-e", code], { folder: FOLDER, ...options });

test("runs a program and returns what it wrote", async () => {
  const code = `process.stdout.write(process.cwd()); process.stderr.write("careful"); process.exitCode = 3`;
  assert.deepEqual(await run(code), { code: 3, output: FOLDER, error: "careful" });
});

test("a program does not see the variables of the editor", async () => {
  const foreign = { ELECTRON_NO_ASAR: "1", VSCODE_PID: "1", CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: "1", Anthropic_Api_Key: "1" };
  const kept = { CLAUDE_CODE_USE_BEDROCK: "1", TOKEN_METER_TEST: "đủ" };
  Object.assign(process.env, foreign, kept);
  try {
    const { output } = await run("console.log(JSON.stringify(process.env))", { env: { DISABLE_TELEMETRY: "1" } });
    const env = JSON.parse(output) as Record<string, string>;
    for (const name of Object.keys(foreign)) assert.equal(env[name], undefined, name);
    for (const [name, value] of Object.entries(kept)) assert.equal(env[name], value, name);
    assert.equal(env.DISABLE_TELEMETRY, "1");
  } finally {
    for (const name of Object.keys({ ...foreign, ...kept })) delete process.env[name];
  }
});

test("ends the input when the answer is complete", async () => {
  const echo = `process.stdin.on("data", (data) => process.stdout.write(data)).on("end", () => console.log("bye"))`;
  const { code, output } = await run(echo, { input: "hello\n", isComplete: (text) => text.endsWith("\n") });
  assert.deepEqual([code, output], [0, "hello\nbye\n"]);
  // Without a condition it ends at once.
  assert.equal((await run(echo, { input: "hello" })).output, "hellobye\n");
});

test("stops a program that takes too long, writes too much or is not needed any more", async () => {
  const slow = await run(`console.log("wait"); setInterval(() => {}, 1000)`, { timeLimit: 600 });
  assert.deepEqual([slow.code, slow.output], [undefined, "wait\n"]);
  assert.match(slow.error, /^bị dừng sau \d+\.\d giây/);

  const endless = await run(`const text = "x".repeat(65536); (function write() { process.stdout.write(text, write); })()`);
  assert.equal(endless.code, undefined);
  assert.ok(endless.output.length > 1024 * 1024 && endless.output.length < 4 * 1024 * 1024);

  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  const startedAt = Date.now();
  assert.equal((await run("setInterval(() => {}, 1000)", { signal: stop.signal })).code, undefined);
  assert.ok(Date.now() - startedAt < 2_000);
});

test("does not wait for what a program left behind, nor for one that does not read", async () => {
  const leave = `require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 4000)"], { stdio: ["ignore", "inherit", "inherit"], detached: true }).unref(); console.log("done")`;
  const startedAt = Date.now();
  assert.deepEqual(await run(leave), { code: 0, output: "done\n", error: "" });
  assert.ok(Date.now() - startedAt < 3_000);
  assert.equal((await run("process.stdin.destroy(); process.exit(0)", { input: "x".repeat(4 * 1024 * 1024) })).code, 0);
});

test("says why a program did not start", async () => {
  const { code, error } = await runProgram(join(FOLDER, "nothing"), [], { folder: FOLDER, timeLimit: 500 });
  assert.equal(code, undefined);
  assert.match(error, /ENOENT/);
});

const WINDOWS = {
  platform: "win32" as const,
  home: "C:\\Users\\An",
  env: {
    Path: 'C:\\Windows\\system32;"C:\\Program Files\\nodejs\\";.\\tools;;C:\\Users\\An\\AppData\\Local\\Microsoft\\WindowsApps;C:\\Users\\An\\AppData\\Roaming\\npm',
    APPDATA: "C:\\Users\\An\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\Users\\An\\AppData\\Local",
  },
};

test("looks in the folders of the shell, but not at the stand-ins for apps", () => {
  assert.deepEqual(getPathFolders(WINDOWS), ["C:\\Windows\\system32", "C:\\Program Files\\nodejs\\", "C:\\Users\\An\\AppData\\Roaming\\npm"]);
  assert.deepEqual(getPathFolders({ platform: "linux", home: "/home/an", env: { PATH: "/usr/bin:bin::/opt/bin" } }), ["/usr/bin", "/opt/bin"]);
  assert.deepEqual(getPathFolders({ platform: "linux", home: "/home/an", env: {} }), []);
});

test("Claude: looks in the extension first, then where it is installed", () => {
  const extension = "C:\\Users\\An\\.antigravity\\extensions\\anthropic.claude-code-2.1.358";
  const npm = "node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe";
  assert.deepEqual(getClaudePlaces(WINDOWS, extension), [
    `${extension}\\resources\\native-binary\\claude.exe`,
    "C:\\Users\\An\\.local\\bin\\claude.exe",
    `C:\\Users\\An\\.local\\bin\\${npm}`,
    "C:\\Windows\\system32\\claude.exe",
    `C:\\Windows\\system32\\${npm}`,
    "C:\\Program Files\\nodejs\\claude.exe",
    `C:\\Program Files\\nodejs\\${npm}`,
    "C:\\Users\\An\\AppData\\Roaming\\npm\\claude.exe",
    `C:\\Users\\An\\AppData\\Roaming\\npm\\${npm}`,
    "C:\\Users\\An\\AppData\\Roaming\\npm\\claude.exe",
    `C:\\Users\\An\\AppData\\Roaming\\npm\\${npm}`,
  ]);
  assert.deepEqual(getClaudePlaces({ platform: "darwin", home: "/Users/an", env: { PATH: "/usr/bin" } }, undefined), [
    "/Users/an/.local/bin/claude",
    "/usr/bin/claude",
    "/usr/local/bin/claude",
    "/opt/homebrew/bin/claude",
  ]);
});

test("Gemini: looks where the installer puts agy first", () => {
  assert.deepEqual(getAntigravityPlaces(WINDOWS), [
    "C:\\Users\\An\\AppData\\Local\\agy\\bin\\agy.exe",
    "C:\\Users\\An\\.local\\bin\\agy.exe",
    "C:\\Windows\\system32\\agy.exe",
    "C:\\Program Files\\nodejs\\agy.exe",
    "C:\\Users\\An\\AppData\\Roaming\\npm\\agy.exe",
  ]);
  assert.equal(getAntigravityPlaces({ platform: "linux", home: "/home/an", env: {} })[0], "/home/an/.local/bin/agy");
});

/** A program made of JavaScript, called like the real one. */
function makeScript(name: string, code: string): string {
  const folder = join(FOLDER, name);
  mkdirSync(folder);
  const path = join(folder, "claude");
  writeFileSync(path, `#!${process.execPath}\n${code}`);
  chmodSync(path, 0o755);
  return path;
}

test("Claude: asks as the Agent SDK does, and only as long as needed", POSIX_ONLY, async () => {
  const program = makeScript(
    "good",
    `const { createInterface } = require("node:readline");
     const say = (value) => console.log(JSON.stringify(value));
     const args = process.argv.slice(2);
     createInterface({ input: process.stdin }).on("line", (line) => {
       const { request_id, request } = JSON.parse(line);
       if (request.subtype === "initialize") return say({ type: "control_response", response: { subtype: "success", request_id, response: { usage: "x" } } });
       const five_hour = { utilization: args.includes("--no-session-persistence") && process.env.DISABLE_TELEMETRY ? 25 : 99, resets_at: null };
       say({ type: "system", note: '"usage"' });
       // The answer arrives in two pieces.
       const answer = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id, response: { rate_limits_available: true, rate_limits: { five_hour } } } });
       process.stdout.write(answer.slice(0, -5));
       setTimeout(() => process.stdout.write(answer.slice(-5) + "\\n"), 50);
     });`,
  );
  const answer = await askClaude([join(FOLDER, "nothing"), FOLDER, program], FOLDER);
  assert.deepEqual(answer, { program, limits: [{ minutes: 300, percentLeft: 75 }] });
});

test("Claude: asks a newer one when the first is too old", POSIX_ONLY, async () => {
  const respond = (response: string) =>
    `process.stdin.once("data", () => console.log(JSON.stringify({ type: "control_response", response: { request_id: "usage", ${response} } })))`;
  const old = makeScript("too-old", respond(`subtype: "error", error: "Unsupported control request subtype: get_usage"`));
  const signedOut = makeScript("signed-out", respond(`subtype: "success", response: { rate_limits_available: false }`));
  const good = makeScript("newer", respond(`subtype: "success", response: { rate_limits: { seven_day: { utilization: 10 } } }`));
  assert.deepEqual(await askClaude([old, "/nowhere", good, signedOut], FOLDER), {
    program: good,
    limits: [{ minutes: 10_080, percentLeft: 90 }],
  });
  // They share their login, so asking the next one would not help.
  assert.deepEqual(await askClaude([signedOut, good], FOLDER), { program: signedOut, limits: [], problem: "noPlan" });
  const { program, problem } = await askClaude([old, old], FOLDER);
  assert.deepEqual([program, problem], [old, "outdated"]);
});

test("Claude: says what went wrong", POSIX_ONLY, async () => {
  const ask = async (name: string, code: string) => {
    const { problem, detail } = await askClaude([makeScript(name, code)], FOLDER);
    return [problem, detail?.trim()];
  };
  const [missing, detail] = await askClaude(["/a", "/b"], FOLDER).then(({ problem, detail }) => [problem, detail]);
  assert.deepEqual([missing, detail], ["noProgram", "đã tìm 2 chỗ, như\n/a\n/b"]);
  assert.deepEqual(await ask("old", `console.error("error: unknown option '--strict-mcp-config'"); process.exit(1)`), [
    "outdated",
    "error: unknown option '--strict-mcp-config'",
  ]);
  assert.deepEqual(await ask("silent", "process.exit(7)"), ["failed", "mã thoát 7"]);
  assert.deepEqual(await ask("broken", `console.log("not JSON, but with \\"usage\\""); process.exit(1)`), ["failed", "mã thoát 1"]);
});

/** Node.js under another name runs the file called "usage" in the folder when it is asked for "usage --json". */
function makeAgy(name: string, code: string): { program: string; folder: string } {
  const folder = join(FOLDER, name);
  mkdirSync(folder);
  const program = join(folder, "agy");
  symlinkSync(process.execPath, program);
  writeFileSync(join(folder, "usage"), code);
  return { program, folder };
}

test("Gemini: asks agy, but not the script that opens the editor", POSIX_ONLY, async () => {
  const data = { groups: [{ name: "Gemini Models", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.5 }] }] };
  const { program, folder } = makeAgy(
    "agy-good",
    `console.log(process.argv.slice(2).join() === "--json" ? ${JSON.stringify(JSON.stringify({ status: "SUCCESS", command: { data } }))} : "no")`,
  );
  const script = makeScript("agy-script", "throw new Error('started')");
  assert.deepEqual(await askAntigravity([script, program], folder), { program, limits: [{ minutes: 300, percentLeft: 50 }] });
  assert.equal((await askAntigravity([script], folder)).problem, "noProgram");
});

test("Gemini: says what went wrong", POSIX_ONLY, async () => {
  const cases: [text: string, problem: string][] = [
    ["Error: Please sign in to view account usage.", "signedOut"],
    ["You are not logged in. Run agy to log in.", "signedOut"],
    ["Error: usage is not available when signed in with an API key", "noPlan"],
    ['Error: unknown command "usage" for "agy"\nRun "agy --help" to log in', "outdated"],
    ["Usage: agy [flags] [prompt]\n\nAvailable commands:\n  login  Log in", "outdated"],
    ["Error: context deadline exceeded", "failed"],
  ];
  await Promise.all(
    cases.map(async ([text, problem], index) => {
      const { program, folder } = makeAgy(`agy-${index}`, `console.error(${JSON.stringify(text)}); process.exitCode = 1`);
      assert.deepEqual(await askAntigravity([program], folder), { program, limits: [], problem, detail: text });
    }),
  );
  const { program, folder } = makeAgy("agy-json", `console.log('{"status":"ERROR","response":"Please sign in"}')`);
  assert.equal((await askAntigravity([program], folder)).problem, "signedOut");
});
