import { formatClock, formatClockSeconds, formatDay, formatTokens, formatWeekday } from "../usage/format.ts";
import { RANGE_LABELS } from "../usage/labels.ts";
import { startOfDay, type Row, type Snapshot } from "../usage/snapshot.ts";
import { createSvg } from "./dom.ts";

const MINUTE = 60_000;

export interface ChartOptions {
  width: number;
  height: number;
  /** The chart on its own has axes; the small ones beside the names only show the shape. */
  hasAxes: boolean;
  /** The point the reader looks at, as an index of the snapshot's `times`. */
  hovered: number | undefined;
}

/** The part of a chart the data is drawn in. */
interface Plot {
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** The value at the top. */
  max: number;
  ticks: number[];
}

/** Draws rows of a snapshot on one scale: a line for each, or a group of columns for each day. */
export function drawChart(svg: SVGSVGElement, snapshot: Snapshot, rows: Row[], options: ChartOptions): void {
  const plot = getPlot(rows, options);
  svg.setAttribute("viewBox", `0 0 ${options.width} ${options.height}`);
  const marks = snapshot.range === "week" ? drawColumns : drawLines;
  svg.replaceChildren(
    ...(options.hasAxes ? drawAxes(snapshot, plot, options) : [drawBaseline(plot)]),
    ...marks(snapshot, rows, plot, options.hovered),
  );
}

/** The time a point stands for. */
export function formatPoint({ range, times, window }: Snapshot, index: number): string {
  const time = times[index] ?? 0;
  switch (range) {
    case "live":
      return formatClockSeconds(time);
    case "hour":
      return formatClock(time);
    case "today":
      return `${formatClock(time - window)}–${formatClock(time)}`;
    case "week":
      return `${formatWeekday(time)} ${formatDay(time)}`;
  }
}

/** The index of the point nearest to a horizontal place in the chart. */
export function findIndex(snapshot: Snapshot, rows: Row[], options: ChartOptions, x: number): number {
  const { left, right } = getPlot(rows, options);
  const { times, start, end } = snapshot;
  const share = Math.min(Math.max((x - left) / (right - left), 0), 1);
  if (snapshot.range === "week") return Math.min(Math.floor(share * times.length), times.length - 1);
  const time = start + share * (end - start);
  let nearest = firstIndex(snapshot);
  for (let index = nearest; index < times.length; index++) {
    if (Math.abs((times[index] ?? 0) - time) <= Math.abs((times[nearest] ?? 0) - time)) nearest = index;
  }
  return nearest;
}

/** The first point of the range: a line begins with a point just before it, only to reach the left edge. */
export function firstIndex({ times, start }: Snapshot): number {
  return Math.max(
    times.findIndex((time) => time >= start),
    0,
  );
}

function getPlot(rows: Row[], { width, height, hasAxes }: ChartOptions): Plot {
  const largest = Math.max(0, ...rows.flatMap(({ points }) => points));
  if (!hasAxes) return { left: 1, right: width - 6, top: 5, bottom: height - 4, max: largest || 1, ticks: [] };
  const top = 18;
  const bottom = height - 18;
  const ticks = getTicks(largest, Math.min(Math.max(Math.floor((bottom - top) / 36), 2), 5));
  const labelLength = Math.max(...ticks.map((tick) => formatTokens(tick).length));
  return { left: labelLength * 6 + 8, right: width - 8, top, bottom, max: ticks.at(-1) || 1, ticks };
}

/** Round values from 0 to at least `largest`, in at most `parts` steps. */
function getTicks(largest: number, parts: number): number[] {
  if (largest <= 0) return [0];
  const magnitude = 10 ** Math.max(Math.floor(Math.log10(largest / parts)), 0);
  const step = magnitude * ([1, 2, 5].find((factor) => factor * magnitude * parts >= largest) ?? 10);
  return Array.from({ length: Math.ceil(largest / step) + 1 }, (_, index) => index * step);
}

