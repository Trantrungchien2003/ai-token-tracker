import * as vscode from "vscode";

import { CSHARP_TOOLS_VIEW } from "./meter-view.ts";

const EXTENSION_ID = "jakubkozera.csharp-dev-tools";
const CONTAINER_KEY = "csharpToolsContainer";

/** The part of an extension's manifest that names its places in the side bar. */
interface Manifest {
  contributes?: { viewsContainers?: { activitybar?: { id?: unknown }[] } };
}

/**
 * Puts a second meter below the views of the C# Dev Tools when they are installed, and tells whether it did.
 *
 * Our manifest can only name places of the editor or of an extension that is certain to be there. The view
 * therefore starts out hidden in the Testing side bar, where new views are open (in the Explorer they are
 * closed), and is moved once: the editor remembers its place.
 */
export async function joinCsharpTools({ globalState }: vscode.ExtensionContext): Promise<boolean> {
  const manifest = vscode.extensions.getExtension(EXTENSION_ID)?.packageJSON as Manifest | undefined;
  const containerId = manifest?.contributes?.viewsContainers?.activitybar?.[0]?.id;
  if (typeof containerId !== "string") return false;
  try {
    if (globalState.get(CONTAINER_KEY) !== containerId) {
      await vscode.commands.executeCommand("vscode.moveViews", {
        viewIds: [CSHARP_TOOLS_VIEW],
        destinationId: `workbench.view.extension.${containerId}`,
      });
      await globalState.update(CONTAINER_KEY, containerId);
    }
    await vscode.commands.executeCommand("setContext", "aiTokenMeter.isInCsharpTools", true);
    return true;
  } catch {
    // An editor that cannot move views still has the meter in the Explorer.
    return false;
  }
}
