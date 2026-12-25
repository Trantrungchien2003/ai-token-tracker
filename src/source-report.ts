import * as vscode from "vscode";

import { describeLimit, getLimitName, getProblemText } from "./limits/labels.ts";
import type { Answer } from "./limits/limit-watcher.ts";
import { sortLimits, type PlanReading } from "./limits/limit.ts";
import { formatClock, formatDay, formatExact } from "./usage/format.ts";
import { PROVIDER_NAMES } from "./usage/labels.ts";
import { HISTORY_DAYS } from "./usage/snapshot.ts";
import { PROVIDERS, type Provider } from "./usage/usage.ts";
import type { SourceStatus } from "./usage/usage-watcher.ts";

/**
 * Where the numbers come from, to find out why one is missing: the folders, how many logs they hold, the
 * programs that were asked about the plans and the last errors. Holds nothing somebody wrote or an assistant
 * answered, so it can be sent to somebody else.
 */
export async function createReport(
  version: string,
  statuses: SourceStatus[],
  plans: Partial<Record<Provider, PlanReading & Partial<Answer>>>,
): Promise<string> {
  const lines = [
    `Token AI ${version} trên ${vscode.env.appName} (VS Code ${vscode.version}), ${process.platform} ${process.arch}, Node.js ${process.versions.node}`,
    `Lúc ${formatTime(Date.now())}`,
  ];
  for (const { source, folders, newestLog, responses, error } of statuses) {
    lines.push("", `${PROVIDER_NAMES[source.provider]} (${source.app})`);
    for (const { path, exists, logs, lockedLogs } of folders) {
      const locked = lockedLogs > 0 ? `, ${formatExact(lockedLogs)} file bị mã hoá` : "";
      lines.push(`  ${path}: ${exists ? `${formatExact(logs)} file log${locked}` : "không có thư mục này"}`);
    }
    if (newestLog) lines.push(`  File mới nhất: ${newestLog.path}, lúc ${formatTime(newestLog.modifiedAt)}`);
    lines.push(`  Đã đọc ${formatExact(responses)} lượt trả lời của ${HISTORY_DAYS} ngày qua`);
    if (error) lines.push(`  Lỗi gần nhất: ${error}`);
    const details = (await source.describe?.(newestLog?.path).catch((reason: unknown) => [String(reason)])) ?? [];
    lines.push(...details.map((detail) => `  ${detail}`));
  }
  lines.push("", "Hạn mức còn lại");
  for (const provider of PROVIDERS) {
    const plan = plans[provider];
    if (!plan) continue;
    const { limits, readAt, problem, program, detail } = plan;
    const source = provider === "chatgpt" ? "trong log của Codex" : `hỏi ${program ?? "chưa được"}`;
    lines.push(`  ${PROVIDER_NAMES[provider]}: ${source}${readAt ? `, lúc ${formatTime(readAt)}` : ""}`);
    const texts = sortLimits(limits).map((limit) => `${getLimitName(provider, limit)}: ${describeLimit(limit, Date.now())}`);
    lines.push(...texts.map((text) => `    ${text}`));
    if (problem) lines.push(`    Lỗi gần nhất: ${getProblemText(provider, problem).short}${detail ? `, ${detail}` : ""}`);
  }
  return `${lines.join("\n")}\n`;
}

const formatTime = (time: number) => `${formatClock(time)} ${formatDay(time)}`;
