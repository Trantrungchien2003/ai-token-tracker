import * as vscode from "vscode";

import { formatExact, formatTokens } from "./usage/format.ts";
import { PROVIDER_NAMES } from "./usage/labels.ts";
import type { Snapshot } from "./usage/snapshot.ts";

/** Just after the number of errors and warnings. */
const PRIORITY = 45;

/** Tables in an explanation have no space between their columns. */
const COLUMN_GAP = "&nbsp;&nbsp;&nbsp;";

/** The tokens of all assistants in one line at the bottom, where they stay visible whatever is open. */
export class StatusBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    "aiTokenMeter.status",
    vscode.StatusBarAlignment.Left,
    PRIORITY,
  );

  constructor() {
    this.item.name = "Token AI";
    this.item.command = "aiTokenMeter.show";
  }

  update(today: Snapshot): void {
    if (!vscode.workspace.getConfiguration("aiTokenMeter").get("showInStatusBar", true)) {
      this.item.hide();
      return;
    }
    const perMinute = today.rows.reduce((sum, row) => sum + row.perMinute, 0);
    const total = today.rows.reduce((sum, row) => sum + row.total, 0);
    this.item.text = `$(pulse) ${formatTokens(perMinute)}/phút · ${formatTokens(total)} hôm nay`;
    this.item.accessibilityInformation = {
      label: `Token AI: ${formatExact(perMinute)} token trong 1 phút vừa qua, ${formatExact(total)} token hôm nay`,
    };
    this.item.tooltip = getTooltip(today);
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}

function getTooltip({ rows, loading }: Snapshot): vscode.MarkdownString {
  const lines = rows.map(({ provider, state, perMinute, total }) => {
    const numbers = state === "ready" ? `${formatTokens(perMinute)} | ${formatTokens(total)}` : "chưa có log | ";
    return `| ${PROVIDER_NAMES[provider]} | ${numbers} |`;
  });
  return new vscode.MarkdownString(
    [
      `| Token AI | ${COLUMN_GAP}mỗi phút | ${COLUMN_GAP}hôm nay |`,
      "|:--|--:|--:|",
      ...lines,
      "",
      loading ? "Đang đọc log cũ…" : "",
    ].join("\n"),
  );
}
