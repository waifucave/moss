// How a program is spawned without a shell. A LEAF module (no imports): `hook-shim`, which the release start-up audit exempts, imports it, and
// its whole import closure is pinned by packages/core/test/hook-shim-exemption.test.ts.

/** Characters `cmd.exe` would read in a command line, refused in a `.cmd`'s arguments. */
const CMD_META = /[%^&|<>"!\r\n]/;
/** What it would read in the program's own path, which is a place on the disk and quoted: a quote, a variable's name between two `%`, an `!`. An "&",
 *  a "^" and a single "%" are the path's (an account called "R&D" has its npm programs under one). */
const CMD_PATH_META = /[|<>"!\r\n]|%[^%]*%/;

/** How a program is spawned without a shell. On Windows, `node:child_process` refuses a `.cmd` or `.bat` (an npm
 *  bin's shim) with EINVAL (measured on the VM, Bun 1.4.4), so one runs through `cmd.exe /d /s /c` with every part
 *  quoted, and arguments (and a path) `cmd.exe` would interpret are refused. */
export function spawnPlan(command: string, args: readonly string[], platform: NodeJS.Platform = process.platform): { file: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return { file: command, args: [...args], verbatim: false };
  if (CMD_PATH_META.test(command)) throw new Error(`a .cmd's path holds a character cmd.exe would read: ${JSON.stringify(command).slice(0, 80)}`);
  for (const a of args) if (CMD_META.test(a)) throw new Error(`a .cmd's argument holds a character cmd.exe would read: ${JSON.stringify(a).slice(0, 80)}`);
  const line = [command, ...args].map((a) => `"${a}"`).join(" ");
  return { file: process.env["ComSpec"] ?? "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}
