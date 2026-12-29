// How a program is spawned without a shell. A LEAF module (no imports): `hook-shim`, which the release start-up audit exempts, imports it, and
// its whole import closure is pinned by packages/core/test/hook-shim-exemption.test.ts.

/** Characters `cmd.exe` would read in a command line, refused in a `.cmd`'s arguments. */
const CMD_META = /[%^&|<>"!\r\n]/;
/** What it would read in the program's own path. The line written here quotes it, but the file it starts may not: npm's shim takes its own folder with
 *  `SET dp0=%~dp0`, where an "&" ends the command and starts another, and a "^" is dropped. A single "%" is read by neither: what `%~dp0` gives is
 *  not looked through again for a variable. */
const CMD_PATH_META = /[\^&|<>"!\r\n]|%[^%]*%/;

/** Whether `cmd.exe` would read something of this path as its own (`programPlan` in program-path.ts then starts what npm's shim runs, without it). */
export function cmdReadsPath(path: string): boolean {
  return CMD_PATH_META.test(path);
}

/** How a program is spawned without a shell. On Windows, `node:child_process` refuses a `.cmd` or `.bat` (an npm
 *  bin's shim) with EINVAL (measured on the VM, Bun 1.4.4), so one runs through `cmd.exe /d /s /c` with every part
 *  quoted, and arguments (and a path) `cmd.exe` would interpret are refused. */
export function spawnPlan(command: string, args: readonly string[], platform: NodeJS.Platform = process.platform): { file: string; args: string[]; verbatim: boolean } {
  if (platform !== "win32" || !/\.(cmd|bat)$/i.test(command)) return { file: command, args: [...args], verbatim: false };
  if (cmdReadsPath(command)) throw new Error(`a .cmd's path holds a character cmd.exe would read: ${JSON.stringify(command).slice(0, 80)}`);
  for (const a of args) if (CMD_META.test(a)) throw new Error(`a .cmd's argument holds a character cmd.exe would read: ${JSON.stringify(a).slice(0, 80)}`);
  const line = [command, ...args].map((a) => `"${a}"`).join(" ");
  return { file: process.env["ComSpec"] ?? "C:\\Windows\\System32\\cmd.exe", args: ["/d", "/s", "/c", `"${line}"`], verbatim: true };
}
