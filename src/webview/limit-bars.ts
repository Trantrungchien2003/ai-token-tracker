import { describeLimit, formatShortReset, getLimitName, getProblemText, getWindowName } from "../limits/labels.ts";
import { CRITICAL_PERCENT, getMainLimits, LOW_PERCENT, type Limit } from "../limits/limit.ts";
import { formatClock, formatPercent } from "../usage/format.ts";
import { startOfDay, type Row } from "../usage/snapshot.ts";
import type { Provider } from "../usage/usage.ts";
import { createElement } from "./dom.ts";

/** What is left of an assistant's plan: for each limit the percentage, when it is full again, and a bar. */
export function createLimitBars(): { root: HTMLElement; update: (row: Row) => void } {
  const root = createElement("div", "limits");
  let shown = "";
  const update = ({ provider, plan, state }: Row): void => {
    // The same bars stay in the page, or their explanations would disappear below the pointer.
    const content = JSON.stringify([plan, state, startOfDay(Date.now())]);
    if (content === shown) return;
    shown = content;
    const limits = getMainLimits(plan?.limits ?? []);
    root.hidden = !plan || (limits.length === 0 && state !== "ready");
    root.classList.toggle("outdated", plan?.isOutdated ?? false);
    if (!plan) return;
    const note = plan.isOutdated && plan.readAt ? ` (số lúc ${formatClock(plan.readAt)}, chưa hỏi lại được)` : "";
    root.replaceChildren(...limits.map((limit) => createBar(provider, limit, note)));
    if (limits.length === 0) {
      const { short, help } = getProblemText(provider, plan.problem);
      const text = createElement("span", "problem", `Hạn mức: ${short}`);
      text.title = help;
      root.append(text);
    }
  };
  return { root, update };
}

function createBar(provider: Provider, limit: Limit, note: string): HTMLElement {
  const { minutes, percentLeft, resetsAt } = limit;
  const name = getLimitName(provider, limit);
  const description = describeLimit(limit, Date.now()) + note;
  const bar = createElement("div", "limit");
  bar.title = `${name}: ${description}`;
  bar.setAttribute("role", "meter");
  bar.setAttribute("aria-label", name);
  bar.setAttribute("aria-valuemin", "0");
  bar.setAttribute("aria-valuemax", "100");
  bar.setAttribute("aria-valuenow", String(Math.round(percentLeft)));
  bar.setAttribute("aria-valuetext", description);
  if (percentLeft <= LOW_PERCENT) bar.dataset.level = percentLeft <= CRITICAL_PERCENT ? "critical" : "low";
  const left = createElement("span", "", `${getWindowName(minutes)} `);
  left.append(createElement("span", "word", "còn "), createElement("strong", "", formatPercent(percentLeft)));
  // A full limit does not have to wait.
  const reset = resetsAt && percentLeft < 99.5 ? `↻ ${formatShortReset(resetsAt, Date.now())}` : "";
  const track = createElement("span", "track");
  const fill = createElement("span", "fill");
  fill.style.width = `${percentLeft}%`;
  track.append(fill);
  bar.append(left, createElement("span", "reset", reset), track);
  return bar;
}
