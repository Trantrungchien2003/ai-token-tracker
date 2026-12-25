import type { HostMessage, PanelMessage } from "../messages.ts";
import { formatExact, formatTokens } from "../usage/format.ts";
import { PROVIDER_NAMES, RANGE_LABELS } from "../usage/labels.ts";
import { RANGES, type Row, type Snapshot, type SourceState } from "../usage/snapshot.ts";
import { PROVIDERS } from "../usage/usage.ts";
import { drawChart, findIndex, firstIndex, formatPoint, type ChartOptions } from "./chart.ts";
import { createElement, createSvg } from "./dom.ts";
import { createLimitBars } from "./limit-bars.ts";
import { createTables } from "./table.ts";

interface PanelState {
  isTable: boolean;
}

declare function acquireVsCodeApi(): {
  postMessage(message: PanelMessage): void;
  getState(): PanelState | undefined;
  setState(state: PanelState): void;
};

/** From this size on, one chart for all assistants takes the place of the small ones beside the names. */
const TALL_HEIGHT = 270;
/** From this size on, for example in the panel at the bottom, the numbers go beside the chart. */
const WIDE_WIDTH = 560;

const STATE_TEXTS: Record<Exclude<SourceState, "ready">, string> = {
  missing: "chưa thấy log trên máy này",
  locked: "log bị mã hoá, không đọc được",
};

const api = acquireVsCodeApi();
let snapshot: Snapshot | undefined;
let isTable = api.getState()?.isTable ?? false;
/** What the reader looks at: the place below the pointer, or a time chosen with the keyboard. */
let cursor: { x: number } | { time: number } | undefined;

const rangeButtons = RANGES.map((range) => {
  const { name, short } = RANGE_LABELS[range];
  const button = createElement("button", "range");
  button.append(createElement("span", "long", name), createElement("span", "short", short));
  button.setAttribute("aria-label", name);
  button.addEventListener("click", () => api.postMessage({ type: "range", range }));
  return button;
});
const ranges = createElement("div", "ranges");
ranges.setAttribute("role", "group");
ranges.setAttribute("aria-label", "Khoảng thời gian");
ranges.append(...rangeButtons);

const viewButton = createElement("button", "view");
viewButton.addEventListener("click", () => {
  isTable = !isTable;
  api.setState({ isTable });
  render();
});
const controls = createElement("div", "controls");
controls.append(ranges, viewButton);

const chart = createSvg("svg", { class: "chart", "aria-hidden": "true" });
const emptyText = createElement("p", "empty");
const rowElements = PROVIDERS.map((provider) => {
  const root = createElement("div", "row");
  const name = createElement("span", "name", PROVIDER_NAMES[provider]);
  const key = createElement("span", "key");
  key.dataset.provider = provider;
  name.prepend(key);
  const spark = createSvg("svg", { class: "spark", "aria-hidden": "true" });
  const amount = createElement("strong");
  const unit = createElement("span", "unit");
  const rate = createElement("span", "rate");
  rate.append(amount, unit);
  const total = createElement("span", "total");
  const change = createElement("span", "change");
  const state = createElement("span", "state");
  const limits = createLimitBars();
  root.append(name, spark, rate, total, change, state, limits.root);
  return { root, spark, rate, amount, unit, total, change, state, limits };
});
type RowElements = (typeof rowElements)[number];

const rows = createElement("div", "rows");
rows.append(...rowElements.map(({ root }) => root));

const pointerArea = createElement("div", "pointer-area");
pointerArea.tabIndex = 0;
pointerArea.setAttribute("role", "slider");
pointerArea.setAttribute("aria-label", "Xem từng thời điểm trên biểu đồ");
pointerArea.addEventListener("pointermove", ({ offsetX }) => setCursor({ x: offsetX }));
pointerArea.addEventListener("pointerleave", () => setCursor(undefined));
pointerArea.addEventListener("focus", () => {
  if (snapshot && pointerArea.matches(":focus-visible")) setCursor({ time: snapshot.times.at(-1) ?? 0 });
});
pointerArea.addEventListener("blur", () => setCursor(undefined));
pointerArea.addEventListener("keydown", moveCursor);

const data = createElement("div", "data");
data.append(chart, emptyText, rows, pointerArea);
const tables = createElement("div", "tables");
tables.tabIndex = 0;

const meter = createElement("main", "meter");
meter.append(controls, data, tables);
document.body.append(meter);

window.addEventListener("message", ({ data: message }: MessageEvent<HostMessage>) => {
  snapshot = message.snapshot;
  render();
});
new ResizeObserver(render).observe(meter);
api.postMessage({ type: "ready" });

function setCursor(next: typeof cursor): void {
  cursor = next;
  render();
}

function moveCursor(event: KeyboardEvent): void {
  if (!snapshot) return;
  const { times } = snapshot;
  const first = firstIndex(snapshot);
  const last = times.length - 1;
  const current = Number(pointerArea.getAttribute("aria-valuenow") ?? last);
  const targets: Record<string, number> = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: first, End: last };
  const target = targets[event.key];
  if (target === undefined && event.key !== "Escape") return;
  event.preventDefault();
  setCursor(target === undefined ? undefined : { time: times[Math.min(Math.max(target, first), last)] ?? 0 });
}

function render(): void {
  if (!snapshot) return;
  const { range } = snapshot;
  rangeButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(RANGES[index] === range)));
  const viewLabel = isTable ? "Xem biểu đồ" : "Xem bảng số";
  viewButton.title = viewLabel;
  viewButton.setAttribute("aria-label", viewLabel);
  viewButton.replaceChildren(createViewIcon(isTable));
  data.hidden = isTable;
  tables.hidden = !isTable;
  if (isTable) tables.replaceChildren(...createTables(snapshot));
  else renderData(snapshot);
}

