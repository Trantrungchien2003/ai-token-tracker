import { formatClock, formatDay, formatPercent, formatWeekday } from "../usage/format.ts";
import { PROVIDER_NAMES } from "../usage/labels.ts";
import { startOfDay } from "../usage/snapshot.ts";
import type { Provider } from "../usage/usage.ts";
import { DAY_MINUTES, HOUR_MINUTES, type Limit, type LimitProblem } from "./limit.ts";

const ASK_AGAIN = "rồi bấm nút Hỏi lại ở tiêu đề bảng.";

interface ProblemText {
  /** In the row of the assistant. */
  short: string;
  /** What to do about it. */
  help: string;
}

const FAILED: ProblemText = {
  short: "chưa hỏi được",
  help: "Token AI sẽ tự hỏi lại. Lý do có trong lệnh Token AI: Kiểm tra nguồn log.",
};

const PROBLEM_TEXTS: Record<"claude" | "gemini", Record<LimitProblem, ProblemText>> = {
  claude: {
    noProgram: { short: "không thấy Claude Code", help: `Cài Claude Code ${ASK_AGAIN}` },
    outdated: { short: "Claude Code bản cũ", help: `Cập nhật Claude Code ${ASK_AGAIN}` },
    signedOut: { short: "Claude Code chưa đăng nhập", help: `Đăng nhập Claude Code ${ASK_AGAIN}` },
    noPlan: {
      short: "chưa đăng nhập gói Claude",
      help: `Đăng nhập Claude Code bằng tài khoản Claude ${ASK_AGAIN} Khoá API không có phần trăm.`,
    },
    failed: FAILED,
  },
  gemini: {
    noProgram: { short: "không thấy lệnh agy", help: `Cài Antigravity CLI (lệnh agy) ${ASK_AGAIN}` },
    outdated: { short: "lệnh agy bản cũ", help: `Cập nhật Antigravity CLI (lệnh agy) ${ASK_AGAIN}` },
    signedOut: {
      short: "lệnh agy chưa đăng nhập",
      help: `Mở Terminal, chạy agy, đăng nhập bằng tài khoản Google ${ASK_AGAIN}`,
    },
    noPlan: { short: "agy dùng khoá API", help: `Khoá API không có phần trăm. Đăng nhập agy bằng tài khoản Google ${ASK_AGAIN}` },
    failed: FAILED,
  },
};

/** Why there is nothing to show about the plan of an assistant. */
export function getProblemText(provider: Provider, problem: LimitProblem | undefined): ProblemText {
  if (provider === "chatgpt") {
    return {
      short: "chưa có trong log",
      help: "Codex ghi phần trăm còn lại sau mỗi lượt trả lời, khi đăng nhập bằng tài khoản ChatGPT.",
    };
  }
  return problem ? PROBLEM_TEXTS[provider][problem] : { short: "đang hỏi…", help: "" };
}

/** The name of a window by its length, which some providers write as 299 minutes instead of 300. */
export function getWindowName(minutes: number): string {
  if (minutes === 0) return "hạn mức";
  const hours = Math.round(minutes / HOUR_MINUTES);
  if (hours < 1) return `${minutes} phút`;
  if (hours < 23) return `${hours} giờ`;
  const days = Math.round(minutes / DAY_MINUTES);
  if (days >= 28 && days <= 31) return "tháng";
  return { 1: "ngày", 7: "tuần" }[days] ?? `${days} ngày`;
}

/** The name of a limit: "Claude 5 giờ", "Claude Opus tuần". */
export function getLimitName(provider: Provider, { minutes, scope }: Limit): string {
  return `${scope ?? PROVIDER_NAMES[provider]} ${getWindowName(minutes)}`;
}

/** When a limit is full again: 14:30 today, and T3 29/12 08:00 on another day. */
export function formatReset(time: number, now: number): string {
  const clock = formatClock(time);
  return startOfDay(time) === startOfDay(now) ? clock : `${formatWeekday(time)} ${formatDay(time)} ${clock}`;
}

/** The same as short as it can be: 14:30 within a day, T3 within a week, else 12/1. */
export function formatShortReset(time: number, now: number): string {
  const days = (time - now) / (DAY_MINUTES * 60_000);
  if (days < 1) return formatClock(time);
  return days < 6 ? formatWeekday(time) : formatDay(time);
}

/** A limit in one sentence: "còn 63%, đầy lại lúc 14:30". */
export function describeLimit({ percentLeft, resetsAt }: Limit, now: number): string {
  const reset = resetsAt === undefined ? "" : `, đầy lại lúc ${formatReset(resetsAt, now)}`;
  return `còn ${formatPercent(percentLeft)}${reset}`;
}
