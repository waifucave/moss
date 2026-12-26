// A file the person picked for the open document (Save as…) is known to the plugin by its permission only: no place comes with it. Whether a
// path names that same file is told by what the files API says of both: its name, its size and the time it was changed. Host halves only.
import type { FileStat } from "@waifucave/moss-plugin-sdk";

/** What a panel says of such a file (`PanelState.picked`). */
export interface Picked { token: string; name: string }

export async function isPicked(files: { stat(path: string): Promise<FileStat | null> }, picked: Picked | undefined, path: string): Promise<boolean> {
  if (picked === undefined || path.slice(path.lastIndexOf("/") + 1).normalize("NFC").toLowerCase() !== picked.name.normalize("NFC").toLowerCase()) return false;
  const [a, b] = await Promise.all([files.stat(picked.token), files.stat(path)]).catch(() => [null, null]);
  return a !== null && b !== null && a.type === "file" && b.type === "file" && a.size === b.size && a.modifiedAt === b.modifiedAt;
}
