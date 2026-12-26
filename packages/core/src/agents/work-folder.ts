// The one folder of the MOSS home an agent may work in: the scratch folder of the bot that starts it (the owner's ask of
// 2026-12-22: an agent started without a folder gets its bot's own work folder). Everything else in the home stays out of every
// agent's reach as before (`memory.ts`): another bot's scratch, every bot's memory and transcripts, the engine's own state. In that
// folder, `home/` stays out too: other environments' live folders are mounted there.
import { join, relative } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { pathWithin } from "../fence/fold";
import { botPaths } from "../bots/paths";

/** Where the live folders of other environments are, inside a work folder. */
export const LIVE_FOLDERS = "home";

/** The bot's work folder on this environment, under `home` (the MOSS home, as written or as it really is). */
export const workFolderOf = (home: string, bot: string): string => botPaths(home, bot).scratch;

/** Whether `real` (a real path) is the bot's own work folder or a folder in it. `realHome` is the MOSS home's real path, so a
 *  work folder that is a link to another place is never taken for one. */
export function inWorkFolder(real: string, realHome: string, bot: string, os: Os): boolean {
  const own = workFolderOf(realHome, bot);
  return pathWithin(real, own, os) && !pathWithin(real, join(own, LIVE_FOLDERS), os);
}

/** Whether a path lies where other environments' live folders appear in a bot's work folder: only MOSS makes entries there, so a file made there would reach nobody. */
export function inLiveFolders(real: string, realHome: string, bot: string, os: Os): boolean {
  return pathWithin(real, join(workFolderOf(realHome, bot), LIVE_FOLDERS), os);
}

/** The root as a bot may have written it, as a folder-tree path: `~/…` and an absolute path inside the user's home (alone, or put
 *  behind `home/<Environment>/`, as a bot does that only knows its folder's absolute path). Anything else is left as written. */
export function treeRootOf(root: string, o: { computer: string; userHome: string }): string {
  const slashes = (s: string) => s.replace(/\\/g, "/").replace(/\/+$/, "");
  const home = slashes(o.userHome);
  const written = slashes(root.trim());
  const inHome = (abs: string): string | undefined => {
    const rel = relative(home, abs).replace(/\\/g, "/");
    return rel === "" || rel === ".." || rel.startsWith("../") || rel.startsWith("/") || /^[A-Za-z]:/.test(rel) ? undefined : `home/${o.computer}/${rel}`;
  };
  if (written.startsWith("~/")) return `home/${o.computer}/${written.slice(2)}`;
  if (written.startsWith("/") || /^[A-Za-z]:\//.test(written)) return inHome(written) ?? root;
  const prefix = `home/${o.computer}/`;
  const rest = written.startsWith(prefix) ? written.slice(prefix.length) : undefined;
  if (rest === undefined) return root;
  const bare = home.replace(/^\/+/, "");
  return rest.startsWith(`${bare}/`) ? inHome(`${home}/${rest.slice(bare.length + 1)}`) ?? root : root;
}
