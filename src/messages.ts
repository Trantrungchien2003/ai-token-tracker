import type { RangeId, Snapshot } from "./usage/snapshot.ts";

/** What the panel tells the extension: that it can draw now, or that the reader chose another range. */
export type PanelMessage = { type: "ready" } | { type: "range"; range: RangeId };

/** What the extension sends to the panel. */
export type HostMessage = { type: "snapshot"; snapshot: Snapshot };