const scaleX = ({ left, right }: Plot, { start, end }: Snapshot, time: number) =>
  left + ((time - start) / (end - start)) * (right - left);

const getBand = ({ left, right }: Plot, { times }: Snapshot) => (right - left) / times.length;

const scaleY = ({ top, bottom, max }: Plot, value: number) => bottom - (value / max) * (bottom - top);

/** Half a pixel off, so that a line of 1px stays sharp. */
const toSharp = (position: number) => Math.round(position) + 0.5;

const drawBaseline = ({ left, right, bottom }: Plot) =>
  createSvg("path", { class: "grid", d: `M${left} ${toSharp(bottom)}H${right}` });

function drawAxes(snapshot: Snapshot, plot: Plot, { width, hovered }: ChartOptions): SVGElement[] {
  const { left, right, top, bottom, ticks } = plot;
  const unit = createSvg("text", { x: left, y: top - 7 }, [`token${RANGE_LABELS[snapshot.range].unit}`]);
  const grid = ticks.flatMap((tick) => {
    const y = toSharp(scaleY(plot, tick));
    return [
      createSvg("path", { class: "grid", d: `M${left} ${y}H${right}` }),
      createSvg("text", { x: left - 6, y: y + 3.5, "text-anchor": "end" }, [formatTokens(tick)]),
    ];
  });
  const times = hovered === undefined ? [] : [placeTime(snapshot, plot, width, hovered)];
  const labels = snapshot.range === "week" ? getDays(snapshot, plot) : getClockTimes(snapshot, plot);
  for (const label of labels) {
    // The time the reader looks at takes the place of the ones it would cover.
    const isFree = times.every((time) => Math.abs(time.x - label.x) > (getWidth(time) + getWidth(label)) / 2 + 4);
    const isInside = label.x >= getWidth(label) / 2 && label.x <= width - getWidth(label) / 2;
    if (isFree && isInside) times.push(label);
  }
  const texts = times.map(({ x, text }, index) => {
    const isHovered = hovered !== undefined && index === 0;
    const attributes = { class: isHovered ? "hovered-time" : "time", x, y: bottom + 14, "text-anchor": "middle" };
    return createSvg("text", attributes, [text]);
  });
  return [unit, ...grid, ...texts];
}

/** A text below the chart, centered on `x`. */
interface TimeLabel {
  x: number;
  text: string;
}

/** About as wide as the text is drawn. */
const getWidth = ({ text }: TimeLabel) => text.length * 6;

function placeTime(snapshot: Snapshot, plot: Plot, width: number, index: number): TimeLabel {
  const text = formatPoint(snapshot, index);
  const middle =
    snapshot.range === "week"
      ? plot.left + getBand(plot, snapshot) * (index + 0.5)
      : scaleX(plot, snapshot, snapshot.times[index] ?? snapshot.end);
  const half = getWidth({ x: middle, text }) / 2;
  return { x: Math.min(Math.max(middle, half), width - half), text };
}

function getDays(snapshot: Snapshot, plot: Plot): TimeLabel[] {
  const band = getBand(plot, snapshot);
  return snapshot.times.map((time, index) => ({ x: plot.left + band * (index + 0.5), text: formatWeekday(time) }));
}

/** Round clock times in the range that are far enough apart to be written below the chart. */
function getClockTimes(snapshot: Snapshot, plot: Plot): TimeLabel[] {
  const { start, end } = snapshot;
  const width = plot.right - plot.left;
  const steps = [1, 2, 5, 10, 15, 30, 60, 120, 180, 240, 360, 720].map((minutes) => minutes * MINUTE);
  const step = steps.find((candidate) => (candidate / (end - start)) * width >= 52) ?? 1440 * MINUTE;
  const midnight = startOfDay(start);
  const labels: TimeLabel[] = [];
  for (let time = midnight + Math.ceil((start - midnight) / step) * step; time <= end; time += step) {
    labels.push({ x: scaleX(plot, snapshot, time), text: formatClock(time) });
  }
  return labels;
}

