// A Windows live folder is a junction to a WinFsp volume's device name (`\Device\Volume{…}\`), which Git for Windows walks
// as a path (`/Device`) and fails on (`Invalid path '/Device'`), and which bun can't resolve a root through (`EBADF resolving
// root directory`). A command run HERE against such a folder that failed that way gets one more line after the failure,
// naming the command to run instead (`cd home/<Other>/… && …` runs on that computer). Never a refusal beforehand.
import { posix } from "node:path";

/** What those two failures say. */
export const JUNCTION_FAILURE = /Invalid path '\/Device'|EBADF resolving root directory/i;

/** The first path of the command under a live folder of `computers`: the computer, and the path as written. */
function livePath(command: string, computers: readonly string[]): { computer: string; path: string } | undefined {
  const known = new Map(computers.map((c) => [c.toLowerCase(), c]));
  for (const m of command.matchAll(/(?<![\w/.-])(home\/([^\s/'"]+)(?:\/[^\s'";&|)]*)?)/g)) {
    const computer = known.get(m[2]!.toLowerCase());
    if (computer !== undefined) return { computer, path: m[1]!.replace(/\/+$/, "") };
  }
  return undefined;
}

/** The line to add to a failed command's result, or undefined: only on Windows, only when the output has the junction
 *  failure, only for git or bun, only for a path under a live folder of `o.computers`. */
export function junctionHint(command: string, output: string, o: { windows: boolean; computers: readonly string[] }): string | undefined {
  if (!o.windows || !JUNCTION_FAILURE.test(output)) return undefined;
  const tool = /(?:^|[\s;&|(])(git|bun)(?:\.exe)?(?=\s)/.exec(command)?.[1];
  if (tool === undefined) return undefined;
  const at = livePath(command, o.computers);
  if (at === undefined) return undefined;
  // The folder the command works in: the path itself, or the folder of a file's path.
  const folder = /\.[A-Za-z0-9]+$/.test(posix.basename(at.path)) ? posix.dirname(at.path) : at.path;
  if (!folder.toLowerCase().startsWith(`home/${at.computer.toLowerCase()}/`)) return undefined;
  let rest = command.split(`-C ${folder} `).join("").split(`${folder}/`).join("");
  rest = rest.split(folder).join(".");
  return `On Windows, ${tool} can't yet work through ${at.computer}'s live folder from here (it can't follow the link to it). Run it on ${at.computer} instead, where it works as on any environment: \`cd ${folder} && ${rest}\``;
}
