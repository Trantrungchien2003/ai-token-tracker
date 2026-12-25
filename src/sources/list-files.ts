import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";

/** Files looked at together, so that a folder with thousands of logs does not take all file threads. */
const BATCH = 32;

export interface FoundFile {
  path: string;
  name: string;
  /** When the file, or a companion of it, last changed, in ms. */
  modifiedAt: number;
}

/** The files under a folder, at any depth, that `accepts` wants. A folder that does not exist has none. */
export async function listFiles(
  folder: string,
  accepts: (name: string) => boolean,
  companions: readonly string[] = [],
): Promise<FoundFile[]> {
  const paths: { path: string; name: string }[] = [];
  const folders = [folder];
  for (let next = folders.pop(); next !== undefined; next = folders.pop()) {
    const entries = await readdir(next, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) folders.push(join(next, entry.name));
      else if (accepts(entry.name)) paths.push({ path: join(next, entry.name), name: entry.name });
    }
  }

  const found: FoundFile[] = [];
  for (let start = 0; start < paths.length; start += BATCH) {
    const batch = await Promise.all(
      paths.slice(start, start + BATCH).map(async (file) => {
        const times = await Promise.all(["", ...companions].map((ending) => readModifiedAt(file.path + ending)));
        return { ...file, modifiedAt: Math.max(...times) };
      }),
    );
    // A file that was deleted in the meantime has no time.
    found.push(...batch.filter(({ modifiedAt }) => modifiedAt > 0));
  }
  return found;
}

async function readModifiedAt(path: string): Promise<number> {
  return stat(path).then(
    ({ mtimeMs }) => mtimeMs,
    () => 0,
  );
}
