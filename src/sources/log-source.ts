import { access } from "node:fs/promises";

import type { Provider, Usage } from "../usage/usage.ts";

/** A log that is read again and again while an assistant writes to it. */
export interface LogFile {
  /** The responses added since the last call. */
  read(): Promise<Usage[]>;
}

/** Where one assistant's app keeps its logs on this computer, and how they are read. */
export interface LogSource {
  provider: Provider;
  /** The app that writes the logs, as shown to the user. */
  app: string;
  /** The folders to look in, whether they exist or not. */
  folders(): Promise<string[]>;
  /** Whether a file name is one of the logs. */
  isLog(name: string): boolean;
  /** Whether a file name is a log that only the app itself can read. */
  isLocked?(name: string): boolean;
  /** Endings of the files next to a log that change when it does. */
  companions?: string[];
  open(path: string): LogFile;
  /**
   * How the app's files are built, for the report that helps to find out why a number is missing. Never
   * anything somebody wrote or an assistant answered.
   */
  describe?(newestLog: string | undefined): Promise<string[]>;
}

export async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
