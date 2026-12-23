// The programs on this environment a session's folder opens in: the editors and terminals people have, those that are installed.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** `app`: its name on a Mac; `command`: how it is called elsewhere with a folder. */
const PROGRAMS: readonly { id: string; name: string; app?: string; command?: string }[] = [
  { id: "vscode", name: "VS Code", app: "Visual Studio Code", command: "code" },
  { id: "cursor", name: "Cursor", app: "Cursor", command: "cursor" },
  { id: "windsurf", name: "Windsurf", app: "Windsurf", command: "windsurf" },
  { id: "zed", name: "Zed", app: "Zed", command: "zed" },
  { id: "sublime", name: "Sublime Text", app: "Sublime Text", command: "subl" },
  { id: "xcode", name: "Xcode", app: "Xcode" },
  { id: "idea", name: "IntelliJ IDEA", app: "IntelliJ IDEA", command: "idea" },
  { id: "webstorm", name: "WebStorm", app: "WebStorm", command: "webstorm" },
  { id: "pycharm", name: "PyCharm", app: "PyCharm", command: "pycharm" },
  { id: "terminal", name: "Terminal", app: "Terminal" },
  { id: "iterm", name: "iTerm", app: "iTerm" },
  { id: "ghostty", name: "Ghostty", app: "Ghostty" },
  { id: "warp", name: "Warp", app: "Warp" },
];

export interface OpenWithDeps {
  platform?: NodeJS.Platform;
  /** The folders a Mac's apps are in. */
  apps?: readonly string[];
  which?(command: string): string | null;
  start?(file: string, args: string[]): Promise<void>;
}

const appsOf = (d: OpenWithDeps): readonly string[] => d.apps ?? ["/Applications", join(homedir(), "Applications"), "/System/Applications/Utilities"];

/** A Mac's app, or the command's own file; undefined: not installed. */
function placeOf(p: (typeof PROGRAMS)[number], d: OpenWithDeps): string | undefined {
  if ((d.platform ?? process.platform) === "darwin") return p.app === undefined ? undefined : appsOf(d).map((dir) => join(dir, `${p.app}.app`)).find((path) => existsSync(path));
  return p.command === undefined ? undefined : (d.which ?? ((c: string) => Bun.which(c)))(p.command) ?? undefined;
}

export function programsHere(d: OpenWithDeps = {}): { id: string; name: string }[] {
  return PROGRAMS.filter((p) => placeOf(p, d) !== undefined).map(({ id, name }) => ({ id, name }));
}

/** Opens `folder` in it; false: it isn't installed. */
export async function openWith(id: string, folder: string, d: OpenWithDeps = {}): Promise<boolean> {
  const program = PROGRAMS.find((p) => p.id === id);
  const place = program === undefined ? undefined : placeOf(program, d);
  if (place === undefined) return false;
  if ((d.platform ?? process.platform) === "darwin") await (d.start ?? (async (file, args) => { await run(file, args); }))("/usr/bin/open", ["-a", place, folder]);
  else await (d.start ?? started)(place, [folder]);
  return true;
}

/** An editor stays open: started and left, never waited for. */
const started = (file: string, args: string[]): Promise<void> => new Promise((resolve, reject) => {
  // On Windows most of these commands are .cmd files, which only the shell starts; a path there holds no quote of its own.
  const script = process.platform === "win32" && /\.(cmd|bat)$/i.test(file);
  const child = script ? spawn(`"${file}"`, args.map((a) => `"${a}"`), { detached: true, stdio: "ignore", shell: true, windowsHide: true }) : spawn(file, args, { detached: true, stdio: "ignore" });
  child.once("error", reject);
  child.once("spawn", () => { child.unref(); resolve(); });
});
