// A file a tool made for a session (`moss/output`, which may have been paid for) is never lost.
//
// * It goes into the outputs folder by a second name and then loses the first, which takes no room; only across disks, or where a disk makes no second
//   names, is it copied. A name already there is never written over.
// * Where it can't be put there, it waits where it is, in the plugin process's temporary folder, under a name that says whose it is (`held~<session>~<name>`).
//   The clearing at the engine's start leaves such a name (`plugin-host/plugin-tmp-clear.ts`), and it is put in the outputs folder once that works.
import { constants, type Stats } from "node:fs";
import { copyFile, link, lstat, mkdir, readdir, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { outdirPath } from "../sessions/outdir";
import { checkRoomToCopy } from "./copy-room";

export const HELD_PREFIX = "held~";

/** The file at `from`, as `name` or the first free name after it in `dir`; answers the name it got. A failure leaves `from` as it was. */
export async function putNew(from: string, dir: string, name: string, env: { link?: typeof link; copy?: typeof copyFile } = {}): Promise<string> {
  const dot = name.lastIndexOf(".");
  for (let n = 1; ; n++) {
    const next = n === 1 ? name : dot > 0 ? `${name.slice(0, dot)}-${n}${name.slice(dot)}` : `${name}-${n}`;
    const dest = join(dir, next);
    try {
      try {
        await (env.link ?? link)(from, dest);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") throw e;
        // A name already there is another's: nothing below may touch it.
        if (await lstat(dest).then(() => true, () => false)) throw Object.assign(new Error("the name is taken"), { code: "EEXIST" });
        checkRoomToCopy((await lstat(from)).size, dir);
        try {
          await (env.copy ?? copyFile)(from, dest, constants.COPYFILE_EXCL);
        } catch (copy) {
          // A half-written copy is no picture; the first is still whole.
          if ((copy as NodeJS.ErrnoException).code !== "EEXIST") await unlink(dest).catch(() => {});
          throw copy;
        }
      }
      await unlink(from).catch(() => {});
      return next;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n > 200) throw e;
    }
  }
}

/** Gives a file that couldn't be put away a name that keeps it; answers where it is now. */
export async function holdFile(from: string, session: string, name: string): Promise<string> {
  const held = join(dirname(from), `${HELD_PREFIX}${session}~${name}`);
  return rename(from, held).then(() => held, () => from);
}

/** Puts every waiting file that can be put into its session's outputs folder now; answers how many went. `tmpRoot`: `<home>/run/plugin-tmp`. */
export async function placeHeld(home: string, o: { put?: typeof putNew } = {}): Promise<number> {
  const tmpRoot = join(home, "run", "plugin-tmp");
  let placed = 0;
  for (const process of await readdir(tmpRoot).catch(() => [])) {
    for (const file of await readdir(join(tmpRoot, process)).catch(() => [])) {
      if (!file.startsWith(HELD_PREFIX)) continue;
      const [session, ...rest] = file.slice(HELD_PREFIX.length).split("~");
      const from = join(tmpRoot, process, file);
      try {
        const st: Stats = await lstat(from);
        if (!st.isFile() || session === undefined || rest.length === 0) continue;
        const dir = outdirPath(home, session);
        await mkdir(dir, { recursive: true });
        await (o.put ?? putNew)(from, dir, rest.join("~"));
        placed++;
      } catch {
        // It waits on.
      }
    }
  }
  return placed;
}
