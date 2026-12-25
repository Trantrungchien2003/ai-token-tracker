import { homedir } from "node:os";

import * as vscode from "vscode";

import { joinCsharpTools } from "./csharp-tools.ts";
import { askAntigravity, getAntigravityPlaces } from "./limits/antigravity-limits.ts";
import { askClaude, getClaudePlaces } from "./limits/claude-limits.ts";
import { CodexLimits } from "./limits/codex-limits.ts";
import { LimitWatcher } from "./limits/limit-watcher.ts";
import type { Computer } from "./limits/program.ts";
import { MeterView } from "./meter-view.ts";
import { PlanBar } from "./plan-bar.ts";
import { createReport } from "./source-report.ts";
import { antigravitySource } from "./sources/antigravity-source.ts";
import { claudeSource } from "./sources/claude-source.ts";
import { createCodexSource } from "./sources/codex-source.ts";
import { StatusBar } from "./status-bar.ts";
import { buildSnapshot, type RangeId, type Snapshot, type SnapshotOptions } from "./usage/snapshot.ts";
import { UsageStore } from "./usage/usage-store.ts";
import { UsageWatcher } from "./usage/usage-watcher.ts";

/** By then the editor has opened the views it remembers for the project. */
const SHOW_DELAY_MS = 1_500;

/** The meter in the C# Dev Tools only starts to open when this extension runs. */
const CSHARP_SHOW_DELAY_MS = 4_000;

/** The extension that brings Claude Code to the editor, with the program itself. */
const CLAUDE_EXTENSION = "anthropic.claude-code";

const getSetting = <Value>(name: string, standard: Value) =>
  vscode.workspace.getConfiguration("aiTokenMeter").get(name, standard);

export function activate(context: vscode.ExtensionContext): void {
  const store = new UsageStore();
  const codexLimits = new CodexLimits();
  const watcher = new UsageWatcher([createCodexSource(codexLimits), claudeSource, antigravitySource], store, onRead);
  const limitWatcher = createLimitWatcher(context.globalStorageUri.fsPath, update);
  const statusBar = new StatusBar();
  const planBar = new PlanBar();
  const meterView = new MeterView(context, takeSnapshot, (isVisible) => watcher.setVisible(isVisible));
  const output = vscode.window.createOutputChannel("Token AI");

  function takeSnapshot(range: RangeId) {
    return buildSnapshot(store.values(), {
      range,
      now: Date.now(),
      includeCacheReads: getSetting("includeCacheReads", false),
      loading: watcher.isLoading,
      states: watcher.getStates(),
      plans: getPlans(),
    });
  }

  function getPlans(): SnapshotOptions["plans"] {
    const chatgpt = codexLimits.read(Date.now());
    if (!getSetting("askForLimits", true)) return { chatgpt };
    const unknown = { limits: [] };
    return {
      chatgpt,
      claude: limitWatcher.get("claude") ?? unknown,
      gemini: limitWatcher.get("gemini") ?? unknown,
    };
  }

  function update(): Snapshot {
    const today = takeSnapshot("today");
    statusBar.update(today);
    planBar.update(today);
    meterView.update(today);
    return today;
  }

  function onRead(): void {
    const { rows, loading } = update();
    if (loading || !getSetting("askForLimits", true)) return;
    const lastUses = new Map(rows.map(({ provider, lastUsedAt }) => [provider, lastUsedAt]));
    limitWatcher.check(lastUses, vscode.window.state.focused);
  }

  async function checkSources(): Promise<void> {
    const { version } = context.extension.packageJSON as { version: string };
    output.replace(await createReport(version, watcher.getStatuses(), getPlans()));
    output.show();
  }

  let showTimer: NodeJS.Timeout | undefined;
  void joinCsharpTools(context).then((hasJoined) => {
    showTimer = setTimeout(() => void meterView.showOnce(), hasJoined ? CSHARP_SHOW_DELAY_MS : SHOW_DELAY_MS);
  });
  context.subscriptions.push(
    watcher,
    limitWatcher,
    statusBar,
    planBar,
    output,
    { dispose: () => clearTimeout(showTimer) },
    ...MeterView.viewIds.map((id) => vscode.window.registerWebviewViewProvider(id, meterView)),
    vscode.commands.registerCommand("aiTokenMeter.show", () => meterView.show()),
    vscode.commands.registerCommand("aiTokenMeter.checkSources", checkSources),
    vscode.commands.registerCommand("aiTokenMeter.refreshLimits", () =>
      meterView.showProgress(limitWatcher.refresh()),
    ),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("aiTokenMeter")) update();
    }),
  );
  watcher.start();
}

function createLimitWatcher(folder: string, onUpdate: () => void): LimitWatcher {
  const computer: Computer = { platform: process.platform, env: process.env, home: homedir() };
  const getExtensionFolder = () => vscode.extensions.getExtension(CLAUDE_EXTENSION)?.extensionPath;
  return new LimitWatcher(
    [
      {
        provider: "claude",
        ask: (cwd, signal) => askClaude(getClaudePlaces(computer, getExtensionFolder()), cwd, signal),
      },
      { provider: "gemini", ask: (cwd, signal) => askAntigravity(getAntigravityPlaces(computer), cwd, signal) },
    ],
    folder,
    onUpdate,
  );
}
