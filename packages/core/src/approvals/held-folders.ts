// The person's held folders, ONE place (lane PW, the security reviewer's finding and its follow-ups): the folders their
// shells run programs from by name (their PATH as the engine has it: the registry's on Windows, the login shell's on
// macOS and Linux, `login-shell-path.ts`; plus, on macOS and Linux, the fixed folders and the home's own PATH folders
// the shell side holds whatever that PATH says) and their tool homes (rustup's, a JDK's, an SDK's: the registry's on
// Windows, the environment's elsewhere). Used by the broker's card (`heldFolderOfAny`), by ComputerV2's download
// destinations (refused there: a download has no card), and by the deny rules MOSS writes into a coding agent's
// settings (`writerDenials`: what stands in the way when the agent's own mode asks nothing).
import { join, posix, win32 } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { HOME_PATH_FOLDERS } from "../contracts/fence";
import { envToolHomes, pathFolders } from "./ordinary-paths";
import { latestPersonPathValue, latestPersonToolHomes, TOOL_HOME_VARS } from "../fence/win-tool-env";
import { latestLoginShell } from "../login-shell-path";

/** Where a planted program runs on macOS and Linux whatever the PATH says (the shell side's own list). */
export const FIXED_PATH_FOLDERS: readonly string[] = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/usr/local/sbin"];

export interface HeldFolders { readonly pathFolders: readonly string[]; readonly toolHomes: readonly string[] }

/** The person's held folders now (`env`: the engine's environment, the person's PATH merged in at boot). On macOS and
 *  Linux the person's shell's last answer is added (`latestLoginShell`: asked at boot and every ten minutes, so a folder
 *  or tool home a profile adds after boot is held without a restart; a command's own PATH stays what boot gave it). */
export function personHeldFolders(
  os: Os, userHome: string, env: Readonly<Record<string, string | undefined>> = process.env,
  shell: { readonly path: readonly string[]; readonly toolHomes: Readonly<Record<string, string>> } | undefined = os === "windows" ? undefined : latestLoginShell(),
): HeldFolders {
  const path = os === "windows" ? (process.platform === "win32" ? latestPersonPathValue() : undefined) ?? env.Path ?? env.PATH : env.PATH;
  const fixed = os === "windows" ? [] : [...FIXED_PATH_FOLDERS, ...HOME_PATH_FOLDERS.map((rel) => join(userHome, ...rel.split("/")))];
  const toolHomes = (os === "windows" && process.platform === "win32" ? latestPersonToolHomes(userHome) : undefined) ?? envToolHomes(os, userHome, env, TOOL_HOME_VARS);
  const fromShell = shell === undefined ? [] : envToolHomes(os, userHome, shell.toolHomes, Object.keys(shell.toolHomes)).filter((t) => !toolHomes.includes(t));
  return {
    pathFolders: [...new Set([...pathFolders(path, os), ...pathFolders(shell?.path.join(":"), os), ...fixed])],
    toolHomes: [...toolHomes, ...fromShell],
  };
}

/** The held folders a write-deny list may carry for a session working in `roots`: never a volume's root, one at or above
 *  the home, or one strictly above a root (those would deny the session everything). A root that IS one stays denied:
 *  a project the person put on their PATH loses its writes there, as the shell's root does (the security reviewer's
 *  ruling on the scripts repo). */
export function heldDenies(held: HeldFolders, os: Os, userHome: string, roots: readonly string[]): string[] {
  const p = os === "windows" ? win32 : posix;
  const key = (x: string) => { const n = p.normalize(x).replace(/[\\/]+$/, ""); return os === "linux" ? n : n.toLowerCase(); };
  const above = (folder: string, x: string) => { const f = key(folder), k = key(x); return k.startsWith(`${f}${p.sep}`); };
  return [...new Set([...held.pathFolders, ...held.toolHomes])].filter((f) =>
    p.isAbsolute(f) && key(f) !== key(p.parse(f).root).replace(/[\\/]+$/, "") && key(f) !== key(userHome) && ![userHome, ...roots].some((x) => above(f, x)));
}
