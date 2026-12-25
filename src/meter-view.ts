import * as vscode from "vscode";

import type { HostMessage, PanelMessage } from "./messages.ts";
import { formatTokens } from "./usage/format.ts";
import type { RangeId, Snapshot } from "./usage/snapshot.ts";

/** The view at the bottom of the Explorer, which every project has. */
const EXPLORER_VIEW = "aiTokenMeter.explorer";

/** The view at the bottom of the C# Dev Tools, which take the place of the Explorer in C# projects. */
export const CSHARP_TOOLS_VIEW = "aiTokenMeter.csharpTools";

const RANGE_KEY = "range";
const IS_HIDDEN_KEY = "isHidden";
const WAS_SHOWN_KEY = "wasShown";

/** How long the editor takes at most to put a view that was moved in its new place. */
const MOVE_MS = 1_000;

/** The meter in the side bar. The same panel can be open in several places. */
export class MeterView implements vscode.WebviewViewProvider {
  static readonly viewIds = [EXPLORER_VIEW, CSHARP_TOOLS_VIEW];

  private readonly context: vscode.ExtensionContext;
  private readonly takeSnapshot: (range: RangeId) => Snapshot;
  private readonly onVisibilityChange: (isVisible: boolean) => void;
  private readonly views = new Map<string, vscode.WebviewView>();
  private lastVisibleId = EXPLORER_VIEW;
  private range: RangeId;
  private description = "";

  constructor(
    context: vscode.ExtensionContext,
    takeSnapshot: (range: RangeId) => Snapshot,
    onVisibilityChange: (isVisible: boolean) => void,
  ) {
    this.context = context;
    this.takeSnapshot = takeSnapshot;
    this.onVisibilityChange = onVisibilityChange;
    this.range = context.globalState.get<RangeId>(RANGE_KEY, "live");
  }

  get isVisible(): boolean {
    return [...this.views.values()].some(({ visible }) => visible);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    const { viewType, webview } = view;
    this.views.set(viewType, view);
    view.description = this.description;
    if (viewType === EXPLORER_VIEW) void this.context.globalState.update(IS_HIDDEN_KEY, false);

    const noteVisibility = () => {
      if (view.visible) this.lastVisibleId = viewType;
      this.onVisibilityChange(this.isVisible);
    };
    view.onDidChangeVisibility(noteVisibility);
    view.onDidDispose(() => {
      if (this.views.get(viewType) === view) this.views.delete(viewType);
      this.onVisibilityChange(this.isVisible);
      if (viewType === EXPLORER_VIEW) this.rememberHidden();
    });
    webview.onDidReceiveMessage((message: PanelMessage) => {
      if (message.type === "range") {
        this.range = message.range;
        void this.context.globalState.update(RANGE_KEY, message.range);
      }
      this.sendSnapshot();
    });

    const assets = vscode.Uri.joinPath(this.context.extensionUri, "dist");
    webview.options = { enableScripts: true, localResourceRoots: [assets] };
    webview.html = getHtml(webview, assets);
    noteVisibility();
  }

  /** Draws again, with the total of today beside the title. */
  update(today: Snapshot): void {
    const total = today.rows.reduce((sum, row) => sum + row.total, 0);
    this.description = `${formatTokens(total)} hôm nay`;
    for (const view of this.views.values()) view.description = this.description;
    this.sendSnapshot();
  }

  /** Shows in the meter that something is going on until it ends. */
  async showProgress(task: Promise<void>): Promise<void> {
    await vscode.window.withProgress({ location: { viewId: this.lastVisibleId } }, () => task);
  }

  /** Opens the meter where somebody last saw it. */
  async show(): Promise<void> {
    await vscode.commands.executeCommand(`${this.lastVisibleId}.focus`);
  }

  /**
   * Opens the meter the first time a project is open: the editor keeps new views in the Explorer closed in
   * every project until somebody opens them there. Leaves it alone after somebody hid it.
   */
  async showOnce(): Promise<void> {
    const { globalState, workspaceState } = this.context;
    if (this.isVisible || globalState.get(IS_HIDDEN_KEY) || workspaceState.get(WAS_SHOWN_KEY)) return;
    await workspaceState.update(WAS_SHOWN_KEY, true);
    await vscode.commands.executeCommand(`${EXPLORER_VIEW}.focus`, { preserveFocus: true });
  }

  private sendSnapshot(): void {
    if (!this.isVisible) return;
    const message: HostMessage = { type: "snapshot", snapshot: this.takeSnapshot(this.range) };
    for (const { visible, webview } of this.views.values()) if (visible) void webview.postMessage(message);
  }

  /** A view that is gone and does not come back at once was hidden, not moved. */
  private rememberHidden(): void {
    setTimeout(() => {
      if (!this.views.has(EXPLORER_VIEW)) void this.context.globalState.update(IS_HIDDEN_KEY, true);
    }, MOVE_MS);
  }
}

function getHtml(webview: vscode.Webview, assets: vscode.Uri): string {
  const getUri = (name: string) => webview.asWebviewUri(vscode.Uri.joinPath(assets, name)).toString();
  return `<!DOCTYPE html>
<html lang="vi">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src ${webview.cspSource}; script-src ${webview.cspSource}"
    />
    <link rel="stylesheet" href="${getUri("meter.css")}" />
    <title>Token AI</title>
  </head>
  <body>
    <script src="${getUri("meter.js")}"></script>
  </body>
</html>`;
}
