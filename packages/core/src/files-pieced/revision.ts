// The last step of a save on this environment. A panel and a bot may be in different
// processes, and one may use a picker while the other names the same file in the tree.
import { lstat } from "node:fs/promises";
import { ContractError } from "../contracts/common";
import { foldPath, hostOs } from "../tree/names";

const key = (path: string) => process.platform === "linux" ? path : foldPath(path, hostOs());
const active = new Map<string, number>();
const conflict = () => new ContractError("conflict", "The file changed while it was being saved. Save a copy to keep both versions.");

/** Ordinary writes can still run together. A replacement needs the name to itself until its rename has landed. */
export function writing(path: string, replacing = false): () => void {
  const name = key(path), writers = active.get(name) ?? 0;
  if (writers < 0 || (replacing && writers)) throw conflict();
  active.set(name, replacing ? -1 : writers + 1);
  return () => {
    const n = active.get(name)!;
    if (n > 1) active.set(name, n - 1);
    else active.delete(name);
  };
}

/** Only after the holder's ordinary checks. Never follow the final link or read the file here. */
export async function revision(path: string): Promise<string> {
  const s = await lstat(path, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== "ENOENT") throw e;
    return undefined;
  });
  return s ? [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join("/") : "absent";
}

export async function replaceUnchanged(path: string, was: string, rename: () => Promise<void>): Promise<void> {
  const end = writing(path, true);
  try {
    if (await revision(path) !== was) throw conflict();
    await rename();
  } finally { end(); }
}
