import type { RangeId } from "./snapshot.ts";
import type { Provider } from "./usage.ts";

export const PROVIDER_NAMES: Record<Provider, string> = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
};

interface RangeLabels {
  /** On the button. */
  name: string;
  /** On the button of a very narrow panel. */
  short: string;
  /** In a sentence, after a number of tokens. */
  past: string;
  /** What each point of the chart adds up. */
  unit: string;
  /** Above the numbers of the single periods in the table. */
  periods: string;
}

export const RANGE_LABELS: Record<RangeId, RangeLabels> = {
  live: { name: "15 phút", short: "15p", past: "trong 15 phút qua", unit: "/phút", periods: "Từng phút" },
  hour: { name: "1 giờ", short: "1g", past: "trong 1 giờ qua", unit: "/phút", periods: "Từng 5 phút" },
  today: { name: "Hôm nay", short: "Nay", past: "hôm nay", unit: "/30 phút", periods: "Từng giờ" },
  week: { name: "7 ngày", short: "7n", past: "trong 7 ngày qua", unit: "/ngày", periods: "Từng ngày" },
};
