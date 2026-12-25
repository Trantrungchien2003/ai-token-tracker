import { formatClock, formatDay, formatExact, formatWeekday } from "../usage/format.ts";
import { PROVIDER_NAMES, RANGE_LABELS } from "../usage/labels.ts";
import type { Snapshot } from "../usage/snapshot.ts";
import { createElement } from "./dom.ts";

/** The numbers behind the chart in full: by kind of token, then by time, the newest first. */
export function createTables(snapshot: Snapshot): HTMLElement[] {
  const { range, rows, periods, includesCacheReads } = snapshot;
  const { past, periods: periodsLabel } = RANGE_LABELS[range];
  const names = rows.map(({ provider }) => PROVIDER_NAMES[provider]);
  const kinds = rows.map(({ provider, input, output, cacheRead }): [string, number[]] => [
    PROVIDER_NAMES[provider],
    [input, output, cacheRead],
  ]);
  const times = periods
    .map(({ start, tokens }): [string, number[]] => [
      range === "week" ? `${formatWeekday(start)} ${formatDay(start)}` : formatClock(start),
      tokens,
    ])
    .reverse();
  const note = includesCacheReads ? "Tổng = vào + ra + đọc cache." : "Tổng = vào + ra, không tính đọc cache.";
  return [
    createTable(`Token ${past}`, ["", "Vào", "Ra", "Đọc cache"], kinds),
    createElement("p", "note", note),
    createTable(periodsLabel, [range === "week" ? "Ngày" : "Từ lúc", ...names], times),
  ];
}

function createTable(caption: string, headings: string[], rows: [name: string, values: number[]][]): HTMLTableElement {
  const table = createElement("table");
  table.createCaption().textContent = caption;
  const headingRow = table.createTHead().insertRow();
  for (const heading of headings) {
    const cell = createElement(heading ? "th" : "td", "", heading);
    if (heading) cell.setAttribute("scope", "col");
    headingRow.append(cell);
  }
  const body = table.createTBody();
  for (const [name, values] of rows) {
    const row = body.insertRow();
    const heading = createElement("th", "", name);
    heading.scope = "row";
    row.append(heading);
    for (const value of values) row.append(createElement("td", value === 0 ? "zero" : "", formatExact(value)));
  }
  return table;
}
