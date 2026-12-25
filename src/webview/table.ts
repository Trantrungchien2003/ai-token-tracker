import { formatReset, getLimitName, getProblemText } from "../limits/labels.ts";
import { formatClock, formatDay, formatExact, formatPercent, formatWeekday } from "../usage/format.ts";
import { PROVIDER_NAMES, RANGE_LABELS } from "../usage/labels.ts";
import type { Row, Snapshot } from "../usage/snapshot.ts";
import { createElement } from "./dom.ts";

/** A row of a table: its name, then the cells. */
type TableRow = [name: string, cells: (number | string)[]];

/**
 * Everything in full: what is left of the plans, then the numbers behind the chart by kind of token and by
 * time, the newest first.
 */
export function createTables(snapshot: Snapshot): HTMLElement[] {
  const { range, rows, periods, includesCacheReads } = snapshot;
  const { past, periods: periodsLabel } = RANGE_LABELS[range];
  const names = rows.map(({ provider }) => PROVIDER_NAMES[provider]);
  const kinds = rows.map(({ provider, input, output, cacheRead }): TableRow => [
    PROVIDER_NAMES[provider],
    [input, output, cacheRead],
  ]);
  const times = periods
    .map(({ start, tokens }): TableRow => [
      range === "week" ? `${formatWeekday(start)} ${formatDay(start)}` : formatClock(start),
      tokens,
    ])
    .reverse();
  const note = includesCacheReads ? "Tổng = vào + ra + đọc cache." : "Tổng = vào + ra, không tính đọc cache.";
  return [
    ...createPlanTable(rows),
    createTable(`Token ${past}`, ["", "Vào", "Ra", "Đọc cache"], kinds),
    createElement("p", "note", note),
    createTable(periodsLabel, [range === "week" ? "Ngày" : "Từ lúc", ...names], times),
  ];
}

function createPlanTable(rows: Row[]): HTMLElement[] {
  const limits = rows.flatMap(({ provider, plan }): TableRow[] => {
    if (!plan) return [];
    if (plan.limits.length === 0) {
      return [[PROVIDER_NAMES[provider], [getProblemText(provider, plan.problem).short]]];
    }
    return plan.limits.map((limit) => [
      getLimitName(provider, limit),
      [formatPercent(limit.percentLeft), limit.resetsAt ? formatReset(limit.resetsAt, Date.now()) : "chưa dùng"],
    ]);
  });
  const times = rows.flatMap(({ provider, plan }) =>
    plan?.readAt ? [`${PROVIDER_NAMES[provider]} ${formatReset(plan.readAt, Date.now())}`] : [],
  );
  if (limits.length === 0) return [];
  return [
    createTable("Hạn mức còn lại", ["", "Còn", "Đầy lại lúc"], limits),
    createElement("p", "note", times.length > 0 ? `Số đọc lúc: ${times.join(", ")}.` : ""),
  ];
}

function createTable(caption: string, headings: string[], rows: TableRow[]): HTMLTableElement {
  const table = createElement("table");
  table.createCaption().textContent = caption;
  const headingRow = table.createTHead().insertRow();
  for (const heading of headings) {
    const cell = createElement(heading ? "th" : "td", "", heading);
    if (heading) cell.setAttribute("scope", "col");
    headingRow.append(cell);
  }
  const body = table.createTBody();
  for (const [name, cells] of rows) {
    const row = body.insertRow();
    const heading = createElement("th", "", name);
    heading.scope = "row";
    row.append(heading);
    for (const cell of cells) {
      row.append(createElement("td", cell === 0 ? "zero" : "", typeof cell === "number" ? formatExact(cell) : cell));
    }
    const last = row.cells[cells.length];
    if (last) last.colSpan = headings.length - cells.length;
  }
  return table;
}
