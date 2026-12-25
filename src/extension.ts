import * as vscode from "vscode";

import { joinCsharpTools } from "./csharp-tools.ts";
import { MeterView } from "./meter-view.ts";
import { createReport } from "./source-report.ts";
import { antigravitySource } from "./sources/antigravity-source.ts";
import { claudeSource } from "./sources/claude-source.ts";
import { codexSource } from "./sources/codex-source.ts";
import { StatusBar } from "./status-bar.ts";
import { buildSnapshot, type RangeId } from "./usage/snapshot.ts";
import { UsageStore } from "./usage/usage-store.ts";
import { UsageWatcher } from "./usage/usage-watcher.ts";

/** By then the editor has opened the views it remembers for the project. */
const SHOW_DELAY_MS = 1_500;

/** The meter in the C# Dev Tools only starts to open when this extension runs. */
const CSHARP_SHOW_DELAY_MS = 4_000;

export function activate(context: vscode.ExtensionContext): void {
  const store = new UsageStore();
  const watcher = new UsageWatcher([codexSource, claudeSource, antigravitySource], store, update);
  const statusBar = new StatusBar();
  const meterView = new MeterView(context, takeSnapshot, (isVisible) => watcher.setVisible(isVisible));
  const output = vscode.window.createOutputChannel("Token AI");

  function takeSnapshot(range: RangeId) {
    return buildSnapshot(store.values(), {
      range,
      now: Date.now(),
      includeCacheReads: vscode.workspace.getConfiguration("aiTokenMeter").get("includeCacheReads", false),
      loading: watcher.isLoading,
      states: watcher.getStates(),
    });
  }

  function update(): void {
    const today = takeSnapshot("today");
    statusBar.update(today);
    meterView.update(today);
  }

  async function checkSources(): Promise<void> {
    const { version } = context.extension.packageJSON as { version: string };
    output.replace(await createReport(version, watcher.getStatuses()));
    output.show();
  }

  let showTimer: NodeJS.Timeout | undefined;
  void joinCsharpTools(context).then((hasJoined) => {
    showTimer = setTimeout(() => void meterView.showOnce(), hasJoined ? CSHARP_SHOW_DELAY_MS : SHOW_DELAY_MS);
  });
  context.subscriptions.push(
    watcher,
    statusBar,
    output,
    { dispose: () => clearTimeout(showTimer) },
    ...MeterView.viewIds.map((id) => vscode.window.registerWebviewViewProvider(id, meterView)),
    vscode.commands.registerCommand("aiTokenMeter.show", () => meterView.show()),
    vscode.commands.registerCommand("aiTokenMeter.checkSources", checkSources),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("aiTokenMeter")) update();
    }),
  );
  watcher.start();
}
