// Where a program lies on a PATH, looked up without holding the engine's main thread: a folder of it can be on a drive that answers late (an npm folder on
// a company's server), and with `Bun.which` or a `statSync` every session waited for it.
import { realpath, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, win32 } from "node:path";

/** A path with its links followed, or itself where it isn't there. */
export async function realPathOf(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path));
}

/** Whether `path` is a file. */
export async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => undefined))?.isFile() === true;
}

/** The first program of that name on the PATH. On Windows the folders are split on `;`, the name is tried with each of `extensions` (one that already has
 *  one as it is first), and there is no execute bit to look for. A folder that isn't named from the top is passed over. `counts` says of a folder whether
 *  it is looked in. The folders are asked together, since each answer waits for a turn of the engine, and one after the place where the program lies is not
 *  waited for. */
export async function findOnPath(
  name: string, path: string | undefined, o: { windows: boolean; extensions: readonly string[]; counts?: (dir: string) => Promise<boolean> },
): Promise<string | undefined> {
  const names = o.windows ? [...(o.extensions.some((e) => name.toLowerCase().endsWith(e)) ? [name] : []), ...o.extensions.map((e) => name + e)] : [name];
  const folders = [...new Set((path ?? "").split(o.windows ? ";" : ":").map((raw) => (o.windows ? raw.trim().replace(/^"(.*)"$/, "$1") : raw)))]
    .filter((dir) => dir !== "" && (o.windows ? win32.isAbsolute(dir) : isAbsolute(dir)));
  const program = async (at: string): Promise<string | undefined> => {
    const st = await stat(at).catch(() => undefined);
    return st?.isFile() === true && (o.windows || (st.mode & 0o111) !== 0) ? at : undefined;
  };
  const looks = folders.map(async (dir) => {
    const [counts, ...found] = await Promise.all([o.counts?.(dir) ?? true, ...names.map((n) => program(join(dir, n)))]);
    return counts ? found.find((at) => at !== undefined) : undefined;
  });
  for (const look of looks) {
    const at = await look;
    if (at !== undefined) return at;
  }
  return undefined;
}