function renderData(current: Snapshot): void {
  const readyRows = current.rows.filter(({ state }) => state === "ready");
  const hasChart = readyRows.length > 0 && (window.innerWidth >= WIDE_WIDTH || window.innerHeight >= TALL_HEIGHT);
  if (!hasChart) meter.dataset.layout = "compact";
  else meter.dataset.layout = window.innerWidth >= WIDE_WIDTH ? "wide" : "tall";
  current.rows.forEach((row, index) => {
    const elements = rowElements[index];
    if (!elements) return;
    elements.root.classList.toggle("without-log", row.state !== "ready");
    elements.state.textContent = row.state === "ready" ? "" : STATE_TEXTS[row.state];
    elements.limits.update(row);
  });
  const hasTokens = readyRows.some(({ total, points }) => total > 0 || points.some((value) => value > 0));
  emptyText.hidden = !hasChart || hasTokens || current.loading;
  emptyText.textContent = `Chưa có token nào ${RANGE_LABELS[current.range].past}`;

  // The charts share their width and so the place of every time, however many there are.
  const charts: { svg: SVGSVGElement; rows: Row[] }[] = hasChart
    ? [{ svg: chart, rows: readyRows }]
    : current.rows.flatMap((row, index) => {
        const spark = rowElements[index]?.spark;
        return spark && row.state === "ready" ? [{ svg: spark, rows: [row] }] : [];
      });
  const boxes = charts.map(({ svg }) => svg.getBoundingClientRect());
  const [firstBox] = boxes;
  const lastBox = boxes.at(-1);
  pointerArea.hidden = !firstBox;
  if (!firstBox || !lastBox) return;
  const toOptions = ({ width, height }: DOMRect, hovered?: number): ChartOptions => {
    return { width, height, hasAxes: hasChart, hovered };
  };
  const hovered = getHovered(current, charts[0]?.rows ?? [], toOptions(firstBox));
  charts.forEach(({ svg, rows: chartRows }, index) => {
    drawChart(svg, current, chartRows, toOptions(boxes[index] ?? firstBox, hovered));
  });
  current.rows.forEach((row, index) => {
    const elements = rowElements[index];
    if (elements && row.state === "ready") fillRow(elements, current, row, hovered, hasChart);
  });
  placePointerArea(firstBox, lastBox);
  describePointerArea(current, hovered);
}

function getHovered(current: Snapshot, chartRows: Row[], options: ChartOptions): number | undefined {
  if (!cursor) return undefined;
  if ("x" in cursor) return findIndex(current, chartRows, options, cursor.x);
  const { time } = cursor;
  const distances = current.times.map((other) => Math.abs(other - time));
  return distances.lastIndexOf(Math.min(...distances));
}

/** The numbers of an assistant now, or at the time the reader looks at. */
function fillRow(
  elements: RowElements,
  current: Snapshot,
  row: Row,
  hovered: number | undefined,
  hasTimeInChart: boolean,
): void {
  const { rate, amount, unit, total, change } = elements;
  const { past, unit: pointUnit } = RANGE_LABELS[current.range];
  total.textContent = `tổng ${formatTokens(row.total)}${current.loading ? "…" : ""}`;
  total.title = current.loading ? "Đang đọc log cũ, số còn tăng" : `${formatExact(row.total)} token ${past}`;
  if (hovered !== undefined) {
    amount.textContent = formatTokens(row.points[hovered] ?? 0);
    // The longer units are too wide here; the chart or the time says them.
    unit.textContent = pointUnit === "/phút" ? pointUnit : "";
    change.textContent = hasTimeInChart ? "" : formatPoint(current, hovered);
    rate.title = change.title = "";
    return;
  }
  amount.textContent = formatTokens(row.perMinute);
  unit.textContent = "/phút";
  rate.title = `${formatExact(row.perMinute)} token trong 1 phút vừa qua`;
  const difference = Math.abs(row.change);
  change.textContent = difference === 0 ? "" : `${row.change > 0 ? "▲" : "▼"} ${formatTokens(difference)}`;
  change.title =
    difference === 0 ? "" : `${row.change > 0 ? "Nhiều" : "Ít"} hơn phút trước ${formatExact(difference)} token`;
}

/** Lays the area that follows the pointer over the charts. */
function placePointerArea(first: DOMRect, last: DOMRect): void {
  const origin = data.getBoundingClientRect();
  Object.assign(pointerArea.style, {
    left: `${first.left - origin.left}px`,
    top: `${first.top - origin.top}px`,
    width: `${first.width}px`,
    height: `${last.bottom - first.top}px`,
  });
}

function describePointerArea(current: Snapshot, hovered: number | undefined): void {
  const index = hovered ?? current.times.length - 1;
  const values = current.rows
    .filter(({ state }) => state === "ready")
    .map(({ provider, points }) => `${PROVIDER_NAMES[provider]} ${formatExact(points[index] ?? 0)}`);
  pointerArea.setAttribute("aria-valuemin", String(firstIndex(current)));
  pointerArea.setAttribute("aria-valuemax", String(current.times.length - 1));
  pointerArea.setAttribute("aria-valuenow", String(index));
  pointerArea.setAttribute("aria-valuetext", `${formatPoint(current, index)}: ${values.join(", ")} token`);
}

function createViewIcon(isChart: boolean): SVGSVGElement {
  const path = isChart
    ? "M2.5 2.5v11h11M5 10.5l2.5-3 2 1.5 3.5-4.5"
    : "M2.5 3.5h11v9h-11zM2.5 6.5h11M2.5 9.5h11M6.5 3.5v9";
  return createSvg("svg", { viewBox: "0 0 16 16", "aria-hidden": "true" }, [createSvg("path", { d: path })]);
}
