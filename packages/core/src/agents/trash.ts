// Moves a file or a folder to the person's trash, from where they can put it back: the system's own on each of the three.
//
// * macOS: `/usr/bin/trash`. Windows: the Recycle Bin, through the framework every Windows has.
// * Linux: the trash of the freedesktop specification, which every desktop's file manager shows: the home's for what lies on its drive,
//   `<drive>/.Trash-<uid>` for another's. Moved by renaming alone, so nothing is copied and nothing is half moved.
import { lstat, mkdir, open, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import type { Os } from "@waifucave/moss-protocol";
import { outsideTestRoot } from "../bots/staged-files";

/** `path`: what is moved, an absolute path. Throws when it can't go to the trash; it is then where it was. */
export async function toTrash(path: string, os: Os, o: { home?: string; now?: () => Date } = {}): Promise<void> {
  if (os === "linux") return linuxTrash(path, o.home ?? homedir(), o.now?.() ?? new Date());
  if (outsideTestRoot(homedir())) throw new Error("A test may not use the person's own trash.");
  const run = os === "macos"
    ? Bun.spawn(["/usr/bin/trash", "-s", path], { stdin: "ignore", stdout: "ignore", stderr: "ignore" })
    : Bun.spawn(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", WINDOWS], { env: { ...process.env, MOSS_TRASH: path }, stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
  if ((await run.exited) !== 0) throw new Error("the system's trash didn't take it");
}

const WINDOWS = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName Microsoft.VisualBasic; $p=$env:MOSS_TRASH; "
  + "if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p,'OnlyErrorDialogs','SendToRecycleBin') } "
  + "else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p,'OnlyErrorDialogs','SendToRecycleBin') }";

async function linuxTrash(path: string, home: string, now: Date): Promise<void> {
  const data = process.env.XDG_DATA_HOME || join(home, ".local", "share");
  const { dev } = await lstat(path);
  await mkdir(data, { recursive: true, mode: 0o700 });
  let trash = join(data, "Trash");
  let named = path;
  if ((await lstat(data)).dev !== dev) {
    // The top of the drive it lies on.
    let top = dirname(path);
    while (dirname(top) !== top && (await lstat(dirname(top))).dev === dev) top = dirname(top);
    trash = join(top, `.Trash-${process.getuid!()}`);
    named = relative(top, path);
  }
  for (const part of ["files", "info"]) await mkdir(join(trash, part), { recursive: true, mode: 0o700 });
  const two = (n: number) => String(n).padStart(2, "0");
  const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}T${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}`;
  for (let n = 1; ; n++) {
    const name = n === 1 ? basename(path) : `${basename(path)}.${n}`;
    const info = join(trash, "info", `${name}.trashinfo`);
    // The info file made first, and only if there is none, keeps the name (the specification's own way).
    const file = await open(info, "wx", 0o600).catch((err: NodeJS.ErrnoException) => { if (err.code === "EEXIST") return undefined; throw err; });
    if (file === undefined) continue;
    try {
      await file.writeFile(`[Trash Info]\nPath=${named.split("/").map(encodeURIComponent).join("/")}\nDeletionDate=${when}\n`);
      await file.close();
      if (await lstat(join(trash, "files", name)).catch(() => undefined) !== undefined) { await rm(info, { force: true }); continue; }
      return await rename(path, join(trash, "files", name));
    } catch (err) {
      await file.close().catch(() => {});
      await rm(info, { force: true });
      throw err;
    }
  }
}
