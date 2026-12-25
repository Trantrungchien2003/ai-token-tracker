import * as vscode from "vscode";

import { formatReset, getLimitName, getProblemText } from "./limits/labels.ts";
import { CRITICAL_PERCENT, getPercentLeft, LOW_PERCENT } from "./limits/limit.ts";
import { formatPercent } from "./usage/format.ts";
import { PROVIDER_NAMES } from "./usage/labels.ts";
import type { Row, Snapshot } from "./usage/snapshot.ts";

/** Just after the numbers of tokens. */
const PRIORITY = 44;

/** Tables in an explanation have no space between their columns. */
export const COLUMN_GAP = "&nbsp;&nbsp;&nbsp;";

/** How much of each plan is left, in one line at the bottom: the scarcest limit of every assistant. */
export class PlanBar implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(
    "aiTokenMeter.plans",
    vscode.StatusBarAlignment.Left,
    PRIORITY,
  );

  constructor() {
    this.item.name = "Token AI: hạn mức còn lại";
    this.item.command = "aiTokenMeter.show";
  }

  update({ rows }: Snapshot): void {
    const known = rows.flatMap(({ provider, plan }) => {
      const percentLeft = getPercentLeft(plan?.limits ?? []);
      return percentLeft === undefined ? [] : [{ name: PROVIDER_NAMES[provider], percentLeft }];
    });
    const isWanted = vscode.workspace.getConfiguration("aiTokenMeter").get("showInStatusBar", true);
    if (!isWanted || known.length === 0) {
      this.item.hide();
      return;
    }
    const least = Math.min(...known.map(({ percentLeft }) => percentLeft));
    const texts = known.map(({ name, percentLeft }) => `${name} ${formatPercent(percentLeft)}`);
    this.item.text = `$(${least <= LOW_PERCENT ? "warning" : "dashboard"}) còn ${texts.join(" · ")}`;
    this.item.accessibilityInformation = { label: `Token AI: còn ${texts.join(", ")}` };
    this.item.backgroundColor =
      least <= CRITICAL_PERCENT ? new vscode.ThemeColor("statusBarItem.warningBackground") : undefined;
    this.item.tooltip = getTooltip(rows);
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}

function getTooltip(rows: Row[]): vscode.MarkdownString {
  const now = Date.now();
  const lines = rows.flatMap(({ provider, plan }) => {
    if (!plan) return [];
    if (plan.limits.length === 0) {
      return [`| ${PROVIDER_NAMES[provider]} | ${COLUMN_GAP}${getProblemText(provider, plan.problem).short} | |`];
    }
    return plan.limits.map((limit) => {
      const reset = limit.resetsAt === undefined ? "" : COLUMN_GAP + formatReset(limit.resetsAt, now);
      return `| ${getLimitName(provider, limit)} | ${COLUMN_GAP}${formatPercent(limit.percentLeft)} | ${reset} |`;
    });
  });
  return new vscode.MarkdownString(
    [`| Hạn mức | ${COLUMN_GAP}còn | ${COLUMN_GAP}đầy lại lúc |`, "|:--|--:|--:|", ...lines].join("\n"),
  );
}
