const UNITS: [size: number, suffix: string][] = [
  [1e9, "B"],
  [1e6, "M"],
  [1e3, "k"],
];

/** A short number with a decimal comma: 950, 1,2k, 12,3k, 123k, 1,2M. */
export function formatTokens(value: number): string {
  for (const [size, suffix] of UNITS) {
    // 999.950 rounds to 1.000k, so it is shown in the next unit.
    if (value < size * 0.9995) continue;
    const scaled = value / size;
    const text = scaled < 99.95 ? scaled.toFixed(1).replace(/\.0$/, "") : scaled.toFixed(0);
    return text.replace(".", ",") + suffix;
  }
  return String(Math.round(value));
}

/** Every digit, grouped the Vietnamese way: 1.234.567. */
export function formatExact(value: number): string {
  return String(Math.round(value)).replace(/\B(?=(\d{3})+$)/g, ".");
}

/** A part of a whole, from 0 to 100. A rest that is not nothing never reads as 0%. */
export function formatPercent(value: number): string {
  return value > 0 && value < 1 ? "<1%" : `${Math.round(value)}%`;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Local clock time: 09:05. */
export function formatClock(time: number): string {
  const date = new Date(time);
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Local clock time with seconds: 09:05:30. */
export function formatClockSeconds(time: number): string {
  return `${formatClock(time)}:${pad(new Date(time).getSeconds())}`;
}

const WEEKDAYS = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];

/** The short name of a local day of the week: T2 for Monday, CN for Sunday. */
export function formatWeekday(time: number): string {
  return WEEKDAYS[new Date(time).getDay()] ?? "";
}

/** Local day and month: 24/12. */
export function formatDay(time: number): string {
  const date = new Date(time);
  return `${date.getDate()}/${date.getMonth() + 1}`;
}