function drawLines(snapshot: Snapshot, rows: Row[], plot: Plot, hovered: number | undefined): SVGElement[] {
  const marked = hovered ?? snapshot.times.length - 1;
  const lines = rows.map(({ provider, points }) => {
    const places = getPlaces(snapshot, points, plot);
    const line = places.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");
    const [firstX] = places[0] ?? [plot.left];
    const [lastX] = places.at(-1) ?? [plot.left];
    const group = createSvg("g", { "data-provider": provider });
    // Several washes on top of each other would mix into other colors.
    if (rows.length === 1) {
      const area = `M${line}L${lastX.toFixed(1)} ${plot.bottom}L${firstX.toFixed(1)} ${plot.bottom}Z`;
      group.append(createSvg("path", { class: "area", d: area }));
    }
    group.append(createSvg("path", { class: "line", d: `M${line}` }));
    return group;
  });
  const x = scaleX(plot, snapshot, snapshot.times[marked] ?? snapshot.end);
  const dots = rows.map(({ provider, points }) => {
    const dot = createSvg("circle", { class: "dot", cx: x, cy: scaleY(plot, points[marked] ?? 0), r: 4 });
    dot.dataset.provider = provider;
    return dot;
  });
  const crosshair = createSvg("path", { class: "crosshair", d: `M${toSharp(x)} ${plot.top - 4}V${plot.bottom}` });
  return hovered === undefined ? [...lines, ...dots] : [crosshair, ...lines, ...dots];
}

/** Where a line goes, cut off at the start of the range. */
function getPlaces(snapshot: Snapshot, points: number[], plot: Plot): [x: number, y: number][] {
  const { times, start } = snapshot;
  const places = times.map((time, index): [number, number] => [
    scaleX(plot, snapshot, time),
    scaleY(plot, points[index] ?? 0),
  ]);
  const [first, second] = places;
  if (first && second && (times[0] ?? start) < start) {
    const share = (plot.left - first[0]) / (second[0] - first[0]);
    places[0] = [plot.left, first[1] + share * (second[1] - first[1])];
  }
  return places;
}

const COLUMN_GAP = 2;

function drawColumns(snapshot: Snapshot, rows: Row[], plot: Plot, hovered: number | undefined): SVGElement[] {
  const band = getBand(plot, snapshot);
  const gaps = (rows.length - 1) * COLUMN_GAP;
  const width = Math.min(Math.max((band * 0.72 - gaps) / rows.length, 2), 24);
  const groupWidth = rows.length * width + gaps;
  const columns = snapshot.times.flatMap((_, day) =>
    rows.flatMap(({ provider, points }, column) => {
      const value = points[day] ?? 0;
      if (value === 0) return [];
      const x = plot.left + band * (day + 0.5) - groupWidth / 2 + column * (width + COLUMN_GAP);
      const y = Math.min(scaleY(plot, value), plot.bottom - 1);
      const path = createSvg("path", { class: "column", d: getColumnPath(x, y, width, plot.bottom) });
      path.dataset.provider = provider;
      return [path];
    }),
  );
  if (hovered === undefined) return columns;
  const highlight = createSvg("rect", {
    class: "band",
    x: plot.left + band * hovered,
    y: plot.top - 4,
    width: band,
    height: plot.bottom - plot.top + 4,
    rx: 3,
  });
  return [highlight, ...columns];
}

/** A column with a rounded top that stands square on the baseline. */
function getColumnPath(x: number, y: number, width: number, bottom: number): string {
  const radius = Math.min(4, width / 2, bottom - y);
  const top = `a${radius} ${radius} 0 0 1 ${radius} ${-radius}h${width - 2 * radius}a${radius} ${radius} 0 0 1 ${radius} ${radius}`;
  return `M${x} ${bottom}V${y + radius}${top}V${bottom}Z`;
}
