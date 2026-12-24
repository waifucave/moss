// "Rename…" in the name's menu of an editor panel: the document's own file gets another name, in its folder, with its ending as it is. The Office and
// Media panels use this file too, at bundle time.
import type { FilesApi } from "@waifucave/moss-plugin-sdk";

/** The channel's message for it, from the panel to the plugin's half in the engine. */
export interface RenameMsg { op: "rename"; from: string; to: string }

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
/** A file's name without its ending: what is there to change. */
export const stemOf = (name: string): string => name.replace(/(?<=.)\.[^.]*$/, "");

/** The path the file at `path` has under the name the person typed, with or without its ending. Throws what is wrong with the name, in plain words. */
export function renamedPath(path: string, typed: string): string {
  const old = nameOf(path);
  const ending = old.slice(stemOf(old).length);
  const name = typed.trim().normalize("NFC");
  const stem = ending !== "" && name.toLowerCase().endsWith(ending.toLowerCase()) ? name.slice(0, -ending.length).trimEnd() : name;
  if (stem === "") throw new Error("a file needs a name");
  if (/[/\\:*?"<>|\u0000-\u001f]/.test(stem)) throw new Error('a name can\'t have / \\ : * ? " < > or | in it');
  if (stem.startsWith(".")) throw new Error("a name can't start with a dot");
  if (new TextEncoder().encode(stem + ending).length > 255) throw new Error("that name is too long");
  return path.slice(0, path.length - old.length) + stem + ending;
}

/** The engine's half: moves the file, never over another one. */
export async function renameFile(files: Pick<FilesApi, "stat" | "move">, from: string, to: string): Promise<void> {
  if (renamedPath(from, nameOf(to)) !== to) throw new Error("a rename keeps the file's folder and its ending");
  // Only the letters' case changed: on most computers the new name already names this very file.
  if (from.toLowerCase() !== to.toLowerCase() && (await files.stat(to)) !== null) throw new Error(`there is already a ${nameOf(to)} here`);
  await files.move(from, to);
}
